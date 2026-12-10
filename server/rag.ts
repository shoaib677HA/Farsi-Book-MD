import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { getLibraryDir, STORAGE_DIR } from './config.js';
import { HttpError } from './http.js';
import { frontmatterEndOffset, normalizeBookMetadata, parseFrontmatter } from './library.js';
import { getLibrarySnapshot } from './library-index.js';
import { readTranslateConfig } from './translate-config.js';

export type RagEmbedProvider = 'local-fast' | 'ollama' | 'openai' | 'gemini';

export interface RagChunk {
    id: string;
    filename: string;
    title: string;
    author: string;
    section: string;
    pageNumber: number;
    heading: string;
    text: string;
    vecB64: string;
}

interface RagIndexedBook {
    filename: string;
    title: string;
    author: string;
    size: number;
    mtimeMs: number;
    totalPages: number;
    chunkCount: number;
    indexedAt: string;
}

interface RagIndexStore {
    version: number;
    embedProvider: RagEmbedProvider;
    embedModel: string;
    embedEndpoint: string;
    dimensions: number;
    updatedAt: string;
    books: Record<string, RagIndexedBook>;
    chunks: RagChunk[];
}

export interface RagIndexStatus {
    status: 'idle' | 'running' | 'done' | 'error';
    embedProvider: RagEmbedProvider;
    embedModel: string;
    embedEndpoint: string;
    dimensions: number;
    indexedBooks: number;
    totalLibraryBooks: number;
    outdatedBooks: number;
    totalChunks: number;
    totalBooksToProcess: number;
    processedBooks: number;
    skippedBooks: number;
    currentBook: string;
    message: string;
    error: string;
    lastIndexedAt: string | null;
}

export interface RagHit {
    filename: string;
    title: string;
    author: string;
    section: string;
    pageNumber: number;
    heading: string;
    excerpt: string;
    score: number;
}

const RAG_INDEX_FILE = path.join(STORAGE_DIR, 'rag-index.json');
const INDEX_VERSION = 2;
const LOCAL_DIMS = 512;
const MAX_CHUNK_CHARS = 1250;
const CHUNK_OVERLAP_CHARS = 180;

let storeMemory: RagIndexStore | null = null;
let decodedVecs: Float32Array[] = [];
let loadPromise: Promise<RagIndexStore> | null = null;

let activeJob: {
    status: 'idle' | 'running' | 'done' | 'error';
    totalBooksToProcess: number;
    processedBooks: number;
    skippedBooks: number;
    currentBook: string;
    message: string;
    error: string;
    cancelRequested: boolean;
} = {
    status: 'idle',
    totalBooksToProcess: 0,
    processedBooks: 0,
    skippedBooks: 0,
    currentBook: '',
    message: '',
    error: '',
    cancelRequested: false
};

/* ----------------------------- Persian / Arabic Normalization ----------------------------- */

export function normalizeFaAr(input: string): string {
    return String(input || '')
        .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '') // Arabic diacritics
        .replace(/\u0640/g, '') // Tatweel
        .replace(/ي/g, 'ی')
        .replace(/ك/g, 'ک')
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ؤ/g, 'و')
        .replace(/ئ/g, 'ی')
        .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
        .replace(/\u200c+/g, ' ')
        .toLowerCase();
}

function tokenizeNormalized(text: string): string[] {
    const clean = normalizeFaAr(text)
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    if (!clean) return [];
    return clean.split(/\s+/).filter((t) => t.length >= 2);
}

