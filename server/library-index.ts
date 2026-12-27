import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getLibraryDir, STORAGE_DIR } from './config.js';
import {
    scanLibraryTree,
    normalizeBookMetadata,
    readFrontmatterOnly
} from './library.js';
import { clearJsonResponseCache } from './http.js';
import { mapLimit } from './concurrency.js';

/**
 * Persistent metadata index.
 *
 * Listing the library used to open every book and read up to 64 KB of it on
 * every refresh. With thousands of large books that is hundreds of megabytes of
 * disk work per page load. Here a book's frontmatter is read once and then
 * reused as long as its size and modification time stay the same, and the whole
 * index is kept on disk so a restart does not rescan anything.
 */

const INDEX_FILE = path.join(STORAGE_DIR, 'library-index.json');
const INDEX_VERSION = 2;
const SCAN_CONCURRENCY = 48;
const SAVE_DELAY_MS = 1200;

export interface BookSummary {
    filename: string;
    frontmatter: Record<string, unknown>;
    size: number;
    modifiedAt: string;
    url: string;
}

export interface LibrarySnapshot {
    books: BookSummary[];
    folders: string[];
    libraryDir: string;
    etag: string;
    scannedAt: string;
}

interface CachedBook {
    size: number;
    mtimeMs: number;
    modifiedAt: string;
    frontmatter: Record<string, unknown>;
}

interface IndexFileShape {
    version: number;
    libraryDir: string;
    savedAt: string;
    books: Record<string, CachedBook>;
}

let cache: Map<string, CachedBook> | null = null;
let loadingCache: Promise<void> | null = null;
let dirty = false;
let saveTimer: NodeJS.Timeout | null = null;
let inFlight: Promise<LibrarySnapshot> | null = null;
let latest: LibrarySnapshot | null = null;
let latestAt = 0;
let generation = 0;
let inFlightGeneration = 0;
const SNAPSHOT_TTL_MS = 3000;

export function publicBookPath(filename: string): string {
    return '/' + filename.split('/').map(encodeURIComponent).join('/');
}

async function loadCache(): Promise<void> {
    if (cache) return;
    if (loadingCache) return loadingCache;
    loadingCache = (async () => {
        const map = new Map<string, CachedBook>();
        try {
            const raw = await fs.promises.readFile(INDEX_FILE, 'utf8');
            const parsed = JSON.parse(raw) as Partial<IndexFileShape>;
            const libraryDir = path.resolve(getLibraryDir());
            if (
                parsed &&
                parsed.version === INDEX_VERSION &&
                typeof parsed.libraryDir === 'string' &&
                path.resolve(parsed.libraryDir) === libraryDir &&
                parsed.books &&
                typeof parsed.books === 'object'
            ) {
                for (const [filename, entry] of Object.entries(parsed.books)) {
                    if (
                        entry &&
                        Number.isFinite(entry.size) &&
                        Number.isFinite(entry.mtimeMs) &&
                        entry.frontmatter &&
                        typeof entry.frontmatter === 'object'
                    ) {
                        map.set(filename, entry);
                    }
                }
            }
        } catch {
            // A missing or unreadable index simply means a fresh scan.
        }
        cache = map;
    })().finally(() => {
        loadingCache = null;
    });
    return loadingCache;
}

function scheduleSave(): void {
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        void saveCache();
    }, SAVE_DELAY_MS);
    // A pending index write must never keep the process alive on its own.
    saveTimer.unref?.();
}

async function saveCache(): Promise<void> {
    if (!dirty || !cache) return;
    dirty = false;
    const payload: IndexFileShape = {
        version: INDEX_VERSION,
        libraryDir: getLibraryDir(),
        savedAt: new Date().toISOString(),
        books: Object.fromEntries(cache)
    };
    const tempPath = `${INDEX_FILE}.${process.pid}.tmp`;
    try {
        await fs.promises.mkdir(STORAGE_DIR, { recursive: true });
        await fs.promises.writeFile(tempPath, JSON.stringify(payload), 'utf8');
        await fs.promises.rename(tempPath, INDEX_FILE);
    } catch {
        dirty = true;
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
    }
}

