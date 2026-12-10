import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
    GoogleGenAI,
    ThinkingLevel,
    Type,
    type Content,
    type FunctionDeclaration,
    type Part
} from '@google/genai';
import { getLibraryDir, STORAGE_DIR } from './config.js';
import { createBookSnapshot } from './backups.js';
import { HttpError } from './http.js';
import {
    frontmatterEndOffset,
    normalizeBookMetadata,
    parseFrontmatter,
    resolveBookPath,
    serializeBookFrontmatter
} from './library.js';
import { getLibrarySnapshot, invalidateCachedBook } from './library-index.js';
import { searchRagIndex, validateHttpEndpoint } from './rag.js';
import { getTranslationJob, getTranslationQueue, startTranslation } from './translate.js';
import { readTranslateConfig } from './translate-config.js';
import { readAppSettings } from './settings.js';
import { embedImagesInMarkdown } from './embed-images.js';

export type ChatProviderId = 'gemini' | 'ollama' | 'openai';
export type ChatAnswerMode = 'rag' | 'tools';

export type ChatModelId = string;
export type ChatRoleId = 'librarian' | 'translator' | 'analyst' | 'fast' | 'custom';

export interface ChatModelInfo {
    id: string;
    label: string;
    tierLabel: string;
    description: string;
    paidRecommended?: boolean;
}

export interface ChatRolePreset {
    id: ChatRoleId;
    label: string;
    description: string;
    recommendedModel: string;
    systemInstruction: string;
}

export interface ChatToolTrace {
    name: string;
    label: string;
    summary: string;
    ok: boolean;
}

export interface ChatCitation {
    filename: string;
    title: string;
    author: string;
    section: string;
    pageNumber: number;
    heading: string;
    excerpt: string;
    score: number;
}

export interface ChatUsage {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
}

export interface ChatMessageRecord {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    createdAt: string;
    provider?: ChatProviderId;
    model?: string;
    answerMode?: ChatAnswerMode;
    toolTraces?: ChatToolTrace[];
    citations?: ChatCitation[];
    savedFiles?: string[];
    usage?: ChatUsage;
}

export interface ChatSessionPublic {
    id: string;
    title: string;
    provider: ChatProviderId;
    endpoint: string;
    model: string;
    role: ChatRoleId;
    answerMode: ChatAnswerMode;
    systemInstruction: string;
    activeBook: string | null;
    messages: ChatMessageRecord[];
    createdAt: string;
    updatedAt: string;
}

interface StoredChatSession extends ChatSessionPublic {
    contents: Content[];
}

interface ChatStoreShape {
    version: number;
    activeSessionId: string | null;
    sessions: StoredChatSession[];
}

const CHAT_STORE_FILE = path.join(STORAGE_DIR, 'chat-sessions.json');
const STORE_VERSION = 2;
const MAX_SESSIONS = 30;
const MAX_CONTENTS_ENTRIES = 80;
const MAX_TOOL_TURNS = 10;

export const CHAT_MODELS: ChatModelInfo[] = [
    {
        id: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen (پیش‌فرض)',
        tierLabel: 'عمومی',
        description: 'متعادل و توانمند برای گفت‌وگو، خواندن کتاب‌ها، ترجمه و ذخیرهٔ روزمره.'
    },
    {
        id: 'gemini-3.1-flash-lite',
        label: 'Gemini 3.1 Flash Lite',
        tierLabel: 'سریع',
        description: 'بسیار سریع و سبک برای جست‌وجو، پرسش‌وپاسخ کوتاه و کارهای فوری.'
    },
    {
        id: 'gemma-4-31b-it',
        label: 'Gemma 4 31B IT',
        tierLabel: 'رایگان',
        description: 'مدل باز ۳۱ میلیاردی گوگل مناسب کار با کلید رایگان AI Studio.'
    }
];

export const CHAT_ROLES: ChatRolePreset[] = [
    {
        id: 'librarian',
        label: 'کتابدار و مترجم هوشمند',
        description: 'پاسخ‌گویی مستند از کتاب‌ها، خواندن، ترجمه و ذخیرهٔ نسخهٔ ترجمه‌شده.',
        recommendedModel: 'gemini-4-hydrogen',
        systemInstruction: `تو «دستیار کتابخانه فارسی MD» هستی؛ یک کتابدار، پژوهشگر و مترجم دقیق و خوش‌بیان به زبان فارسی.

اصول کار:
1. پاسخ‌هایت را حرفه‌ای، ساختارمند (با عنوان‌بندی، بولت‌پوینت و نقل‌قول دقیق) و کاملاً مستند به متن کتاب‌ها بنویس.
2. در حالت «پاسخ مستقیم از امبدینگ»، فقط بر پایهٔ منابع بازیابی‌شده پاسخ بده و هر ادعا را با ذکر نام کتاب و شمارهٔ صفحه مستند کن.
3. در حالت «ابزار کتابخانه»، می‌توانی فهرست کتاب‌ها را ببینی، صفحات کتاب را بخوانی، ترجمه کنی و نتیجه را در کتابخانه ذخیره کنی.`
    },
    {
        id: 'translator',
        label: 'مترجم تخصصی کتاب',
        description: 'ترجمهٔ امانت‌دارانه و یکدست با حفظ کامل ساختار Markdown و ذخیرهٔ خودکار.',
        recommendedModel: 'gemini-4-hydrogen',
        systemInstruction: `تو یک مترجم حرفه‌ای کتاب‌های علمی، اسلامی، فلسفی و ادبی هستی که مستقیماً روی کتابخانهٔ مارک‌داون کاربر کار می‌کنی.

وظیفهٔ اصلی تو:
- ابتدا صفحات مورد نظر کتاب را با read_book_pages بخوان.
- متن را به فارسی معیار، رسا، امانت‌دارانه و دقیق ترجمه کن؛ هیچ جمله‌ای را حذف نکن و توضیح اضافه از خودت وارد متن ترجمه نکن.
- ساختار Markdown (تیترها، پاورقی‌ها، جدول‌ها، لینک‌ها، نقل‌قول‌ها و جداکننده‌های صفحه ---) را کاملاً حفظ کن.
- ترجمهٔ نهایی را حتماً با save_book_translation (در یک فایل جدید با پسوند -fa.md یا در فایل مقصد مشخص‌شده توسط کاربر) یا patch_book_pages_translation در کتابخانه ذخیره کن.
- در پایان هر نوبت، دقیقاً اعلام کن کدام صفحات ترجمه و در چه فایلی ذخیره شدند.`
    },
    {
        id: 'analyst',
        label: 'تحلیل‌گر و پژوهشگر عمیق',
        description: 'تحلیل ساختاری، استخراج مفاهیم کلیدی، نقد و مقایسهٔ مستند میان کتاب‌ها.',
        recommendedModel: 'gemini-4-hydrogen',
        systemInstruction: `تو یک پژوهشگر، منتقد ادبی و تحلیل‌گر علمی عمیق هستی.
- پاسخ‌هایت را به‌صورت تحلیلی، دسته‌بندی‌شده و مستند به شمارهٔ صفحه و نام کتاب بنویس.
- اگر شواهد متنی از چند کتاب یا چند صفحه بازیابی شده، دیدگاه‌ها را مقایسه و جمع‌بندی علمی ارائه کن.`
    },
    {
        id: 'fast',
        label: 'دستیار سریع مطالعه',
        description: 'پاسخ‌های کوتاه، یافتن سریع مطالب و خلاصه‌سازی فوری.',
        recommendedModel: 'gemini-3.1-flash-lite',
        systemInstruction: `تو دستیار سریع کتابخانه هستی. پاسخ‌ها را کوتاه، دقیق، شفاف و مستند به شماره صفحه و نام کتاب به فارسی بنویس.`
    },
    {
        id: 'custom',
        label: 'دستورالعمل سفارشی',
        description: 'دستورالعمل سیستم دلخواه شما با پشتیبانی از مدل‌های آنلاین و آفلاین.',
        recommendedModel: 'gemini-4-hydrogen',
        systemInstruction: `تو دستیار هوشمند کتابخانهٔ فارسی MD هستی. مطابق دستورالعمل کاربر عمل کن و پاسخ‌ها را به فارسی حرفه‌ای و مستند بنویس.`
    }
];

