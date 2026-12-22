import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STORAGE_DIR } from './config.js';
import { findMovedBookPath, getLibrarySnapshot } from './library-index.js';
import { HttpError } from './http.js';

export type HighlightColor = 'amber' | 'emerald' | 'sky' | 'rose';

export interface BookPosition {
    scrollTop: number;
    pageIndex: number;
    progress: number;
    updatedAt: string;
}

export interface BookBookmark {
    id: string;
    label: string;
    pageIndex: number;
    pageLabel: string;
    scrollTop: number;
    createdAt: string;
}

export interface BookHighlight {
    id: string;
    pageIndex: number;
    pageLabel: string;
    quote: string;
    note: string;
    color: HighlightColor;
    createdAt: string;
    updatedAt: string;
}

export interface CustomShelf {
    id: string;
    name: string;
    color: HighlightColor;
    books: string[];
    createdAt: string;
    updatedAt: string;
}

export interface BookStudyRecord {
    filename: string;
    position: BookPosition | null;
    bookmarks: BookBookmark[];
    highlights: BookHighlight[];
    updatedAt: string;
}

interface StudyStoreShape {
    version: number;
    books: Record<string, BookStudyRecord>;
    shelves: CustomShelf[];
}

const STUDY_FILE = path.join(STORAGE_DIR, 'study-state.json');
const STORE_VERSION = 2;
const VALID_COLORS = new Set<HighlightColor>(['amber', 'emerald', 'sky', 'rose']);

let cachedStore: StudyStoreShape | null = null;
let writeQueue: Promise<void> = Promise.resolve();

function normalizeFilename(raw: unknown): string {
    return typeof raw === 'string' ? raw.replace(/\\/g, '/').trim() : '';
}

function emptyRecord(filename: string): BookStudyRecord {
    return {
        filename,
        position: null,
        bookmarks: [],
        highlights: [],
        updatedAt: new Date().toISOString()
    };
}

function sanitizeColor(raw: unknown): HighlightColor {
    return VALID_COLORS.has(raw as HighlightColor) ? (raw as HighlightColor) : 'amber';
}

function sanitizeBookmark(raw: unknown): BookBookmark | null {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : crypto.randomUUID();
    const label = String(item.label || '').trim().slice(0, 160) || 'نشانک';
    const pageIndex = Math.max(0, Math.floor(Number(item.pageIndex) || 0));
    const pageLabel = String(item.pageLabel || '').trim().slice(0, 80);
    const scrollTop = Math.max(0, Number(item.scrollTop) || 0);
    const createdAt = typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString();
    return { id, label, pageIndex, pageLabel, scrollTop, createdAt };
}

function sanitizeHighlight(raw: unknown): BookHighlight | null {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    const quote = String(item.quote || '').trim().slice(0, 4000);
    if (!quote) return null;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : crypto.randomUUID();
    const pageIndex = Math.max(0, Math.floor(Number(item.pageIndex) || 0));
    const pageLabel = String(item.pageLabel || '').trim().slice(0, 80);
    const note = String(item.note || '').trim().slice(0, 8000);
    const color = sanitizeColor(item.color);
    const now = new Date().toISOString();
    const createdAt = typeof item.createdAt === 'string' ? item.createdAt : now;
    const updatedAt = typeof item.updatedAt === 'string' ? item.updatedAt : createdAt;
    return { id, pageIndex, pageLabel, quote, note, color, createdAt, updatedAt };
}

function sanitizePosition(raw: unknown): BookPosition | null {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    const scrollTop = Math.max(0, Number(item.scrollTop) || 0);
    const pageIndex = Math.max(0, Math.floor(Number(item.pageIndex) || 0));
    const progress = Math.max(0, Math.min(100, Number(item.progress) || 0));
    const updatedAt = typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString();
    return { scrollTop, pageIndex, progress, updatedAt };
}