async function scan(scanGeneration: number): Promise<LibrarySnapshot> {
    await loadCache();
    const entries = cache as Map<string, CachedBook>;
    const { files, folders } = await scanLibraryTree();
    const known = new Set(files);
    for (const filename of entries.keys()) {
        if (!known.has(filename)) {
            entries.delete(filename);
            dirty = true;
        }
    }

    const libraryDir = getLibraryDir();
    let freshReads = 0;
    const books = await mapLimit(files, SCAN_CONCURRENCY, async (filename): Promise<BookSummary | null> => {
        const filePath = path.resolve(libraryDir, ...filename.split('/'));
        try {
            const stat = await fs.promises.stat(filePath);
            if (!stat.isFile()) return null;
            const mtimeMs = Math.floor(stat.mtimeMs);
            let entry = entries.get(filename);
            if (!entry || entry.size !== stat.size || entry.mtimeMs !== mtimeMs) {
                // Only the frontmatter block is read, and only a few kilobytes
                // of it in the common case (see readFrontmatterOnly).
                const frontmatter = normalizeBookMetadata(await readFrontmatterOnly(filePath), filename);
                entry = {
                    size: stat.size,
                    mtimeMs,
                    modifiedAt: stat.mtime.toISOString(),
                    frontmatter
                };
                entries.set(filename, entry);
                freshReads += 1;
                dirty = true;
            }
            return {
                filename,
                frontmatter: entry.frontmatter,
                size: entry.size,
                modifiedAt: entry.modifiedAt,
                url: publicBookPath(filename)
            };
        } catch {
            return null;
        }
    });

    const present = books.filter((book): book is BookSummary => book !== null);

    // Hash the library root, folder list and every book's path, size and mtime
    // so moving or renaming a file or subfolder always produces a new ETag even
    // when count, total bytes and max modification time stay identical.
    const digest = crypto.createHash('sha1');
    digest.update(`v${INDEX_VERSION}\0${path.resolve(libraryDir)}\0`);
    const sortedFolders = [...folders].sort();
    for (const folder of sortedFolders) {
        digest.update(`d:${folder}\0`);
    }
    const sortedBooks = [...present].sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
    for (const book of sortedBooks) {
        const entry = entries.get(book.filename);
        digest.update(`f:${book.filename}\t${book.size}\t${entry?.mtimeMs ?? 0}\0`);
    }
    const etag = `W/"lib-${INDEX_VERSION}-${present.length}-${digest.digest('base64url').slice(0, 16)}"`;

    const snapshot: LibrarySnapshot = {
        books: present,
        folders,
        libraryDir,
        etag,
        scannedAt: new Date().toISOString()
    };
    if (scanGeneration === generation) {
        latest = snapshot;
        latestAt = Date.now();
    }

    if (freshReads > 0) scheduleSave();
    else if (dirty) scheduleSave();
    return snapshot;
}

export function getLibrarySnapshot(force = false): Promise<LibrarySnapshot> {
    if (inFlight) {
        if (inFlightGeneration !== generation) return inFlight.then(() => getLibrarySnapshot(force));
        return inFlight;
    }
    if (!force && latest && Date.now() - latestAt < SNAPSHOT_TTL_MS) return Promise.resolve(latest);
    inFlightGeneration = generation;
    inFlight = scan(generation)
        .catch((error) => {
            if (latest) return latest;
            throw error;
        })
        .finally(() => {
            inFlight = null;
        });
    return inFlight;
}

/** Cached snapshot without touching the disk; used by the search index. */
export function peekLibrarySnapshot(): LibrarySnapshot | null {
    return latest;
}

function normalizePathKey(value: string): string {
    return value.replace(/\\/g, '/').normalize('NFC').toLowerCase();
}

/**
 * Resolves a stale book path when a user reorganized files across subfolders
 * inside `data/`. Prefers an exact Unicode-normalized/case-insensitive relative
 * path match, then falls back to a basename match only when it is unambiguous.
 */
export async function findMovedBookPath(requestedFilename: string): Promise<string | null> {
    const normalized = String(requestedFilename || '').replace(/\\/g, '/').trim();
    if (!normalized || path.posix.isAbsolute(normalized) || path.win32.isAbsolute(normalized)) return null;
    const segments = normalized.split('/');
    if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
    if (path.extname(normalized).toLowerCase() !== '.md') return null;

    const snapshot = await getLibrarySnapshot();
    const targetRel = normalizePathKey(normalized);

    const exactMatches = snapshot.books.filter((book) => normalizePathKey(book.filename) === targetRel);
    if (exactMatches.length === 1) return exactMatches[0].filename;

    const targetBase = normalizePathKey(path.posix.basename(normalized));
    if (!targetBase) return null;
    const baseMatches = snapshot.books.filter(
        (book) => normalizePathKey(path.posix.basename(book.filename)) === targetBase
    );
    if (baseMatches.length === 1) return baseMatches[0].filename;

    return null;
}

export function invalidateCachedBook(filename: string): void {
    generation += 1;
    latest = null;
    clearJsonResponseCache();
    if (!cache) return;
    if (cache.delete(filename)) dirty = true;
}

export function invalidateAllCachedBooks(): void {
    generation += 1;
    latest = null;
    clearJsonResponseCache();
    if (!cache) return;
    cache.clear();
    dirty = true;
}

export async function flushLibraryIndex(): Promise<void> {
    if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    await saveCache();
}