const GEMINI_MODEL_IDS = new Set<string>(CHAT_MODELS.map((m) => m.id));
const ROLE_MAP = new Map<string, ChatRolePreset>(CHAT_ROLES.map((r) => [r.id, r]));

export function normalizeChatProvider(value: unknown): ChatProviderId {
    if (value === 'ollama' || value === 'openai') return value;
    return 'gemini';
}

export function normalizeAnswerMode(value: unknown): ChatAnswerMode {
    return value === 'tools' ? 'tools' : 'rag';
}

export function normalizeChatModel(value: unknown, provider: ChatProviderId = 'gemini'): string {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (provider === 'gemini') {
        return GEMINI_MODEL_IDS.has(raw) ? raw : 'gemini-4-hydrogen';
    }
    if (provider === 'ollama') {
        return raw || 'qwen2.5:7b';
    }
    return raw || 'local-model';
}

export function normalizeChatRole(value: unknown): ChatRoleId {
    return typeof value === 'string' && ROLE_MAP.has(value) ? (value as ChatRoleId) : 'librarian';
}

function defaultEndpointFor(provider: ChatProviderId): string {
    if (provider === 'ollama') return 'http://127.0.0.1:11434';
    if (provider === 'openai') return 'http://127.0.0.1:1234/v1';
    return '';
}

let storeCache: ChatStoreShape | null = null;
let storeLoadPromise: Promise<ChatStoreShape> | null = null;

async function loadStore(): Promise<ChatStoreShape> {
    if (storeCache) return storeCache;
    if (storeLoadPromise) return storeLoadPromise;
    storeLoadPromise = (async () => {
        try {
            const raw = await fs.promises.readFile(CHAT_STORE_FILE, 'utf8');
            const parsed = JSON.parse(raw) as Partial<ChatStoreShape>;
            if (parsed && Array.isArray(parsed.sessions)) {
                const sessions = parsed.sessions.slice(0, MAX_SESSIONS).map((s) => {
                    const provider = normalizeChatProvider((s as Partial<StoredChatSession>).provider);
                    return {
                        ...s,
                        provider,
                        endpoint:
                            typeof (s as Partial<StoredChatSession>).endpoint === 'string'
                                ? (s as Partial<StoredChatSession>).endpoint!
                                : defaultEndpointFor(provider),
                        model: normalizeChatModel(s.model, provider),
                        role: normalizeChatRole(s.role),
                        answerMode: normalizeAnswerMode((s as Partial<StoredChatSession>).answerMode),
                        messages: Array.isArray(s.messages) ? s.messages : [],
                        contents: Array.isArray(s.contents) ? s.contents : []
                    } as StoredChatSession;
                });
                storeCache = {
                    version: STORE_VERSION,
                    activeSessionId:
                        typeof parsed.activeSessionId === 'string' ? parsed.activeSessionId : null,
                    sessions
                };
                return storeCache;
            }
        } catch {
            // Fresh store
        }
        storeCache = { version: STORE_VERSION, activeSessionId: null, sessions: [] };
        return storeCache;
    })().finally(() => {
        storeLoadPromise = null;
    });
    return storeLoadPromise;
}

async function saveStore(store: ChatStoreShape): Promise<void> {
    storeCache = store;
    await fs.promises.mkdir(STORAGE_DIR, { recursive: true });
    const tempPath = `${CHAT_STORE_FILE}.${process.pid}.${Date.now()}.tmp`;
    try {
        await fs.promises.writeFile(tempPath, JSON.stringify(store, null, 2), 'utf8');
        await fs.promises.rename(tempPath, CHAT_STORE_FILE);
    } catch (error) {
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        throw error;
    }
}

function toPublicSession(session: StoredChatSession): ChatSessionPublic {
    const { contents: _contents, ...pub } = session;
    return pub;
}

function createDefaultSession(opts: {
    title?: string;
    provider?: unknown;
    endpoint?: unknown;
    model?: unknown;
    role?: unknown;
    answerMode?: unknown;
    systemInstruction?: string;
    activeBook?: string | null;
} = {}): StoredChatSession {
    const provider = normalizeChatProvider(opts.provider);
    const endpoint =
        provider === 'gemini'
            ? ''
            : validateHttpEndpoint(opts.endpoint, defaultEndpointFor(provider));
    const role = normalizeChatRole(opts.role);
    const preset = ROLE_MAP.get(role) || CHAT_ROLES[0];
    const model = opts.model
        ? normalizeChatModel(opts.model, provider)
        : provider === 'gemini'
          ? preset.recommendedModel
          : normalizeChatModel('', provider);
    const answerMode = normalizeAnswerMode(opts.answerMode);
    const now = new Date().toISOString();
    return {
        id: crypto.randomUUID(),
        title: (opts.title || 'گفت‌وگوی جدید').trim().slice(0, 80) || 'گفت‌وگوی جدید',
        provider,
        endpoint,
        model,
        role,
        answerMode,
        systemInstruction:
            typeof opts.systemInstruction === 'string' && opts.systemInstruction.trim()
                ? opts.systemInstruction.trim()
                : preset.systemInstruction,
        activeBook: typeof opts.activeBook === 'string' && opts.activeBook ? opts.activeBook : null,
        messages: [],
        contents: [],
        createdAt: now,
        updatedAt: now
    };
}

export async function getChatBootstrap(): Promise<{
    models: ChatModelInfo[];
    roles: ChatRolePreset[];
    sessions: Array<{
        id: string;
        title: string;
        provider: ChatProviderId;
        model: string;
        role: ChatRoleId;
        answerMode: ChatAnswerMode;
        activeBook: string | null;
        messageCount: number;
        updatedAt: string;
    }>;
    activeSession: ChatSessionPublic;
}> {
    const store = await loadStore();
    if (!store.sessions.length) {
        const fresh = createDefaultSession();
        store.sessions.unshift(fresh);
        store.activeSessionId = fresh.id;
        await saveStore(store);
    }
    const active =
        store.sessions.find((s) => s.id === store.activeSessionId) || store.sessions[0];
    store.activeSessionId = active.id;

    return {
        models: CHAT_MODELS,
        roles: CHAT_ROLES,
        sessions: store.sessions.map((s) => ({
            id: s.id,
            title: s.title,
            provider: s.provider,
            model: s.model,
            role: s.role,
            answerMode: s.answerMode,
            activeBook: s.activeBook,
            messageCount: s.messages.length,
            updatedAt: s.updatedAt
        })),
        activeSession: toPublicSession(active)
    };
}

export async function getChatSession(id: unknown): Promise<ChatSessionPublic> {
    const store = await loadStore();
    const session = store.sessions.find((s) => s.id === id);
    if (!session) throw new HttpError('گفت‌وگوی مورد نظر پیدا نشد.', 404);
    store.activeSessionId = session.id;
    await saveStore(store);
    return toPublicSession(session);
}

export async function createChatSession(opts: {
    title?: string;
    provider?: unknown;
    endpoint?: unknown;
    model?: unknown;
    role?: unknown;
    answerMode?: unknown;
    systemInstruction?: string;
    activeBook?: string | null;
} = {}): Promise<ChatSessionPublic> {
    const store = await loadStore();
    const session = createDefaultSession(opts);
    store.sessions.unshift(session);
    if (store.sessions.length > MAX_SESSIONS) {
        store.sessions = store.sessions.slice(0, MAX_SESSIONS);
    }
    store.activeSessionId = session.id;
    await saveStore(store);
    return toPublicSession(session);
}