function sanitizeShelf(raw: unknown): CustomShelf | null {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    const name = String(item.name || '').trim().slice(0, 80);
    if (!name) return null;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : crypto.randomUUID();
    const color = sanitizeColor(item.color);
    const books = Array.isArray(item.books)
        ? [...new Set(item.books.map(normalizeFilename).filter(Boolean))]
        : [];
    const now = new Date().toISOString();
    const createdAt = typeof item.createdAt === 'string' ? item.createdAt : now;
    const updatedAt = typeof item.updatedAt === 'string' ? item.updatedAt : createdAt;
    return { id, name, color, books, createdAt, updatedAt };
}

async function loadStore(): Promise<StudyStoreShape> {
    if (cachedStore) return cachedStore;
    try {
        const raw = await fs.promises.readFile(STUDY_FILE, 'utf8');
        const parsed = JSON.parse(raw) as {
            version?: number;
            books?: Record<string, unknown>;
            shelves?: unknown[];
        };
        const books: Record<string, BookStudyRecord> = {};
        if (parsed && parsed.books && typeof parsed.books === 'object') {
            for (const [key, value] of Object.entries(parsed.books)) {
                if (!value || typeof value !== 'object') continue;
                const rec = value as Record<string, unknown>;
                const filename = normalizeFilename(rec.filename || key);
                if (!filename) continue;
                books[filename] = {
                    filename,
                    position: sanitizePosition(rec.position),
                    bookmarks: Array.isArray(rec.bookmarks)
                        ? rec.bookmarks.map(sanitizeBookmark).filter((b): b is BookBookmark => Boolean(b))
                        : [],
                    highlights: Array.isArray(rec.highlights)
                        ? rec.highlights.map(sanitizeHighlight).filter((h): h is BookHighlight => Boolean(h))
                        : [],
                    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString()
                };
            }
        }
        const shelves = Array.isArray(parsed?.shelves)
            ? parsed.shelves.map(sanitizeShelf).filter((s): s is CustomShelf => Boolean(s))
            : [];
        cachedStore = { version: STORE_VERSION, books, shelves };
    } catch {
        cachedStore = { version: STORE_VERSION, books: {}, shelves: [] };
    }
    return cachedStore;
}

function saveStore(store: StudyStoreShape): Promise<void> {
    writeQueue = writeQueue
        .catch(() => {})
        .then(async () => {
            await fs.promises.mkdir(STORAGE_DIR, { recursive: true });
            const tempPath = `${STUDY_FILE}.${process.pid}.tmp`;
            await fs.promises.writeFile(tempPath, JSON.stringify(store, null, 2) + '\n', 'utf8');
            await fs.promises.rename(tempPath, STUDY_FILE);
        });
    return writeQueue;
}

/**
 * If a user moved a book into a different subfolder on disk, migrate any saved
 * study record whose basename matches uniquely so notes & position survive.
 */
async function reconcileMovedKey(store: StudyStoreShape, requested: string): Promise<string> {
    const normalized = normalizeFilename(requested);
    if (!normalized) return '';
    if (store.books[normalized]) return normalized;

    const targetBase = path.posix.basename(normalized).normalize('NFC').toLowerCase();
    const candidates = Object.keys(store.books).filter(
        (key) => path.posix.basename(key).normalize('NFC').toLowerCase() === targetBase
    );
    if (candidates.length === 1) {
        const oldKey = candidates[0];
        const moved = await findMovedBookPath(oldKey);
        if (moved === normalized) {
            store.books[normalized] = { ...store.books[oldKey], filename: normalized };
            delete store.books[oldKey];
            await saveStore(store);
            return normalized;
        }
    }
    return normalized;
}

export async function getAllStudyState(): Promise<{
    books: Record<string, BookStudyRecord>;
    shelves: CustomShelf[];
}> {
    const store = await loadStore();
    return { books: store.books, shelves: store.shelves };
}