function fnv1a(str: string, seed = 2166136261): number {
    let hash = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function l2Normalize(vec: Float32Array): Float32Array {
    let norm = 0;
    for (let i = 0; i < vec.length; i++) {
        norm += vec[i] * vec[i];
    }
    norm = Math.sqrt(norm);
    if (norm > 1e-9) {
        for (let i = 0; i < vec.length; i++) {
            vec[i] /= norm;
        }
    }
    return vec;
}

function encodeVec(vec: number[] | Float32Array): string {
    const f32 = vec instanceof Float32Array ? vec : Float32Array.from(vec);
    l2Normalize(f32);
    return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString('base64');
}

function decodeVec(b64: string): Float32Array {
    const buf = Buffer.from(b64, 'base64');
    return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

function dotProduct(a: Float32Array, b: Float32Array): number {
    const len = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < len; i++) {
        sum += a[i] * b[i];
    }
    return sum;
}

/** Zero-dependency offline multilingual vectorizer tailored for Persian/Arabic/English books. */
function embedLocalFast(text: string): Float32Array {
    const vec = new Float32Array(LOCAL_DIMS);
    const tokens = tokenizeNormalized(text);
    const addFeature = (feat: string, weight: number) => {
        const h1 = fnv1a(feat, 2166136261);
        const h2 = fnv1a(feat, 374761393);
        const idx = h1 % LOCAL_DIMS;
        const sign = (h2 & 1) === 0 ? 1 : -1;
        vec[idx] += sign * weight;
    };

    const counts = new Map<string, number>();
    for (const tok of tokens) {
        counts.set(tok, (counts.get(tok) || 0) + 1);
    }
    for (const [tok, count] of counts.entries()) {
        const tf = 1 + Math.log(count);
        addFeature(`w:${tok}`, tf * 1.45);
        // Subword character 3-grams and 4-grams capture Arabic/Persian roots and inflections
        if (tok.length >= 4) {
            for (let i = 0; i <= tok.length - 3; i++) {
                addFeature(`g3:${tok.slice(i, i + 3)}`, 0.42 * tf);
            }
        }
        if (tok.length >= 5) {
            for (let i = 0; i <= tok.length - 4; i++) {
                addFeature(`g4:${tok.slice(i, i + 4)}`, 0.55 * tf);
            }
        }
    }
    for (let i = 0; i < tokens.length - 1; i++) {
        addFeature(`b:${tokens[i]}_${tokens[i + 1]}`, 0.9);
    }
    return l2Normalize(vec);
}

/* ----------------------------- Store Load & Save ----------------------------- */

function emptyStore(): RagIndexStore {
    return {
        version: INDEX_VERSION,
        embedProvider: 'local-fast',
        embedModel: 'builtin-persian-vector-v1',
        embedEndpoint: '',
        dimensions: LOCAL_DIMS,
        updatedAt: '',
        books: {},
        chunks: []
    };
}

async function loadRagStore(): Promise<RagIndexStore> {
    if (storeMemory) return storeMemory;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        try {
            const raw = await fs.promises.readFile(RAG_INDEX_FILE, 'utf8');
            const parsed = JSON.parse(raw) as Partial<RagIndexStore>;
            if (
                parsed &&
                parsed.version === INDEX_VERSION &&
                parsed.books &&
                Array.isArray(parsed.chunks)
            ) {
                const store: RagIndexStore = {
                    version: INDEX_VERSION,
                    embedProvider: normalizeEmbedProvider(parsed.embedProvider),
                    embedModel: String(parsed.embedModel || 'builtin-persian-vector-v1'),
                    embedEndpoint: String(parsed.embedEndpoint || ''),
                    dimensions: Number(parsed.dimensions) || LOCAL_DIMS,
                    updatedAt: String(parsed.updatedAt || ''),
                    books: parsed.books,
                    chunks: parsed.chunks
                };
                storeMemory = store;
                decodedVecs = store.chunks.map((c) => decodeVec(c.vecB64));
                return store;
            }
        } catch {
            // Fresh index
        }
        const fresh = emptyStore();
        storeMemory = fresh;
        decodedVecs = [];
        return fresh;
    })().finally(() => {
        loadPromise = null;
    });
    return loadPromise;
}