export async function updateChatSessionSettings(opts: {
    sessionId: unknown;
    provider?: unknown;
    endpoint?: unknown;
    model?: unknown;
    role?: unknown;
    answerMode?: unknown;
    systemInstruction?: unknown;
    activeBook?: unknown;
    title?: unknown;
}): Promise<ChatSessionPublic> {
    const store = await loadStore();
    const session = store.sessions.find((s) => s.id === opts.sessionId);
    if (!session) throw new HttpError('گفت‌وگوی مورد نظر پیدا نشد.', 404);

    if (opts.provider !== undefined) {
        session.provider = normalizeChatProvider(opts.provider);
        if (session.provider !== 'gemini' && !session.endpoint) {
            session.endpoint = defaultEndpointFor(session.provider);
        }
    }
    if (opts.endpoint !== undefined) {
        session.endpoint =
            session.provider === 'gemini'
                ? ''
                : validateHttpEndpoint(opts.endpoint, defaultEndpointFor(session.provider));
    }
    if (opts.role !== undefined) {
        session.role = normalizeChatRole(opts.role);
    }
    if (opts.answerMode !== undefined) {
        session.answerMode = normalizeAnswerMode(opts.answerMode);
    }
    if (opts.model !== undefined) {
        session.model = normalizeChatModel(opts.model, session.provider);
    }
    if (typeof opts.systemInstruction === 'string') {
        session.systemInstruction = opts.systemInstruction.trim() || CHAT_ROLES[0].systemInstruction;
    }
    if (opts.activeBook === null || opts.activeBook === '') {
        session.activeBook = null;
    } else if (typeof opts.activeBook === 'string' && resolveBookPath(opts.activeBook)) {
        session.activeBook = opts.activeBook;
    }
    if (typeof opts.title === 'string' && opts.title.trim()) {
        session.title = opts.title.trim().slice(0, 80);
    }
    session.updatedAt = new Date().toISOString();
    await saveStore(store);
    return toPublicSession(session);
}

export async function deleteChatSession(id: unknown): Promise<{ activeSession: ChatSessionPublic }> {
    const store = await loadStore();
    const index = store.sessions.findIndex((s) => s.id === id);
    if (index >= 0) {
        store.sessions.splice(index, 1);
    }
    if (!store.sessions.length) {
        store.sessions.push(createDefaultSession());
    }
    store.activeSessionId = store.sessions[0].id;
    await saveStore(store);
    return { activeSession: toPublicSession(store.sessions[0]) };
}

/* ------------------------------- Local Model Discovery ------------------------------- */