export async function createCustomShelf(input: { name?: unknown; color?: unknown }): Promise<CustomShelf> {
    const name = String(input.name || '').trim().slice(0, 80);
    if (!name) throw new HttpError('نام قفسه نمی‌تواند خالی باشد.');
    const store = await loadStore();
    const now = new Date().toISOString();
    const shelf: CustomShelf = {
        id: crypto.randomUUID(),
        name,
        color: sanitizeColor(input.color),
        books: [],
        createdAt: now,
        updatedAt: now
    };
    store.shelves.push(shelf);
    await saveStore(store);
    return shelf;
}

export async function updateCustomShelf(
    idInput: unknown,
    patch: { name?: unknown; color?: unknown; books?: unknown }
): Promise<CustomShelf> {
    const id = String(idInput || '').trim();
    if (!id) throw new HttpError('شناسهٔ قفسه معتبر نیست.');
    const store = await loadStore();
    const shelf = store.shelves.find((item) => item.id === id);
    if (!shelf) throw new HttpError('قفسهٔ موردنظر پیدا نشد.', 404);
    if (patch.name !== undefined) {
        const nextName = String(patch.name || '').trim().slice(0, 80);
        if (!nextName) throw new HttpError('نام قفسه نمی‌تواند خالی باشد.');
        shelf.name = nextName;
    }
    if (patch.color !== undefined) shelf.color = sanitizeColor(patch.color);
    if (Array.isArray(patch.books)) {
        shelf.books = [...new Set(patch.books.map(normalizeFilename).filter(Boolean))];
    }
    shelf.updatedAt = new Date().toISOString();
    await saveStore(store);
    return shelf;
}

export async function deleteCustomShelf(idInput: unknown): Promise<CustomShelf[]> {
    const id = String(idInput || '').trim();
    if (!id) throw new HttpError('شناسهٔ قفسه معتبر نیست.');
    const store = await loadStore();
    store.shelves = store.shelves.filter((item) => item.id !== id);
    await saveStore(store);
    return store.shelves;
}

export async function toggleBookInShelf(
    idInput: unknown,
    filenameInput: unknown
): Promise<CustomShelf> {
    const id = String(idInput || '').trim();
    const filename = normalizeFilename(filenameInput);
    if (!id || !filename) throw new HttpError('اطلاعات قفسه یا کتاب معتبر نیست.');
    const store = await loadStore();
    const shelf = store.shelves.find((item) => item.id === id);
    if (!shelf) throw new HttpError('قفسهٔ موردنظر پیدا نشد.', 404);
    const exists = shelf.books.includes(filename);
    shelf.books = exists
        ? shelf.books.filter((item) => item !== filename)
        : [...shelf.books, filename];
    shelf.updatedAt = new Date().toISOString();
    await saveStore(store);
    return shelf;
}

export async function getBookStudyState(filenameInput: unknown): Promise<BookStudyRecord> {
    const requested = normalizeFilename(filenameInput);
    if (!requested) throw new HttpError('نام فایل کتاب معتبر نیست.');
    const store = await loadStore();
    const key = await reconcileMovedKey(store, requested);
    return store.books[key] ?? emptyRecord(key);
}

export async function saveBookPosition(
    filenameInput: unknown,
    input: { scrollTop?: unknown; pageIndex?: unknown; progress?: unknown }
): Promise<BookPosition> {
    const requested = normalizeFilename(filenameInput);
    if (!requested) throw new HttpError('نام فایل کتاب معتبر نیست.');
    const store = await loadStore();
    const key = await reconcileMovedKey(store, requested);
    const record = store.books[key] ?? emptyRecord(key);
    const position: BookPosition = {
        scrollTop: Math.max(0, Number(input.scrollTop) || 0),
        pageIndex: Math.max(0, Math.floor(Number(input.pageIndex) || 0)),
        progress: Math.max(0, Math.min(100, Number(input.progress) || 0)),
        updatedAt: new Date().toISOString()
    };
    record.position = position;
    record.updatedAt = position.updatedAt;
    store.books[key] = record;
    await saveStore(store);
    return position;
}