async function saveRagStore(store: RagIndexStore): Promise<void> {
    storeMemory = store;
    decodedVecs = store.chunks.map((c) => decodeVec(c.vecB64));
    await fs.promises.mkdir(STORAGE_DIR, { recursive: true });
    const tempPath = `${RAG_INDEX_FILE}.${process.pid}.${Date.now()}.tmp`;
    try {
        await fs.promises.writeFile(tempPath, JSON.stringify(store), 'utf8');
        await fs.promises.rename(tempPath, RAG_INDEX_FILE);
    } catch (error) {
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        throw error;
    }
}

export function normalizeEmbedProvider(value: unknown): RagEmbedProvider {
    if (value === 'ollama' || value === 'openai' || value === 'gemini') return value;
    return 'local-fast';
}

export function validateHttpEndpoint(raw: unknown, fallback = ''): string {
    const text = String(raw || fallback || '').trim().replace(/\/+$/, '');
    if (!text) return '';
    let parsed: URL;
    try {
        parsed = new URL(text);
    } catch {
        throw new HttpError('نشانی سرور محلی معتبر نیست.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new HttpError('فقط پروتکل‌های http و https مجاز هستند.');
    }
    return parsed.toString().replace(/\/+$/, '');
}

/* ----------------------------- Book Page & Chunk Splitter ----------------------------- */

interface RawPageChunk {
    pageNumber: number;
    heading: string;
    text: string;
}

function cleanSnippetText(raw: string): string {
    return raw
        .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, '[تصویر]')
        .replace(/<a\s+id="[^"]*"><\/a>/gi, '')
        .replace(/<\/?span[^>]*>/gi, '')
        .replace(/\r\n/g, '\n')
        .trim();
}