export async function listLocalModels(opts: {
    provider?: unknown;
    endpoint?: unknown;
    apiKey?: unknown;
}): Promise<{
    provider: 'ollama' | 'openai';
    endpoint: string;
    models: Array<{ id: string; sizeBytes?: number; isEmbedding: boolean }>;
}> {
    const provider = opts.provider === 'openai' ? 'openai' : 'ollama';
    const endpoint = validateHttpEndpoint(
        opts.endpoint,
        provider === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:1234/v1'
    );
    const apiKey = typeof opts.apiKey === 'string' ? opts.apiKey.trim() : '';

    const isEmbeddingName = (name: string) =>
        /(embed|bge|nomic|minilm|arctic|e5-|gte-)/i.test(name);

    try {
        if (provider === 'ollama') {
            const res = await fetch(`${endpoint}/api/tags`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = (await res.json()) as {
                models?: Array<{ name?: string; model?: string; size?: number }>;
            };
            const list = (data.models || [])
                .map((m) => String(m.name || m.model || '').trim())
                .filter(Boolean)
                .map((id, i) => ({
                    id,
                    sizeBytes: data.models?.[i]?.size,
                    isEmbedding: isEmbeddingName(id)
                }));
            return { provider, endpoint, models: list };
        }

        const modelsUrl = endpoint.endsWith('/models')
            ? endpoint
            : endpoint.endsWith('/v1')
              ? `${endpoint}/models`
              : `${endpoint}/v1/models`;
        const res = await fetch(modelsUrl, {
            headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { data?: Array<{ id?: string }> };
        const list = (data.data || [])
            .map((m) => String(m.id || '').trim())
            .filter(Boolean)
            .map((id) => ({ id, isEmbedding: isEmbeddingName(id) }));
        return { provider, endpoint, models: list };
    } catch (error) {
        const msg = error instanceof Error ? error.message : 'اتصال برقرار نشد.';
        throw new HttpError(
            `اتصال به سرور محلی (${endpoint}) برقرار نشد: ${msg}. مطمئن شوید سرویس آفلاین (مثل Ollama یا LM Studio) روشن است.`,
            502
        );
    }
}

/* ---------------------------------- Book Helpers & Tools ---------------------------------- */

interface ParsedBookPages {
    frontmatterText: string;
    frontmatter: Record<string, unknown>;
    newline: string;
    pages: string[];
    usesDashSeparator: boolean;
}

function splitMarkdownBook(raw: string): ParsedBookPages {
    const hasBom = raw.charCodeAt(0) === 0xfeff;
    const clean = hasBom ? raw.slice(1) : raw;
    const newline = clean.includes('\r\n') ? '\r\n' : '\n';
    const fmOffset = frontmatterEndOffset(clean);
    const frontmatterText = clean.slice(0, fmOffset);
    const frontmatter = parseFrontmatter(clean);
    const body = clean.slice(fmOffset).replace(/\r\n/g, '\n');

    const dashChunks = body.split(/\n\s*---\s*\n/);
    if (dashChunks.length > 1) {
        return {
            frontmatterText,
            frontmatter,
            newline,
            pages: dashChunks.map((p) => p.trim()).filter((p) => p.length > 0),
            usesDashSeparator: true
        };
    }

    const lines = body.split('\n');
    const pages: string[] = [];
    let current: string[] = [];
    let currentLen = 0;
    const MAX_CHUNK = 4500;
    const flush = () => {
        const joined = current.join('\n').trim();
        if (joined) pages.push(joined);
        current = [];
        currentLen = 0;
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const isHeading = /^\s*#{1,6}\s+/.test(line);
        if (isHeading && currentLen > MAX_CHUNK * 0.4) flush();
        current.push(line);
        currentLen += line.length + 1;
        if (!line.trim() && currentLen >= MAX_CHUNK) flush();
    }
    flush();

    return {
        frontmatterText,
        frontmatter,
        newline,
        pages: pages.length ? pages : [body.trim()].filter(Boolean),
        usesDashSeparator: false
    };
}

function buildTranslatedTargetFilename(sourceFilename: string, requestedTarget?: string): string {
    const normalizedSource = sourceFilename.replace(/\\/g, '/');
    if (requestedTarget && typeof requestedTarget === 'string' && requestedTarget.trim()) {
        let candidate = requestedTarget.trim().replace(/\\/g, '/').replace(/^\/+/, '');
        if (!candidate.toLowerCase().endsWith('.md')) candidate += '.md';
        if (resolveBookPath(candidate)) return candidate;
    }
    const dir = path.posix.dirname(normalizedSource);
    const ext = path.posix.extname(normalizedSource) || '.md';
    const stem = path.posix.basename(normalizedSource, ext);
    const baseName = stem.endsWith('-fa') ? stem : `${stem}-fa`;
    return dir === '.' ? `${baseName}.md` : `${dir}/${baseName}.md`;
}

async function resolveUniqueNewFilename(desired: string): Promise<string> {
    const parsedPath = resolveBookPath(desired);
    if (!parsedPath) throw new Error('نام فایل مقصد معتبر نیست.');
    if (!fs.existsSync(parsedPath)) return desired;
    const dir = path.posix.dirname(desired);
    const stem = path.posix.basename(desired, '.md');
    for (let i = 2; i <= 50; i++) {
        const candidate = dir === '.' ? `${stem}-${i}.md` : `${dir}/${stem}-${i}.md`;
        const abs = resolveBookPath(candidate);
        if (abs && !fs.existsSync(abs)) return candidate;
    }
    return `${dir === '.' ? '' : `${dir}/`}${stem}-${Date.now()}.md`;
}

async function atomicWriteBook(filePath: string, content: string): Promise<void> {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    const tempPath = path.join(
        path.dirname(filePath),
        `.${path.basename(filePath)}.chat-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`
    );
    try {
        await fs.promises.writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' });
        await fs.promises.rename(tempPath, filePath);
    } catch (error) {
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        throw error;
    }
}

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
    {
        name: 'list_library_books',
        description:
            'فهرست کتاب‌های موجود در کتابخانه را برمی‌گرداند. می‌توان با query یا folder فیلتر کرد.',
        parameters: {
            type: Type.OBJECT,
            properties: {
                query: {
                    type: Type.STRING,
                    description: 'عبارت جست‌وجو در نام کتاب، نویسنده، مترجم، برچسب یا نام فایل (اختیاری)'
                },
                folder: {
                    type: Type.STRING,
                    description: 'فیلتر براساس پوشه (اختیاری)'
                },
                limit: {
                    type: Type.NUMBER,
                    description: 'حداکثر تعداد کتاب‌های برگشتی (پیش‌فرض ۳۰، حداکثر ۱۰۰)'
                }
            }
        }
    },
    {
        name: 'search_inside_book',
        description:
            'جست‌وجوی یک واژه یا عبارت در صفحات یک کتاب خاص و بازگرداندن شمارهٔ صفحات و برش متن مطابق.',
        parameters: {
            type: Type.OBJECT,
            properties: {
                filename: {
                    type: Type.STRING,
                    description: 'مسیر دقیق فایل کتاب در کتابخانه (مثلاً book.md یا folder/book.md)'
                },
                query: {
                    type: Type.STRING,
                    description: 'واژه یا عبارت مورد جست‌وجو'
                },
                maxHits: {
                    type: Type.NUMBER,
                    description: 'حداکثر تعداد نتیجه (پیش‌فرض ۱۵)'
                }
            },
            required: ['filename', 'query']
        }
    },
    {
        name: 'read_book_pages',
        description:
            'فراداده و متن صفحات مشخصی از یک کتاب مارک‌داون را می‌خواند. برای خواندن کتاب از شماره صفحه ۱ شروع کنید.',
        parameters: {
            type: Type.OBJECT,
            properties: {
                filename: {
                    type: Type.STRING,
                    description: 'مسیر دقیق فایل کتاب در کتابخانه'
                },
                startPage: {
                    type: Type.NUMBER,
                    description: 'شماره صفحه شروع (از ۱، پیش‌فرض ۱)'
                },
                endPage: {
                    type: Type.NUMBER,
                    description: 'شماره صفحه پایان (اختیاری؛ پیش‌فرض startPage + 2)'
                },
                maxChars: {
                    type: Type.NUMBER,
                    description: 'حداکثر کاراکتر خروجی (پیش‌فرض ۲۴۰۰۰)'
                }
            },
            required: ['filename']
        }
    },
    {
        name: 'save_book_translation',
        description:
            'متن مارک‌داون ترجمه‌شدهٔ یک کتاب یا بخش خوانده‌شده را در کتابخانه ذخیره می‌کند (در فایل جدید یا روی فایل اصلی با تهیهٔ نسخهٔ پشتیبان).',
        parameters: {
            type: Type.OBJECT,
            properties: {
                sourceFilename: {
                    type: Type.STRING,
                    description: 'نام فایل کتاب مبدأ در کتابخانه'
                },
                translatedMarkdown: {
                    type: Type.STRING,
                    description:
                        'متن مارک‌داون کامل ترجمه‌شده (می‌تواند فقط بدنه باشد که در آن صورت فرادادهٔ کتاب به‌طور خودکار تنظیم و حفظ می‌شود).'
                },
                saveMode: {
                    type: Type.STRING,
                    description:
                        'نحوهٔ ذخیره: "new_file" برای ساخت/نوشتن فایل جدید ترجمه‌شده (پیش‌فرض و امن) یا "overwrite_source" برای جایگزینی فایل اصلی پس از تهیهٔ پشتیبان.'
                },
                targetFilename: {
                    type: Type.STRING,
                    description:
                        'مسیر فایل مقصد هنگام saveMode="new_file" (اختیاری؛ مثلاً folder/book-fa.md)'
                },
                overwriteTarget: {
                    type: Type.BOOLEAN,
                    description:
                        'اگر true باشد و targetFilename از قبل وجود داشته باشد، به‌جای ساخت فایل جدید روی همان فایل مقصد می‌نویسد.'
                },
                translatedTitle: {
                    type: Type.STRING,
                    description: 'عنوان فارسی/ترجمه‌شدهٔ کتاب برای ثبت در فراداده (اختیاری)'
                },
                translatorName: {
                    type: Type.STRING,
                    description: 'نام مترجم برای ثبت در فراداده (اختیاری)'
                }
            },
            required: ['sourceFilename', 'translatedMarkdown']
        }
    },
    {
        name: 'patch_book_pages_translation',
        description:
            'صفحات مشخصی (pageStart تا pageEnd، یک‌مبنا) از یک کتاب را با متن ترجمه‌شدهٔ جدید جایگزین و بقیهٔ صفحات کتاب را دست‌نخورده حفظ می‌کند.',
        parameters: {
            type: Type.OBJECT,
            properties: {
                filename: {
                    type: Type.STRING,
                    description: 'نام فایل کتابی که باید صفحات آن به‌روزرسانی شود.'
                },
                pageStart: {
                    type: Type.NUMBER,
                    description: 'شماره صفحهٔ شروع برای جایگزینی (از ۱)'
                },
                pageEnd: {
                    type: Type.NUMBER,
                    description: 'شماره صفحهٔ پایان برای جایگزینی (از ۱)'
                },
                translatedPagesMarkdown: {
                    type: Type.STRING,
                    description:
                        'متن ترجمه‌شده برای این بازه از صفحات (در صورت چند صفحه، با --- در سطر جداگانه جدا شوند).'
                },
                translatedTitle: {
                    type: Type.STRING,
                    description: 'عنوان ترجمه‌شده در فراداده (اختیاری)'
                },
                translatorName: {
                    type: Type.STRING,
                    description: 'نام مترجم برای ثبت در فراداده (اختیاری)'
                }
            },
            required: ['filename', 'pageStart', 'pageEnd', 'translatedPagesMarkdown']
        }
    },
    {
        name: 'start_full_book_translation',
        description:
            'موتور ترجمهٔ خودکار کل کتاب را در پس‌زمینه برای یک کتاب اجرا می‌کند (پشتیبان می‌گیرد، تمام صفحات را ترجمه و روی فایل ذخیره می‌کند).',
        parameters: {
            type: Type.OBJECT,
            properties: {
                filename: {
                    type: Type.STRING,
                    description: 'مسیر دقیق فایل کتاب در کتابخانه'
                },
                target: {
                    type: Type.STRING,
                    description: 'کد زبان مقصد (پیش‌فرض "fa" برای فارسی)'
                },
                bilingual: {
                    type: Type.BOOLEAN,
                    description: 'آیا ترجمه به‌صورت دوزبانه (اصلی + ترجمه) ذخیره شود؟'
                },
                pageRange: {
                    type: Type.STRING,
                    description: 'محدودهٔ صفحات اختیاری (مثلاً "1-10")'
                },
                mode: {
                    type: Type.STRING,
                    description: '"translate" (ترجمهٔ عادی) یا "review" (بازبینی و ترمیم)'
                },
                force: {
                    type: Type.BOOLEAN,
                    description: 'ترجمهٔ دوباره حتی اگر در حافظه باشد'
                }
            },
            required: ['filename']
        }
    },
    {
        name: 'get_full_book_translation_status',
        description: 'وضعیت کنونی کار ترجمهٔ خودکار کامل کتاب و صف ترجمه را برمی‌گرداند.'
    }
];

interface ToolExecutionContext {
    savedFiles: Set<string>;
    libraryChanged: boolean;
    startedTranslationJob: boolean;
}

async function executeChatTool(
    name: string,
    args: Record<string, unknown>,
    execCtx: ToolExecutionContext
): Promise<{ result: Record<string, unknown>; trace: ChatToolTrace }> {
    try {
        if (name === 'list_library_books') {
            const snapshot = await getLibrarySnapshot();
            const q = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
            const folder = typeof args.folder === 'string' ? args.folder.trim().toLowerCase() : '';
            const limit = Math.max(1, Math.min(100, Number(args.limit) || 30));

            let matched = snapshot.books;
            if (folder) {
                matched = matched.filter((b) => b.filename.toLowerCase().startsWith(`${folder}/`));
            }
            if (q) {
                matched = matched.filter((b) => {
                    const fm = b.frontmatter || {};
                    const hay = [
                        b.filename,
                        fm['نام کتاب'],
                        fm['نویسنده'],
                        fm['مترجم'],
                        fm['بخش'],
                        Array.isArray(fm['برچسب ها']) ? fm['برچسب ها'].join(' ') : ''
                    ]
                        .join(' ')
                        .toLowerCase();
                    return hay.includes(q);
                });
            }

            const items = matched.slice(0, limit).map((b) => ({
                filename: b.filename,
                title: String(b.frontmatter['نام کتاب'] || b.filename),
                author: String(b.frontmatter['نویسنده'] || ''),
                translator: String(b.frontmatter['مترجم'] || ''),
                section: String(b.frontmatter['بخش'] || ''),
                tags: Array.isArray(b.frontmatter['برچسب ها']) ? b.frontmatter['برچسب ها'] : [],
                sizeBytes: b.size
            }));

            return {
                result: {
                    totalBooksInLibrary: snapshot.books.length,
                    matchedCount: matched.length,
                    returnedCount: items.length,
                    folders: snapshot.folders.slice(0, 40),
                    books: items
                },
                trace: {
                    name,
                    label: 'فهرست کتاب‌ها',
                    summary: `${items.length} از ${matched.length} کتاب بررسی شد`,
                    ok: true
                }
            };
        }

        if (name === 'search_inside_book') {
            const filename = String(args.filename || '');
            const query = String(args.query || '').trim();
            const maxHits = Math.max(1, Math.min(40, Number(args.maxHits) || 15));
            const filePath = resolveBookPath(filename);
            if (!filePath) throw new Error('مسیر کتاب معتبر نیست.');
            if (!query) throw new Error('عبارت جست‌وجو خالی است.');

            const raw = await fs.promises.readFile(filePath, 'utf8');
            const parsed = splitMarkdownBook(raw);
            const needle = query.toLowerCase();
            const hits: Array<{ pageNumber: number; heading: string; snippet: string }> = [];

            for (let i = 0; i < parsed.pages.length && hits.length < maxHits; i++) {
                const page = parsed.pages[i];
                const idx = page.toLowerCase().indexOf(needle);
                if (idx < 0) continue;
                const headingMatch = page.match(/^\s*#{1,6}\s+(.+)$/m);
                const start = Math.max(0, idx - 120);
                const end = Math.min(page.length, idx + needle.length + 180);
                hits.push({
                    pageNumber: i + 1,
                    heading: headingMatch ? headingMatch[1].trim() : '',
                    snippet:
                        (start > 0 ? '…' : '') + page.slice(start, end) + (end < page.length ? '…' : '')
                });
            }

            return {
                result: {
                    filename,
                    totalPages: parsed.pages.length,
                    query,
                    hitsCount: hits.length,
                    hits
                },
                trace: {
                    name,
                    label: `جست‌وجو در ${path.posix.basename(filename)}`,
                    summary: `${hits.length} مورد برای «${query.slice(0, 24)}» پیدا شد`,
                    ok: true
                }
            };
        }

        if (name === 'read_book_pages') {
            const filename = String(args.filename || '');
            const filePath = resolveBookPath(filename);
            if (!filePath) throw new Error('مسیر کتاب معتبر نیست.');

            const raw = await fs.promises.readFile(filePath, 'utf8');
            const parsed = splitMarkdownBook(raw);
            const meta = normalizeBookMetadata(parsed.frontmatter, filename);
            const totalPages = Math.max(1, parsed.pages.length);
            const startPage = Math.max(1, Math.min(totalPages, Math.floor(Number(args.startPage) || 1)));
            const defaultEnd = Math.min(totalPages, startPage + 2);
            const endPage = Math.max(
                startPage,
                Math.min(totalPages, Math.floor(Number(args.endPage) || defaultEnd))
            );
            const maxChars = Math.max(2000, Math.min(45000, Math.floor(Number(args.maxChars) || 24000)));

            const selectedChunks: string[] = [];
            let charCount = 0;
            let truncated = false;
            let lastIncludedPage = startPage - 1;

            for (let p = startPage; p <= endPage; p++) {
                const pageBody = parsed.pages[p - 1] ?? '';
                const labeled = `<!-- صفحه ${p} از ${totalPages} -->\n${pageBody}`;
                if (charCount > 0 && charCount + labeled.length > maxChars) {
                    truncated = true;
                    break;
                }
                if (charCount === 0 && labeled.length > maxChars) {
                    selectedChunks.push(labeled.slice(0, maxChars) + '\n…[ادامه در صفحه/بخش بعدی]');
                    truncated = true;
                    lastIncludedPage = p;
                    break;
                }
                selectedChunks.push(labeled);
                charCount += labeled.length + 7;
                lastIncludedPage = p;
            }

            return {
                result: {
                    filename,
                    title: meta['نام کتاب'],
                    author: meta['نویسنده'],
                    translator: meta['مترجم'],
                    section: meta['بخش'],
                    tags: meta['برچسب ها'],
                    totalPages,
                    startPage,
                    endPage: lastIncludedPage,
                    truncated,
                    usesDashSeparator: parsed.usesDashSeparator,
                    frontmatter: meta,
                    content: selectedChunks.join('\n\n---\n\n')
                },
                trace: {
                    name,
                    label: `خواندن ${meta['نام کتاب'] || path.posix.basename(filename)}`,
                    summary: `صفحه ${startPage} تا ${lastIncludedPage} از ${totalPages}`,
                    ok: true
                }
            };
        }

        if (name === 'save_book_translation') {
            const sourceFilename = String(args.sourceFilename || '').trim();
            const translatedMarkdown = String(args.translatedMarkdown || '');
            const saveMode = args.saveMode === 'overwrite_source' ? 'overwrite_source' : 'new_file';
            const overwriteTarget = args.overwriteTarget === true;

            const sourcePath = resolveBookPath(sourceFilename);
            if (!sourcePath) throw new Error('مسیر فایل مبدأ معتبر نیست.');
            if (!translatedMarkdown.trim()) throw new Error('متن ترجمه‌شده خالی است.');

            const sourceRaw = await fs.promises.readFile(sourcePath, 'utf8');
            const sourceHasBom = sourceRaw.charCodeAt(0) === 0xfeff;
            const sourceNewline = sourceRaw.includes('\r\n') ? '\r\n' : '\n';
            const sourceMeta = normalizeBookMetadata(parseFrontmatter(sourceRaw), sourceFilename);

            const translatedClean = translatedMarkdown.replace(/^\uFEFF/, '');
            const translatedFmOffset = frontmatterEndOffset(translatedClean);
            const incomingFm = translatedFmOffset > 0 ? parseFrontmatter(translatedClean) : {};
            const body =
                translatedFmOffset > 0 ? translatedClean.slice(translatedFmOffset) : translatedClean;

            const mergedMeta = normalizeBookMetadata(
                {
                    ...sourceMeta,
                    ...incomingFm,
                    ...(typeof args.translatedTitle === 'string' && args.translatedTitle.trim()
                        ? { 'نام کتاب': args.translatedTitle.trim() }
                        : {}),
                    'مترجم':
                        typeof args.translatorName === 'string' && args.translatorName.trim()
                            ? args.translatorName.trim()
                            : sourceMeta['مترجم'] || 'دستیار هوش مصنوعی'
                },
                sourceFilename
            );

            let targetFilename = sourceFilename;
            let snapshotId: string | null = null;

            if (saveMode === 'overwrite_source') {
                const snapshot = await createBookSnapshot(sourceFilename, 'before-translation');
                snapshotId = snapshot.id;
            } else {
                const desired = buildTranslatedTargetFilename(
                    sourceFilename,
                    typeof args.targetFilename === 'string' ? args.targetFilename : undefined
                );
                if (desired === sourceFilename) {
                    targetFilename = await resolveUniqueNewFilename(
                        buildTranslatedTargetFilename(sourceFilename)
                    );
                } else if (overwriteTarget) {
                    targetFilename = desired;
                } else {
                    targetFilename = await resolveUniqueNewFilename(desired);
                }
            }

            const targetPath = resolveBookPath(targetFilename);
            if (!targetPath || !targetPath.startsWith(getLibraryDir() + path.sep)) {
                throw new Error('مسیر فایل مقصد معتبر نیست.');
            }

            const appSettings = await readAppSettings();
            const processedBody =
                appSettings.media?.embedExternalImages !== false
                    ? (await embedImagesInMarkdown(body, { skipFrontmatter: false })).content
                    : body;

            const finalContent =
                (sourceHasBom ? '\uFEFF' : '') +
                serializeBookFrontmatter(mergedMeta, sourceNewline, targetFilename) +
                processedBody.replace(/\r?\n/g, sourceNewline);

            await atomicWriteBook(targetPath, finalContent);
            invalidateCachedBook(targetFilename);
            execCtx.savedFiles.add(targetFilename);
            execCtx.libraryChanged = true;

            const savedPagesCount = splitMarkdownBook(finalContent).pages.length;

            return {
                result: {
                    saved: true,
                    saveMode,
                    sourceFilename,
                    savedFilename: targetFilename,
                    snapshotId,
                    title: mergedMeta['نام کتاب'],
                    translator: mergedMeta['مترجم'],
                    pagesCount: savedPagesCount,
                    bytes: Buffer.byteLength(finalContent, 'utf8')
                },
                trace: {
                    name,
                    label: 'ذخیرهٔ ترجمه',
                    summary: `ذخیره در ${targetFilename}${snapshotId ? ' (با نسخهٔ پشتیبان)' : ''}`,
                    ok: true
                }
            };
        }

        if (name === 'patch_book_pages_translation') {
            const filename = String(args.filename || '').trim();
            const filePath = resolveBookPath(filename);
            if (!filePath) throw new Error('مسیر فایل کتاب معتبر نیست.');
            const raw = await fs.promises.readFile(filePath, 'utf8');
            const parsed = splitMarkdownBook(raw);
            const totalPages = Math.max(1, parsed.pages.length);

            const pageStart = Math.max(1, Math.min(totalPages, Math.floor(Number(args.pageStart) || 1)));
            const pageEnd = Math.max(
                pageStart,
                Math.min(totalPages, Math.floor(Number(args.pageEnd) || pageStart))
            );
            const translatedPagesMarkdown = String(args.translatedPagesMarkdown || '').trim();
            if (!translatedPagesMarkdown) throw new Error('متن ترجمه‌شدهٔ صفحات خالی است.');

            const snapshot = await createBookSnapshot(filename, 'before-translation');

            const newChunks = translatedPagesMarkdown
                .split(/\n\s*---\s*\n/)
                .map((c) => c.trim())
                .filter(Boolean);

            const nextPages = [...parsed.pages];
            const replaceCount = pageEnd - pageStart + 1;
            if (newChunks.length === replaceCount) {
                for (let i = 0; i < replaceCount; i++) {
                    nextPages[pageStart - 1 + i] = newChunks[i];
                }
            } else {
                nextPages.splice(pageStart - 1, replaceCount, ...newChunks);
            }

            const meta = normalizeBookMetadata(
                {
                    ...parsed.frontmatter,
                    ...(typeof args.translatedTitle === 'string' && args.translatedTitle.trim()
                        ? { 'نام کتاب': args.translatedTitle.trim() }
                        : {}),
                    'مترجم':
                        typeof args.translatorName === 'string' && args.translatorName.trim()
                            ? args.translatorName.trim()
                            : String(parsed.frontmatter['مترجم'] || 'دستیار هوش مصنوعی')
                },
                filename
            );

            const hasBom = raw.charCodeAt(0) === 0xfeff;
            const appSettings = await readAppSettings();
            let joinedBody = nextPages.join('\n\n---\n\n');
            if (appSettings.media?.embedExternalImages !== false) {
                joinedBody = (await embedImagesInMarkdown(joinedBody, { skipFrontmatter: false })).content;
            }
            joinedBody = joinedBody.replace(/\r?\n/g, parsed.newline);
            const updatedContent =
                (hasBom ? '\uFEFF' : '') +
                serializeBookFrontmatter(meta, parsed.newline, filename) +
                joinedBody +
                parsed.newline;

            await atomicWriteBook(filePath, updatedContent);
            invalidateCachedBook(filename);
            execCtx.savedFiles.add(filename);
            execCtx.libraryChanged = true;

            return {
                result: {
                    saved: true,
                    filename,
                    snapshotId: snapshot.id,
                    replacedRange: `${pageStart}-${pageEnd}`,
                    totalPagesAfter: nextPages.length
                },
                trace: {
                    name,
                    label: 'به‌روزرسانی صفحات ترجمه‌شده',
                    summary: `${filename} (صفحه ${pageStart} تا ${pageEnd})`,
                    ok: true
                }
            };
        }

        if (name === 'start_full_book_translation') {
            const filename = String(args.filename || '').trim();
            const job = await startTranslation(filename, {
                target: typeof args.target === 'string' ? args.target : 'fa',
                bilingual: typeof args.bilingual === 'boolean' ? args.bilingual : undefined,
                pageRange: typeof args.pageRange === 'string' ? args.pageRange : undefined,
                mode: args.mode === 'review' ? 'review' : 'translate',
                force: args.force === true,
                markTranslator: true
            });
            execCtx.startedTranslationJob = true;
            execCtx.libraryChanged = true;

            return {
                result: {
                    started: true,
                    jobId: job.id,
                    filename: job.filename,
                    title: job.title,
                    status: job.status,
                    totalSegments: job.total,
                    cachedSegments: job.cached,
                    engine: job.engineLabel,
                    snapshotId: job.snapshotId,
                    message: job.message
                },
                trace: {
                    name,
                    label: 'شروع ترجمهٔ خودکار کتاب',
                    summary: `${job.title} (${job.total} بند)`,
                    ok: true
                }
            };
        }

        if (name === 'get_full_book_translation_status') {
            const job = getTranslationJob();
            const queue = getTranslationQueue();
            return {
                result: {
                    activeJob: job,
                    queueLength: queue.length,
                    queue
                },
                trace: {
                    name,
                    label: 'بررسی وضعیت ترجمه',
                    summary: job
                        ? `${job.title}: ${job.done}/${job.total} (${job.status})`
                        : 'ترجمهٔ فعالی در جریان نیست',
                    ok: true
                }
            };
        }

        throw new Error(`ابزار ناشناخته: ${name}`);
    } catch (error) {
        const message = error instanceof Error ? error.message : 'اجرای ابزار ناموفق بود.';
        return {
            result: { error: message },
            trace: {
                name,
                label: name,
                summary: message,
                ok: false
            }
        };
    }
}

/* ----------------------------- Prompt & Grounding Helpers ----------------------------- */

function buildEffectiveSystemInstruction(session: StoredChatSession, isRagMode: boolean): string {
    const parts = [session.systemInstruction.trim()];
    if (session.activeBook) {
        parts.push(
            `کتاب فعالِ انتخاب‌شده: «${session.activeBook}».`
        );
    }
    if (isRagMode) {
        parts.push(`قواعد پاسخ‌گویی حرفه‌ای و مستند از کتابخانه (RAG):
- پاسخ را کاملاً حرفه‌ای، علمی، منظم (با تیترهای کوتاه، فهرست شماره‌دار یا بولت و در صورت نیاز نقل‌قول دقیق) به زبان فارسی معیار بنویس.
- هر مطلب یا استدلال را دقیقاً به منابع بازیابی‌شده مستند کن و هنگام ارجاع در متن، نام کتاب و شمارهٔ صفحه را به‌صورت پیوند مارک‌داون بنویس: [نام کتاب، ص X](book://مسیر_فایل#page=X)
- هرگز اطلاعاتی خارج از متن منابع بازیابی‌شده نساز؛ اگر منابع برای بخشی از پرسش کافی نیست، آن را صریح و محترمانه اعلام کن.
- در پایان پاسخ یک جمع‌بندی کوتاه و فهرست «منابع استنادشده» با همان پیوند [عنوان کتاب — صفحه X](book://مسیر_فایل#page=X) بیاور.`);
    }
    return parts.filter(Boolean).join('\n\n');
}

function buildRagUserPrompt(
    userQuestion: string,
    hits: ChatCitation[]
): string {
    const sourcesBlock = hits
        .map((hit, idx) => {
            const linkUrl = `book://${encodeURIComponent(hit.filename)}#page=${hit.pageNumber}`;
            return [
                `### منبع ${idx + 1}`,
                `- عنوان کتاب: ${hit.title}`,
                hit.author ? `- نویسنده: ${hit.author}` : '',
                `- مسیر فایل: ${hit.filename}`,
                `- شماره صفحه: ${hit.pageNumber}`,
                hit.heading ? `- بخش/عنوان صفحه: ${hit.heading}` : '',
                `- پیوند ارجاع: [${hit.title}، ص ${hit.pageNumber}](${linkUrl})`,
                `- متن برگرفته از کتاب:\n${hit.excerpt}`
            ]
                .filter(Boolean)
                .join('\n');
        })
        .join('\n\n---\n\n');

    return `پرسش کاربر:
${userQuestion}

منابع بازیابی‌شده از کتابخانه (استخراج مستقیم از بردارهای امبدشده بدون بازپردازش کل کتاب‌ها):
${sourcesBlock}

لطفاً بر اساس منابع بالا، پاسخی دقیق، حرفه‌ای، مستند و همراه با پیوند به کتاب‌های مبدأ بنویس.`;
}

function extractTextFromCandidate(content: Content | undefined): string {
    if (!content?.parts?.length) return '';
    return content.parts
        .map((p) => (typeof p.text === 'string' ? p.text : ''))
        .filter(Boolean)
        .join('')
        .trim();
}

function formatGeminiError(error: unknown, model: string): HttpError {
    const raw = error instanceof Error ? error.message : String(error || '');
    const lower = raw.toLowerCase();

    if (
        lower.includes('api_key_invalid') ||
        lower.includes('api key not valid') ||
        lower.includes('access_token_type_unsupported') ||
        lower.includes('permission_denied') ||
        lower.includes('unauthenticated')
    ) {
        return new HttpError(
            'کلید API جمنای معتبر نیست یا دسترسی ندارد. می‌توانید کلید GEMINI_API_KEY را در Settings > Secrets بررسی کنید یا یکی از مدل‌های آفلاین (Ollama / LM Studio) را انتخاب نمایید.',
            401
        );
    }
    if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
        return new HttpError(
            'محدودیت نرخ یا سهمیهٔ API جمنای موقتاً پر شده است. چند ثانیه بعد دوباره تلاش کنید یا مدل سریع‌تر/آفلاین را انتخاب کنید.',
            429
        );
    }
    if (lower.includes('not_found') || lower.includes('404')) {
        return new HttpError(
            `مدل ${model} در حال حاضر در این کلید/منطقه در دسترس نیست؛ مدل دیگری را انتخاب کنید.`,
            404
        );
    }
    return new HttpError(
        raw ? `خطا در ارتباط با Gemini: ${raw}` : 'خطا در پاسخ‌گویی دستیار هوش مصنوعی.',
        502
    );
}

async function resolveGeminiApiKey(): Promise<string> {
    const envKey = String(process.env.GEMINI_API_KEY || '').trim();
    if (envKey) return envKey;
    const translateCfg = await readTranslateConfig().catch(() => null);
    if (translateCfg && translateCfg.engine === 'gemini' && translateCfg.apiKey.trim()) {
        return translateCfg.apiKey.trim();
    }
    throw new HttpError(
        'کلید GEMINI_API_KEY تنظیم نشده است. می‌توانید در Settings > Secrets کلید جمنای را قرار دهید یا در بالای چت ارائه‌دهنده را روی «مدل آفلاین (Ollama / محلی)» بگذارید.',
        400
    );
}

/* ----------------------------- Offline / Local LLM Calls ----------------------------- */

async function callOllamaChat(opts: {
    endpoint: string;
    model: string;
    systemInstruction: string;
    history: ChatMessageRecord[];
    currentUserPrompt: string;
}): Promise<{ text: string; usage: ChatUsage }> {
    const base = validateHttpEndpoint(opts.endpoint, 'http://127.0.0.1:11434');
    const messages = [
        { role: 'system', content: opts.systemInstruction },
        ...opts.history.slice(-12).map((m) => ({
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content: m.text
        })),
        { role: 'user', content: opts.currentUserPrompt }
    ];

    let res: Response;
    try {
        res = await fetch(`${base}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: opts.model,
                messages,
                stream: false
            })
        });
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'اتصال برقرار نشد';
        throw new HttpError(
            `اتصال به Ollama در نشانی ${base} برقرار نشد (${msg}). مطمئن شوید Ollama روشن است.`,
            502
        );
    }

    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new HttpError(
            `خطای Ollama (${res.status}): ${body || `مدل «${opts.model}» در دسترس نیست.`}`,
            502
        );
    }

    const data = (await res.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
    };
    const text = String(data.message?.content || '').trim();
    if (!text) throw new HttpError('مدل آفلاین Ollama پاسخی برنگرداند.', 502);

    return {
        text,
        usage: {
            inputTokens: Number(data.prompt_eval_count) || 0,
            outputTokens: Number(data.eval_count) || 0,
            cachedTokens: 0
        }
    };
}

async function callOpenAiCompatibleChat(opts: {
    endpoint: string;
    model: string;
    apiKey?: string;
    systemInstruction: string;
    history: ChatMessageRecord[];
    currentUserPrompt: string;
}): Promise<{ text: string; usage: ChatUsage }> {
    const base = validateHttpEndpoint(opts.endpoint, 'http://127.0.0.1:1234/v1');
    const url = base.endsWith('/chat/completions')
        ? base
        : base.endsWith('/v1')
          ? `${base}/chat/completions`
          : `${base}/v1/chat/completions`;

    const messages = [
        { role: 'system', content: opts.systemInstruction },
        ...opts.history.slice(-12).map((m) => ({
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content: m.text
        })),
        { role: 'user', content: opts.currentUserPrompt }
    ];

    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {})
            },
            body: JSON.stringify({
                model: opts.model,
                messages
            })
        });
    } catch (err) {
        const msg = err instanceof Error ? err.message : 'اتصال برقرار نشد';
        throw new HttpError(
            `اتصال به سرور محلی (${url}) برقرار نشد (${msg}).`,
            502
        );
    }

    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new HttpError(`خطای سرور محلی (${res.status}): ${body}`, 502);
    }

    const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = String(data.choices?.[0]?.message?.content || '').trim();
    if (!text) throw new HttpError('مدل محلی پاسخی برنگرداند.', 502);

    return {
        text,
        usage: {
            inputTokens: Number(data.usage?.prompt_tokens) || 0,
            outputTokens: Number(data.usage?.completion_tokens) || 0,
            cachedTokens: 0
        }
    };
}

/* ----------------------------- Main Send Handler ----------------------------- */

export async function sendChatMessage(input: {
    sessionId?: unknown;
    message: unknown;
    provider?: unknown;
    endpoint?: unknown;
    model?: unknown;
    role?: unknown;
    answerMode?: unknown;
    systemInstruction?: unknown;
    activeBook?: unknown;
    apiKey?: unknown;
}): Promise<{
    session: ChatSessionPublic;
    assistantMessage: ChatMessageRecord;
    libraryChanged: boolean;
    savedFiles: string[];
    startedTranslationJob: boolean;
}> {
    const text = typeof input.message === 'string' ? input.message.trim() : '';
    if (!text) throw new HttpError('پیام نمی‌تواند خالی باشد.');

    const store = await loadStore();
    let session = store.sessions.find((s) => s.id === input.sessionId);
    if (!session) {
        session = createDefaultSession({
            provider: input.provider,
            endpoint: input.endpoint,
            model: input.model,
            role: input.role,
            answerMode: input.answerMode,
            systemInstruction:
                typeof input.systemInstruction === 'string' ? input.systemInstruction : undefined,
            activeBook: typeof input.activeBook === 'string' ? input.activeBook : null
        });
        store.sessions.unshift(session);
    } else {
        if (input.provider !== undefined) {
            session.provider = normalizeChatProvider(input.provider);
        }
        if (input.endpoint !== undefined) {
            session.endpoint =
                session.provider === 'gemini'
                    ? ''
                    : validateHttpEndpoint(input.endpoint, defaultEndpointFor(session.provider));
        }
        if (input.role !== undefined) session.role = normalizeChatRole(input.role);
        if (input.answerMode !== undefined) session.answerMode = normalizeAnswerMode(input.answerMode);
        if (input.model !== undefined) {
            session.model = normalizeChatModel(input.model, session.provider);
        }
        if (typeof input.systemInstruction === 'string' && input.systemInstruction.trim()) {
            session.systemInstruction = input.systemInstruction.trim();
        }
        if (input.activeBook === null || input.activeBook === '') {
            session.activeBook = null;
        } else if (typeof input.activeBook === 'string' && resolveBookPath(input.activeBook)) {
            session.activeBook = input.activeBook;
        }
    }
    store.activeSessionId = session.id;

    const userMsg: ChatMessageRecord = {
        id: crypto.randomUUID(),
        role: 'user',
        text,
        createdAt: new Date().toISOString()
    };

    if (session.messages.length === 0 && session.title === 'گفت‌وگوی جدید') {
        session.title = text.replace(/\s+/g, ' ').slice(0, 48) + (text.length > 48 ? '…' : '');
    }

    const execCtx: ToolExecutionContext = {
        savedFiles: new Set<string>(),
        libraryChanged: false,
        startedTranslationJob: false
    };
    const toolTraces: ChatToolTrace[] = [];
    const totalUsage: ChatUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    let citations: ChatCitation[] = [];

    // Offline providers default cleanly to RAG direct retrieval; Gemini supports both RAG & interactive tools
    const useRagDirect = session.answerMode === 'rag' || session.provider !== 'gemini';
    const systemInstruction = buildEffectiveSystemInstruction(session, useRagDirect);

    let promptForModel = text;

    if (useRagDirect) {
        const rag = await searchRagIndex(text, {
            topK: 7,
            activeBook: session.activeBook
        });

        if (rag.totalChunks === 0) {
            throw new HttpError(
                'هنوز هیچ کتابی امبد نشده است. روی دکمهٔ «امبد کردن همه کتاب‌ها» در بالای پنل کلیک کنید تا تمام کتابخانه یک‌بار امبد شود و پاسخ‌گویی مستقیم فعال گردد.',
                400
            );
        }

        if (rag.hits.length > 0) {
            citations = rag.hits;
            promptForModel = buildRagUserPrompt(text, citations);
            toolTraces.push({
                name: 'rag_vector_search',
                label: 'بازیابی مستقیم از امبدینگ کتابخانه',
                summary: `${citations.length} برش مرتبط از ${rag.indexedBooks} کتاب (${rag.totalChunks} بخش)`,
                ok: true
            });
        } else {
            toolTraces.push({
                name: 'rag_vector_search',
                label: 'جست‌وجو در امبدینگ کتابخانه',
                summary: `مورد دقیقی از ${rag.indexedBooks} کتاب پیدا نشد`,
                ok: true
            });
            promptForModel = `پرسش کاربر:\n${text}\n\n(در ایندکس امبدشدهٔ کتابخانه مورد کاملاً مرتبطی پیدا نشد؛ اگر از متن کتاب‌ها شاهدی در دست نیست، صادقانه به کاربر بگو و پیشنهاد بده کلیدواژهٔ دیگری بپرسد یا کتاب مشخصی را انتخاب کند.)`;
        }
    }

    let finalText = '';
    const customApiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';

    if (session.provider === 'ollama') {
        const out = await callOllamaChat({
            endpoint: session.endpoint,
            model: session.model,
            systemInstruction,
            history: session.messages,
            currentUserPrompt: promptForModel
        });
        finalText = out.text;
        totalUsage.inputTokens = out.usage.inputTokens;
        totalUsage.outputTokens = out.usage.outputTokens;
    } else if (session.provider === 'openai') {
        const out = await callOpenAiCompatibleChat({
            endpoint: session.endpoint,
            model: session.model,
            apiKey: customApiKey,
            systemInstruction,
            history: session.messages,
            currentUserPrompt: promptForModel
        });
        finalText = out.text;
        totalUsage.inputTokens = out.usage.inputTokens;
        totalUsage.outputTokens = out.usage.outputTokens;
    } else {
        const apiKey = await resolveGeminiApiKey();
        const ai = new GoogleGenAI({
            apiKey,
            httpOptions: {
                headers: { 'User-Agent': 'aistudio-build' }
            }
        });

        const workingContents: Content[] = [
            ...session.contents.slice(-MAX_CONTENTS_ENTRIES),
            { role: 'user', parts: [{ text: promptForModel }] }
        ];

        try {
            const loops = useRagDirect ? 1 : MAX_TOOL_TURNS;
            for (let step = 0; step < loops; step++) {
                const response = await ai.models.generateContent({
                    model: session.model,
                    contents: workingContents,
                    config: {
                        systemInstruction,
                        ...(useRagDirect ? {} : { tools: [{ functionDeclarations: TOOL_DECLARATIONS }] }),
                        ...(session.model.startsWith('gemma-4')
                            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
                            : {})
                    }
                });

                if (response.usageMetadata) {
                    totalUsage.inputTokens += response.usageMetadata.promptTokenCount || 0;
                    totalUsage.outputTokens += response.usageMetadata.candidatesTokenCount || 0;
                    totalUsage.cachedTokens += response.usageMetadata.cachedContentTokenCount || 0;
                }

                const candidateContent = response.candidates?.[0]?.content;
                if (candidateContent) {
                    workingContents.push(candidateContent);
                }

                const calls = !useRagDirect ? response.functionCalls : undefined;
                if (calls && calls.length > 0) {
                    const responseParts: Part[] = [];
                    for (const call of calls) {
                        const callName = call.name || '';
                        const callArgs =
                            call.args && typeof call.args === 'object'
                                ? (call.args as Record<string, unknown>)
                                : {};
                        const executed = await executeChatTool(callName, callArgs, execCtx);
                        toolTraces.push(executed.trace);
                        responseParts.push({
                            functionResponse: {
                                id: call.id,
                                name: callName,
                                response: executed.result
                            }
                        });
                    }
                    workingContents.push({ role: 'user', parts: responseParts });
                    continue;
                }

                finalText = response.text || extractTextFromCandidate(candidateContent);
                break;
            }
        } catch (error) {
            if (error instanceof HttpError) throw error;
            throw formatGeminiError(error, session.model);
        }

        session.contents = workingContents.slice(-MAX_CONTENTS_ENTRIES);
    }

    if (!finalText) {
        finalText = toolTraces.length
            ? 'عملیات ابزارها انجام شد اما متن پایانی دریافت نشد.'
            : 'پاسخی از مدل دریافت نشد.';
    }

    const assistantMsg: ChatMessageRecord = {
        id: crypto.randomUUID(),
        role: 'assistant',
        text: finalText,
        createdAt: new Date().toISOString(),
        provider: session.provider,
        model: session.model,
        answerMode: useRagDirect ? 'rag' : 'tools',
        ...(toolTraces.length ? { toolTraces } : {}),
        ...(citations.length ? { citations } : {}),
        ...(execCtx.savedFiles.size ? { savedFiles: [...execCtx.savedFiles] } : {}),
        usage: totalUsage
    };

    session.messages.push(userMsg, assistantMsg);
    session.updatedAt = assistantMsg.createdAt;
    await saveStore(store);

    return {
        session: toPublicSession(session),
        assistantMessage: assistantMsg,
        libraryChanged: execCtx.libraryChanged,
        savedFiles: [...execCtx.savedFiles],
        startedTranslationJob: execCtx.startedTranslationJob
    };
}