export async function addBookBookmark(
    filenameInput: unknown,
    input: { label?: unknown; pageIndex?: unknown; pageLabel?: unknown; scrollTop?: unknown }
): Promise<BookBookmark[]> {
    const requested = normalizeFilename(filenameInput);
    if (!requested) throw new HttpError('نام فایل کتاب معتبر نیست.');
    const store = await loadStore();
    const key = await reconcileMovedKey(store, requested);
    const record = store.books[key] ?? emptyRecord(key);
    const bookmark: BookBookmark = {
        id: crypto.randomUUID(),
        label: String(input.label || '').trim().slice(0, 160) || 'نشانک مطالعه',
        pageIndex: Math.max(0, Math.floor(Number(input.pageIndex) || 0)),
        pageLabel: String(input.pageLabel || '').trim().slice(0, 80),
        scrollTop: Math.max(0, Number(input.scrollTop) || 0),
        createdAt: new Date().toISOString()
    };
    record.bookmarks.unshift(bookmark);
    record.updatedAt = bookmark.createdAt;
    store.books[key] = record;
    await saveStore(store);
    return record.bookmarks;
}

export async function deleteBookBookmark(filenameInput: unknown, bookmarkId: unknown): Promise<BookBookmark[]> {
    const requested = normalizeFilename(filenameInput);
    const id = String(bookmarkId || '').trim();
    if (!requested || !id) throw new HttpError('اطلاعات حذف نشانک معتبر نیست.');
    const store = await loadStore();
    const key = await reconcileMovedKey(store, requested);
    const record = store.books[key];
    if (!record) return [];
    record.bookmarks = record.bookmarks.filter((item) => item.id !== id);
    record.updatedAt = new Date().toISOString();
    await saveStore(store);
    return record.bookmarks;
}

export async function addBookHighlight(
    filenameInput: unknown,
    input: {
        quote?: unknown;
        note?: unknown;
        color?: unknown;
        pageIndex?: unknown;
        pageLabel?: unknown;
    }
): Promise<BookHighlight> {
    const requested = normalizeFilename(filenameInput);
    const quote = String(input.quote || '').trim().slice(0, 4000);
    if (!requested || !quote) throw new HttpError('متن انتخاب‌شده برای هایلایت خالی است.');
    const store = await loadStore();
    const key = await reconcileMovedKey(store, requested);
    const record = store.books[key] ?? emptyRecord(key);
    const now = new Date().toISOString();
    const highlight: BookHighlight = {
        id: crypto.randomUUID(),
        pageIndex: Math.max(0, Math.floor(Number(input.pageIndex) || 0)),
        pageLabel: String(input.pageLabel || '').trim().slice(0, 80),
        quote,
        note: String(input.note || '').trim().slice(0, 8000),
        color: sanitizeColor(input.color),
        createdAt: now,
        updatedAt: now
    };
    record.highlights.unshift(highlight);
    record.updatedAt = now;
    store.books[key] = record;
    await saveStore(store);
    return highlight;
}

export async function updateBookHighlight(
    filenameInput: unknown,
    highlightId: unknown,
    patch: { note?: unknown; color?: unknown }
): Promise<BookHighlight> {
    const requested = normalizeFilename(filenameInput);
    const id = String(highlightId || '').trim();
    if (!requested || !id) throw new HttpError('اطلاعات ویرایش هایلایت معتبر نیست.');
    const store = await loadStore();
    const key = await reconcileMovedKey(store, requested);
    const record = store.books[key];
    const target = record?.highlights.find((item) => item.id === id);
    if (!record || !target) throw new HttpError('هایلایت موردنظر پیدا نشد.', 404);
    if (patch.note !== undefined) target.note = String(patch.note || '').trim().slice(0, 8000);
    if (patch.color !== undefined) target.color = sanitizeColor(patch.color);
    const now = new Date().toISOString();
    target.updatedAt = now;
    record.updatedAt = now;
    await saveStore(store);
    return target;
}