function splitBookIntoRagChunks(rawContent: string): { totalPages: number; chunks: RawPageChunk[] } {
    const clean = rawContent.replace(/^\uFEFF/, '');
    const fmEnd = frontmatterEndOffset(clean);
    const body = clean.slice(fmEnd).replace(/\r\n/g, '\n');

    const dashPages = body.split(/\n\s*---\s*\n/);
    const pages: string[] =
        dashPages.length > 1
            ? dashPages.map((p) => p.trim()).filter(Boolean)
            : (() => {
                  const lines = body.split('\n');
                  const out: string[] = [];
                  let buf: string[] = [];
                  let len = 0;
                  const flush = () => {
                      const s = buf.join('\n').trim();
                      if (s) out.push(s);
                      buf = [];
                      len = 0;
                  };
                  for (const line of lines) {
                      if (/^\s*#{1,6}\s+/.test(line) && len > 1800) flush();
                      buf.push(line);
                      len += line.length + 1;
                      if (!line.trim() && len >= 4200) flush();
                  }
                  flush();
                  return out.length ? out : [body.trim()].filter(Boolean);
              })();

    const chunks: RawPageChunk[] = [];
    let lastHeading = '';

    for (let i = 0; i < pages.length; i++) {
        const pageNumber = i + 1;
        const pageText = cleanSnippetText(pages[i]);
        if (!pageText || pageText.length < 15) continue;

        const headingMatches = [...pageText.matchAll(/^\s*#{1,6}\s+(.+)$/gm)];
        if (headingMatches.length) {
            lastHeading = headingMatches[0][1].trim();
        }

        if (pageText.length <= MAX_CHUNK_CHARS) {
            chunks.push({ pageNumber, heading: lastHeading, text: pageText });
            continue;
        }

        let cursor = 0;
        while (cursor < pageText.length) {
            let end = Math.min(pageText.length, cursor + MAX_CHUNK_CHARS);
            if (end < pageText.length) {
                const breakAt = pageText.lastIndexOf('\n', end);
                if (breakAt > cursor + MAX_CHUNK_CHARS * 0.5) end = breakAt;
            }
            const piece = pageText.slice(cursor, end).trim();
            if (piece.length >= 20) {
                const subHeading = piece.match(/^\s*#{1,6}\s+(.+)$/m)?.[1]?.trim() || lastHeading;
                chunks.push({ pageNumber, heading: subHeading, text: piece });
            }
            if (end >= pageText.length) break;
            cursor = Math.max(cursor + 200, end - CHUNK_OVERLAP_CHARS);
        }
    }

    return { totalPages: Math.max(1, pages.length), chunks };
}

/* ----------------------------- Embedding Backends ----------------------------- */

async function resolveGeminiKey(): Promise<string> {
    const envKey = String(process.env.GEMINI_API_KEY || '').trim();
    if (envKey) return envKey;
    const cfg = await readTranslateConfig().catch(() => null);
    if (cfg && cfg.engine === 'gemini' && cfg.apiKey.trim()) return cfg.apiKey.trim();
    throw new HttpError('کلید GEMINI_API_KEY برای امبدینگ جمنای تنظیم نشده است.');
}

async function computeEmbeddings(
    texts: string[],
    provider: RagEmbedProvider,
    model: string,
    endpoint: string,
    apiKey?: string
): Promise<Float32Array[]> {
    if (!texts.length) return [];

    if (provider === 'local-fast') {
        return texts.map((t) => embedLocalFast(t));
    }

    if (provider === 'ollama') {
        const base = validateHttpEndpoint(endpoint, 'http://127.0.0.1:11434');
        const embedModel = model.trim() || 'bge-m3';
        // Modern Ollama /api/embed supports batch input
        const res = await fetch(`${base}/api/embed`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: embedModel, input: texts })
        });
        if (res.ok) {
            const payload = (await res.json()) as { embeddings?: number[][] };
            if (Array.isArray(payload.embeddings) && payload.embeddings.length === texts.length) {
                return payload.embeddings.map((arr) => l2Normalize(Float32Array.from(arr)));
            }
        }
        // Legacy Ollama /api/embeddings fallback
        const out: Float32Array[] = [];
        for (const text of texts) {
            const legacy = await fetch(`${base}/api/embeddings`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: embedModel, prompt: text })
            });
            if (!legacy.ok) {
                const errText = await legacy.text().catch(() => '');
                throw new HttpError(
                    `خطای Ollama Embedding (${legacy.status}): ${errText || 'مدل امبدینگ یافت نشد. مطمئن شوید مدل مثلاً bge-m3 یا nomic-embed-text نصب است.'}`,
                    502
                );
            }
            const item = (await legacy.json()) as { embedding?: number[] };
            if (!Array.isArray(item.embedding)) {
                throw new HttpError('خروجی نامعتبر از سرویس Ollama Embedding.', 502);
            }
            out.push(l2Normalize(Float32Array.from(item.embedding)));
        }
        return out;
    }

    if (provider === 'openai') {
        const base = validateHttpEndpoint(endpoint, 'http://127.0.0.1:1234/v1');
        const url = base.endsWith('/embeddings')
            ? base
            : base.endsWith('/v1')
              ? `${base}/embeddings`
              : `${base}/v1/embeddings`;
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
            },
            body: JSON.stringify({
                model: model.trim() || 'text-embedding-nomic-embed-text-v1.5',
                input: texts
            })
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new HttpError(`خطای OpenAI-Compatible Embedding (${res.status}): ${errText}`, 502);
        }
        const payload = (await res.json()) as { data?: Array<{ embedding?: number[]; index?: number }> };
        if (!Array.isArray(payload.data) || payload.data.length !== texts.length) {
            throw new HttpError('ساختار خروجی Embedding معتبر نیست.', 502);
        }
        const sorted = [...payload.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        return sorted.map((item) => l2Normalize(Float32Array.from(item.embedding || [])));
    }

    if (provider === 'gemini') {
        const key = await resolveGeminiKey();
        const ai = new GoogleGenAI({
            apiKey: key,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
        });
        const result = await ai.models.embedContent({
            model: model.trim() || 'gemini-embedding-2',
            contents: texts
        });
        const embeddings = result.embeddings || [];
        if (embeddings.length !== texts.length) {
            throw new HttpError('تعداد بردارهای برگشتی از Gemini Embedding تطابق ندارد.', 502);
        }
        return embeddings.map((e) => l2Normalize(Float32Array.from(e.values || [])));
    }

    return texts.map((t) => embedLocalFast(t));
}

/* ----------------------------- Indexing Runner ----------------------------- */

export async function getRagStatus(): Promise<RagIndexStatus> {
    const store = await loadRagStore();
    const snapshot = await getLibrarySnapshot();
    const bookMap = new Map(snapshot.books.map((b) => [b.filename, b]));

    let outdated = 0;
    for (const book of snapshot.books) {
        const indexed = store.books[book.filename];
        const mtimeMs = Math.floor(Date.parse(book.modifiedAt) || 0);
        if (!indexed || indexed.size !== book.size || Math.abs(indexed.mtimeMs - mtimeMs) > 2000) {
            outdated += 1;
        }
    }
    for (const filename of Object.keys(store.books)) {
        if (!bookMap.has(filename)) outdated += 1;
    }

    return {
        status: activeJob.status,
        embedProvider: store.embedProvider,
        embedModel: store.embedModel,
        embedEndpoint: store.embedEndpoint,
        dimensions: store.dimensions,
        indexedBooks: Object.keys(store.books).length,
        totalLibraryBooks: snapshot.books.length,
        outdatedBooks: outdated,
        totalChunks: store.chunks.length,
        totalBooksToProcess: activeJob.totalBooksToProcess,
        processedBooks: activeJob.processedBooks,
        skippedBooks: activeJob.skippedBooks,
        currentBook: activeJob.currentBook,
        message: activeJob.message,
        error: activeJob.error,
        lastIndexedAt: store.updatedAt || null
    };
}

export async function clearRagIndex(): Promise<RagIndexStatus> {
    if (activeJob.status === 'running') {
        activeJob.cancelRequested = true;
    }
    const fresh = emptyStore();
    await saveRagStore(fresh);
    activeJob = {
        status: 'idle',
        totalBooksToProcess: 0,
        processedBooks: 0,
        skippedBooks: 0,
        currentBook: '',
        message: 'ایندکس امبدینگ پاک شد.',
        error: '',
        cancelRequested: false
    };
    return getRagStatus();
}