export async function deleteBookHighlight(filenameInput: unknown, highlightId: unknown): Promise<BookHighlight[]> {
    const requested = normalizeFilename(filenameInput);
    const id = String(highlightId || '').trim();
    if (!requested || !id) throw new HttpError('اطلاعات حذف هایلایت معتبر نیست.');
    const store = await loadStore();
    const key = await reconcileMovedKey(store, requested);
    const record = store.books[key];
    if (!record) return [];
    record.highlights = record.highlights.filter((item) => item.id !== id);
    record.updatedAt = new Date().toISOString();
    await saveStore(store);
    return record.highlights;
}

const COLOR_LABELS: Record<HighlightColor, string> = {
    amber: 'کهربایی',
    emerald: 'سبز',
    sky: 'آبی',
    rose: 'رز'
};

export async function exportStudyNotesMarkdown(filenameFilter?: string | null): Promise<{
    fileName: string;
    asciiName: string;
    markdown: string;
}> {
    const store = await loadStore();
    const snapshot = await getLibrarySnapshot();
    const bookMetaMap = new Map(
        snapshot.books.map((book) => [
            book.filename,
            {
                title: String(book.frontmatter['نام کتاب'] || path.posix.basename(book.filename, '.md')),
                author: String(book.frontmatter['نویسنده'] || '')
            }
        ])
    );

    const filter = filenameFilter ? normalizeFilename(filenameFilter) : '';
    const entries = Object.values(store.books)
        .filter((rec) => (!filter || rec.filename === filter) && (rec.highlights.length > 0 || rec.bookmarks.length > 0))
        .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));

    const lines: string[] = [];
    if (filter) {
        const info = bookMetaMap.get(filter);
        lines.push(`# یادداشت‌ها و نقل‌قول‌های کتاب: ${info?.title || filter}`);
        if (info?.author) lines.push(`نویسنده: ${info.author}`);
    } else {
        lines.push('# یادداشت‌ها و نقل‌قول‌های من');
    }
    lines.push(`تاریخ خروجی: ${new Date().toLocaleDateString('fa-IR')}`);
    lines.push('');

    if (entries.length === 0) {
        lines.push('هنوز هایلایت، یادداشت یا نشانکی ثبت نشده است.');
    }

    for (const rec of entries) {
        const info = bookMetaMap.get(rec.filename);
        const title = info?.title || path.posix.basename(rec.filename, '.md');
        lines.push(`## ${title}`);
        if (info?.author) lines.push(`*نویسنده:* ${info.author}`);
        lines.push(`*مسیر:* \`${rec.filename}\``);
        lines.push('');

        if (rec.highlights.length > 0) {
            lines.push('### هایلایت‌ها و یادداشت‌ها');
            lines.push('');
            for (const hl of [...rec.highlights].sort((a, b) => a.pageIndex - b.pageIndex)) {
                const loc = hl.pageLabel || `صفحهٔ ${hl.pageIndex + 1}`;
                const quoteLines = hl.quote.split(/\r?\n/).map((line) => `> ${line}`);
                lines.push(...quoteLines);
                lines.push(`> — *${loc} · رنگ: ${COLOR_LABELS[hl.color] || hl.color}*`);
                if (hl.note) {
                    lines.push('');
                    lines.push(`**یادداشت:** ${hl.note}`);
                }
                lines.push('');
            }
        }

        if (rec.bookmarks.length > 0) {
            lines.push('### نشانک‌ها');
            lines.push('');
            for (const bm of [...rec.bookmarks].sort((a, b) => a.pageIndex - b.pageIndex)) {
                const loc = bm.pageLabel || `صفحهٔ ${bm.pageIndex + 1}`;
                lines.push(`- **${bm.label}** — ${loc}`);
            }
            lines.push('');
        }
        lines.push('---');
        lines.push('');
    }

    const baseName = filter
        ? `${(bookMetaMap.get(filter)?.title || 'notes').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60)}-notes.md`
        : 'my-reading-notes.md';
    return {
        fileName: baseName,
        asciiName: filter ? 'book-notes.md' : 'my-reading-notes.md',
        markdown: lines.join('\n')
    };
}