export async function startRagIndexing(opts: {
    embedProvider?: unknown;
    embedModel?: unknown;
    embedEndpoint?: unknown;
    apiKey?: unknown;
    force?: boolean;
}): Promise<RagIndexStatus> {
    if (activeJob.status === 'running') {
        throw new HttpError('فرآیند امبد کردن کتاب‌ها در حال اجراست.', 409);
    }

    const embedProvider = normalizeEmbedProvider(opts.embedProvider);
    const embedEndpoint =
        embedProvider === 'ollama'
            ? validateHttpEndpoint(opts.embedEndpoint, 'http://127.0.0.1:11434')
            : embedProvider === 'openai'
              ? validateHttpEndpoint(opts.embedEndpoint, 'http://127.0.0.1:1234/v1')
              : '';
    const embedModel =
        typeof opts.embedModel === 'string' && opts.embedModel.trim()
            ? opts.embedModel.trim()
            : embedProvider === 'ollama'
              ? 'bge-m3'
              : embedProvider === 'openai'
                ? 'text-embedding-nomic-embed-text-v1.5'
                : embedProvider === 'gemini'
                  ? 'gemini-embedding-2'
                  : 'builtin-persian-vector-v1';
    const apiKey = typeof opts.apiKey === 'string' ? opts.apiKey.trim() : '';

    // Probe embedder once up-front so endpoint/model errors fail fast & clearly
    const probe = await computeEmbeddings(['تست اتصال امبدینگ کتابخانه'], embedProvider, embedModel, embedEndpoint, apiKey);
    const probeDim = probe[0]?.length || LOCAL_DIMS;

    const existing = await loadRagStore();
    const providerChanged =
        opts.force === true ||
        existing.embedProvider !== embedProvider ||
        existing.embedModel !== embedModel ||
        existing.dimensions !== probeDim;

    const snapshot = await getLibrarySnapshot();

    activeJob = {
        status: 'running',
        totalBooksToProcess: snapshot.books.length,
        processedBooks: 0,
        skippedBooks: 0,
        currentBook: '',
        message: `آغاز امبد کردن ${snapshot.books.length} کتاب با ${embedModel}…`,
        error: '',
        cancelRequested: false
    };

    const run = async () => {
        try {
            const nextBooks: Record<string, RagIndexedBook> = providerChanged ? {} : { ...existing.books };
            const validFiles = new Set(snapshot.books.map((b) => b.filename));
            for (const key of Object.keys(nextBooks)) {
                if (!validFiles.has(key)) delete nextBooks[key];
            }

            const chunksByFile = new Map<string, RagChunk[]>();
            if (!providerChanged) {
                for (const chunk of existing.chunks) {
                    if (!validFiles.has(chunk.filename)) continue;
                    const arr = chunksByFile.get(chunk.filename) || [];
                    arr.push(chunk);
                    chunksByFile.set(chunk.filename, arr);
                }
            }

            const batchSize = embedProvider === 'local-fast' ? 64 : 16;

            for (const summary of snapshot.books) {
                if (activeJob.cancelRequested) break;
                activeJob.currentBook = String(summary.frontmatter['نام کتاب'] || summary.filename);

                const filePath = path.resolve(getLibraryDir(), ...summary.filename.split('/'));
                const stat = await fs.promises.stat(filePath).catch(() => null);
                if (!stat || !stat.isFile()) {
                    activeJob.processedBooks += 1;
                    continue;
                }

                const mtimeMs = Math.floor(stat.mtimeMs);
                const prevBook = nextBooks[summary.filename];
                if (
                    !providerChanged &&
                    prevBook &&
                    prevBook.size === stat.size &&
                    prevBook.mtimeMs === mtimeMs &&
                    chunksByFile.has(summary.filename)
                ) {
                    activeJob.skippedBooks += 1;
                    activeJob.processedBooks += 1;
                    continue;
                }

                const raw = await fs.promises.readFile(filePath, 'utf8');
                const meta = normalizeBookMetadata(parseFrontmatter(raw), summary.filename);
                const title = String(meta['نام کتاب'] || summary.filename);
                const author = String(meta['نویسنده'] || '');
                const section = String(meta['بخش'] || '');

                const split = splitBookIntoRagChunks(raw);
                const bookChunks: RagChunk[] = [];

                for (let offset = 0; offset < split.chunks.length; offset += batchSize) {
                    if (activeJob.cancelRequested) break;
                    const slice = split.chunks.slice(offset, offset + batchSize);
                    const textsForEmbed = slice.map(
                        (c) => `${title}${author ? ` - ${author}` : ''}${c.heading ? ` | ${c.heading}` : ''}\n${c.text}`
                    );
                    const vecs = await computeEmbeddings(
                        textsForEmbed,
                        embedProvider,
                        embedModel,
                        embedEndpoint,
                        apiKey
                    );
                    for (let j = 0; j < slice.length; j++) {
                        const c = slice[j];
                        bookChunks.push({
                            id: `${summary.filename}#${c.pageNumber}#${offset + j}`,
                            filename: summary.filename,
                            title,
                            author,
                            section,
                            pageNumber: c.pageNumber,
                            heading: c.heading,
                            text: c.text,
                            vecB64: encodeVec(vecs[j])
                        });
                    }
                }

                chunksByFile.set(summary.filename, bookChunks);
                nextBooks[summary.filename] = {
                    filename: summary.filename,
                    title,
                    author,
                    size: stat.size,
                    mtimeMs,
                    totalPages: split.totalPages,
                    chunkCount: bookChunks.length,
                    indexedAt: new Date().toISOString()
                };
                activeJob.processedBooks += 1;
            }

            const allChunks: RagChunk[] = [];
            for (const book of snapshot.books) {
                const list = chunksByFile.get(book.filename);
                if (list?.length) allChunks.push(...list);
            }

            const nextStore: RagIndexStore = {
                version: INDEX_VERSION,
                embedProvider,
                embedModel,
                embedEndpoint,
                dimensions: probeDim,
                updatedAt: new Date().toISOString(),
                books: nextBooks,
                chunks: allChunks
            };
            await saveRagStore(nextStore);

            activeJob.status = 'done';
            activeJob.currentBook = '';
            activeJob.message = `امبدینگ ${Object.keys(nextBooks).length} کتاب (${allChunks.length} بخش) کامل شد.`;
        } catch (error) {
            activeJob.status = 'error';
            activeJob.error =
                error instanceof Error ? error.message : 'خطا در امبد کردن کتاب‌ها رخ داد.';
            activeJob.message = activeJob.error;
        }
    };

    void run();
    return getRagStatus();
}

/* ----------------------------- Instant Vector + Hybrid Search ----------------------------- */

export async function searchRagIndex(
    query: string,
    opts: { topK?: number; activeBook?: string | null; apiKey?: string } = {}
): Promise<{
    hits: RagHit[];
    indexedBooks: number;
    totalChunks: number;
    embedProvider: RagEmbedProvider;
    embedModel: string;
}> {
    const store = await loadRagStore();
    if (!store.chunks.length) {
        return {
            hits: [],
            indexedBooks: 0,
            totalChunks: 0,
            embedProvider: store.embedProvider,
            embedModel: store.embedModel
        };
    }

    const topK = Math.max(1, Math.min(16, opts.topK ?? 7));
    const [queryVec] = await computeEmbeddings(
        [query],
        store.embedProvider,
        store.embedModel,
        store.embedEndpoint,
        opts.apiKey
    );
    const queryTokens = tokenizeNormalized(query);
    const normalizedQuery = normalizeFaAr(query).trim();

    const scored: Array<{ index: number; score: number }> = [];
    for (let i = 0; i < store.chunks.length; i++) {
        const chunk = store.chunks[i];
        if (opts.activeBook && chunk.filename !== opts.activeBook) continue;

        const vec = decodedVecs[i];
        if (!vec || vec.length !== queryVec.length) continue;

        let sim = dotProduct(queryVec, vec);

        // Hybrid lexical boost for exact Persian/Arabic terms & phrases
        if (queryTokens.length > 0) {
            const hay = normalizeFaAr(`${chunk.title} ${chunk.heading} ${chunk.text}`);
            let matchedTerms = 0;
            for (const tok of queryTokens) {
                if (hay.includes(tok)) matchedTerms += 1;
            }
            const coverage = matchedTerms / queryTokens.length;
            sim += coverage * 0.25;
            if (normalizedQuery.length >= 4 && hay.includes(normalizedQuery)) {
                sim += 0.2;
            }
        }

        if (sim > 0.05) {
            scored.push({ index: i, score: sim });
        }
    }

    scored.sort((a, b) => b.score - a.score);

    // Pick diverse topK hits (avoid stacking >2 chunks from same book page)
    const seenBookPage = new Map<string, number>();
    const hits: RagHit[] = [];
    for (const item of scored) {
        const c = store.chunks[item.index];
        const key = `${c.filename}#${c.pageNumber}`;
        const count = seenBookPage.get(key) || 0;
        if (count >= 1) continue;
        seenBookPage.set(key, count + 1);

        hits.push({
            filename: c.filename,
            title: c.title,
            author: c.author,
            section: c.section,
            pageNumber: c.pageNumber,
            heading: c.heading,
            excerpt: c.text.slice(0, 1200),
            score: Number(item.score.toFixed(4))
        });
        if (hits.length >= topK) break;
    }

    return {
        hits,
        indexedBooks: Object.keys(store.books).length,
        totalChunks: store.chunks.length,
        embedProvider: store.embedProvider,
        embedModel: store.embedModel
    };
}
