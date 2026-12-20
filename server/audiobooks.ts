import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { parseFile, selectCover } from 'music-metadata';
import {
    AUDIO_COVERS_DIR,
    AUDIO_INDEX_FILE,
    STORAGE_DIR,
    getAudioDir,
    getLibraryDir
} from './config.js';
import { mapLimit } from './concurrency.js';
import { HttpError } from './http.js';
import { isSafeLibraryName } from './library.js';

export const AUDIO_EXTENSIONS = new Set([
    '.mp3',
    '.m4a',
    '.m4b',
    '.aac',
    '.ogg',
    '.oga',
    '.opus',
    '.wav',
    '.flac',
    '.webm',
    '.wma'
]);

export type AudioSourceRoot = 'audio' | 'library';

export interface AudioTrack {
    id: string;
    source: AudioSourceRoot;
    relativePath: string;
    filename: string;
    title: string;
    trackNumber: number;
    duration: number;
    size: number;
    bitrate: number;
    codec: string;
    format: string;
    modifiedAt: string;
    streamUrl: string;
}

export interface AudioBookmark {
    id: string;
    trackIndex: number;
    time: number;
    label: string;
    createdAt: string;
}

export interface AudioProgress {
    trackIndex: number;
    currentTime: number;
    playbackRate: number;
    updatedAt: string;
}

export interface AudiobookSummary {
    id: string;
    source: AudioSourceRoot;
    folder: string;
    isMultiTrack: boolean;
    title: string;
    author: string;
    narrator: string;
    section: string;
    tags: string[];
    rating: number;
    finished: boolean;
    notes: string;
    linkedBook: string;
    coverUrl: string | null;
    totalDuration: number;
    totalSize: number;
    trackCount: number;
    formats: string[];
    modifiedAt: string;
    tracks: AudioTrack[];
    progress: AudioProgress;
    bookmarks: AudioBookmark[];
}

export interface AudiobooksPayload {
    audioDir: string;
    libraryDir: string;
    folders: string[];
    audiobooks: AudiobookSummary[];
    stats: {
        totalBooks: number;
        totalTracks: number;
        totalDuration: number;
        totalSize: number;
        finishedCount: number;
    };
}

interface CachedTrackProbe {
    size: number;
    mtimeMs: number;
    modifiedAt: string;
    duration: number;
    bitrate: number;
    codec: string;
    title: string;
    artist: string;
    album: string;
    narrator: string;
    genre: string;
    trackNumber: number;
    coverFile: string | null;
}

interface AudiobookUserMeta {
    title?: string;
    author?: string;
    narrator?: string;
    section?: string;
    tags?: string[];
    rating?: number;
    finished?: boolean;
    notes?: string;
    linkedBook?: string;
    coverFile?: string | null;
    progress?: AudioProgress;
    bookmarks?: AudioBookmark[];
}

interface AudioStoreShape {
    version: number;
    probes: Record<string, CachedTrackProbe>;
    books: Record<string, AudiobookUserMeta>;
}

const STORE_VERSION = 1;
const PROBE_CONCURRENCY = 8;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB

let storeCache: AudioStoreShape | null = null;
let loadPromise: Promise<AudioStoreShape> | null = null;
let writeQueue: Promise<void> = Promise.resolve();

function hashId(value: string): string {
    return crypto.createHash('sha1').update(value).digest('base64url').slice(0, 16);
}

export function isAudioFilename(filename: string): boolean {
    return AUDIO_EXTENSIONS.has(path.extname(filename).toLowerCase());
}

function cleanTitleFromFilename(filename: string): string {
    const base = path.basename(filename, path.extname(filename));
    return base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || filename;
}

function defaultProgress(): AudioProgress {
    return {
        trackIndex: 0,
        currentTime: 0,
        playbackRate: 1,
        updatedAt: new Date(0).toISOString()
    };
}

async function loadStore(): Promise<AudioStoreShape> {
    if (storeCache) return storeCache;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        const empty: AudioStoreShape = { version: STORE_VERSION, probes: {}, books: {} };
        try {
            const raw = await fs.promises.readFile(AUDIO_INDEX_FILE, 'utf8');
            const parsed = JSON.parse(raw) as Partial<AudioStoreShape>;
            if (parsed && parsed.version === STORE_VERSION) {
                storeCache = {
                    version: STORE_VERSION,
                    probes: parsed.probes && typeof parsed.probes === 'object' ? parsed.probes : {},
                    books: parsed.books && typeof parsed.books === 'object' ? parsed.books : {}
                };
                return storeCache;
            }
        } catch {
            // missing store -> initialize empty
        }
        storeCache = empty;
        return empty;
    })().finally(() => {
        loadPromise = null;
    });
    return loadPromise;
}

function persistStore(store: AudioStoreShape): Promise<void> {
    writeQueue = writeQueue
        .catch(() => {})
        .then(async () => {
            await fs.promises.mkdir(STORAGE_DIR, { recursive: true });
            const temp = `${AUDIO_INDEX_FILE}.${process.pid}.tmp`;
            await fs.promises.writeFile(temp, JSON.stringify(store, null, 2), 'utf8');
            await fs.promises.rename(temp, AUDIO_INDEX_FILE);
        });
    return writeQueue;
}

function coverExtensionFromMime(mime?: string): string {
    const lower = String(mime || '').toLowerCase();
    if (lower.includes('png')) return '.png';
    if (lower.includes('webp')) return '.webp';
    if (lower.includes('gif')) return '.gif';
    return '.jpg';
}

async function saveCoverBuffer(data: Uint8Array, mime?: string): Promise<string | null> {
    if (!data || data.length === 0) return null;
    const ext = coverExtensionFromMime(mime);
    const digest = crypto.createHash('sha1').update(data).digest('hex').slice(0, 20);
    const fileName = `${digest}${ext}`;
    const fullPath = path.join(AUDIO_COVERS_DIR, fileName);
    try {
        await fs.promises.mkdir(AUDIO_COVERS_DIR, { recursive: true });
        await fs.promises.access(fullPath);
        return fileName;
    } catch {
        try {
            await fs.promises.writeFile(fullPath, data);
            return fileName;
        } catch {
            return null;
        }
    }
}

async function probeAudioFile(absPath: string, stat: fs.Stats): Promise<CachedTrackProbe> {
    const mtimeMs = Math.floor(stat.mtimeMs);
    const modifiedAt = stat.mtime.toISOString();
    const fallback: CachedTrackProbe = {
        size: stat.size,
        mtimeMs,
        modifiedAt,
        duration: 0,
        bitrate: 0,
        codec: path.extname(absPath).slice(1).toUpperCase(),
        title: '',
        artist: '',
        album: '',
        narrator: '',
        genre: '',
        trackNumber: 0,
        coverFile: null
    };

    try {
        const meta = await parseFile(absPath, { duration: true, skipCovers: false });
        const common = meta.common;
        const format = meta.format;
        const picture = selectCover(common.picture);
        const coverFile = picture ? await saveCoverBuffer(picture.data, picture.format) : null;

        const genre = Array.isArray(common.genres) && common.genres.length ? String(common.genres[0] || '').trim() : '';
        const composer =
            Array.isArray(common.composers) && common.composers.length
                ? String(common.composers[0] || '').trim()
                : '';
        const narrator =
            String(common.albumArtist || (Array.isArray(common.albumArtists) ? common.albumArtists[0] : '') || composer || '').trim();

        return {
            size: stat.size,
            mtimeMs,
            modifiedAt,
            duration: Number.isFinite(format.duration) ? Math.max(0, Number(format.duration)) : 0,
            bitrate: Number.isFinite(format.bitrate) ? Math.round(Number(format.bitrate) / 1000) : 0,
            codec: String(format.codec || format.container || path.extname(absPath).slice(1)).toUpperCase(),
            title: String(common.title || '').trim(),
            artist: String(common.artist || (Array.isArray(common.artists) ? common.artists[0] : '') || '').trim(),
            album: String(common.album || '').trim(),
            narrator,
            genre,
            trackNumber: Number.isFinite(common.trackNumber) ? Number(common.trackNumber) : 0,
            coverFile
        };
    } catch {
        return fallback;
    }
}

interface ScannedAudioFile {
    source: AudioSourceRoot;
    relativePath: string;
    absPath: string;
    stat: fs.Stats;
}

async function walkAudioDirectory(
    rootDir: string,
    source: AudioSourceRoot,
    skipRoot?: string
): Promise<{ files: ScannedAudioFile[]; folders: string[] }> {
    const files: ScannedAudioFile[] = [];
    const folders: string[] = [];

    const walk = async (dir: string, relDir: string) => {
        if (skipRoot && path.resolve(dir) === path.resolve(skipRoot)) return;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (source === 'audio') folders.push(relPath);
                await walk(fullPath, relPath);
            } else if (entry.isFile() && isAudioFilename(entry.name)) {
                try {
                    const stat = await fs.promises.stat(fullPath);
                    if (stat.isFile()) {
                        files.push({ source, relativePath: relPath, absPath: fullPath, stat });
                    }
                } catch {
                    // ignore unreadable file
                }
            }
        }
    };

    await walk(rootDir, '');
    return { files, folders: folders.sort((a, b) => a.localeCompare(b, 'fa')) };
}

function makeStreamUrl(source: AudioSourceRoot, relativePath: string): string {
    return `/api/audiobooks/stream?source=${encodeURIComponent(source)}&file=${encodeURIComponent(relativePath)}`;
}

function makeCoverUrl(coverFile: string | null | undefined): string | null {
    if (!coverFile) return null;
    return `/api/audiobooks/cover/${encodeURIComponent(coverFile)}`;
}

function normalizeUserTags(tags: unknown): string[] {
    if (!Array.isArray(tags)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of tags) {
        const clean = String(item || '').trim();
        if (!clean) continue;
        const key = clean.toLocaleLowerCase('fa');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
    }
    return out;
}

export async function ensureAudioDir(): Promise<string> {
    const dir = getAudioDir();
    await fs.promises.mkdir(dir, { recursive: true });
    return dir;
}

export async function getAudiobooksSnapshot(forceRescan = false): Promise<AudiobooksPayload> {
    const audioDir = await ensureAudioDir();
    const libraryDir = getLibraryDir();
    const store = await loadStore();
    if (forceRescan) store.probes = {};

    const audioScan = await walkAudioDirectory(audioDir, 'audio');
    const isSameOrInside =
        path.resolve(libraryDir) === path.resolve(audioDir) ||
        path.resolve(libraryDir).startsWith(path.resolve(audioDir) + path.sep);
    const libScan = isSameOrInside
        ? { files: [], folders: [] }
        : await walkAudioDirectory(libraryDir, 'library', audioDir);

    const allFiles = [...audioScan.files, ...libScan.files];
    const activeProbeKeys = new Set<string>();
    let storeDirty = false;

    const probedFiles = await mapLimit(allFiles, PROBE_CONCURRENCY, async (item) => {
        const probeKey = `${item.source}:${item.relativePath}`;
        activeProbeKeys.add(probeKey);
        const mtimeMs = Math.floor(item.stat.mtimeMs);
        let probe = store.probes[probeKey];
        if (!probe || probe.size !== item.stat.size || probe.mtimeMs !== mtimeMs) {
            probe = await probeAudioFile(item.absPath, item.stat);
            store.probes[probeKey] = probe;
            storeDirty = true;
        }
        return { item, probe };
    });

    for (const key of Object.keys(store.probes)) {
        if (!activeProbeKeys.has(key)) {
            delete store.probes[key];
            storeDirty = true;
        }
    }

    // Group files: files inside a subfolder belong to one multi-track audiobook;
    // files directly at root are single-track audiobooks.
    interface GroupBucket {
        groupKey: string;
        source: AudioSourceRoot;
        folder: string;
        items: { item: ScannedAudioFile; probe: CachedTrackProbe }[];
    }
    const buckets = new Map<string, GroupBucket>();

    for (const entry of probedFiles) {
        const relDir = path.posix.dirname(entry.item.relativePath);
        const folder = relDir === '.' ? '' : relDir;
        const groupKey = folder
            ? `${entry.item.source}:dir:${folder}`
            : `${entry.item.source}:file:${entry.item.relativePath}`;
        let bucket = buckets.get(groupKey);
        if (!bucket) {
            bucket = {
                groupKey,
                source: entry.item.source,
                folder,
                items: []
            };
            buckets.set(groupKey, bucket);
        }
        bucket.items.push(entry);
    }

    const audiobooks: AudiobookSummary[] = [];
    for (const bucket of buckets.values()) {
        const id = hashId(bucket.groupKey);
        const userMeta = store.books[id] || {};

        bucket.items.sort((a, b) => {
            if (a.probe.trackNumber > 0 && b.probe.trackNumber > 0 && a.probe.trackNumber !== b.probe.trackNumber) {
                return a.probe.trackNumber - b.probe.trackNumber;
            }
            return a.item.relativePath.localeCompare(b.item.relativePath, 'fa', { numeric: true });
        });

        const tracks: AudioTrack[] = bucket.items.map(({ item, probe }, idx) => {
            const filename = path.posix.basename(item.relativePath);
            const ext = path.extname(filename).slice(1).toUpperCase();
            return {
                id: hashId(`${item.source}:${item.relativePath}`),
                source: item.source,
                relativePath: item.relativePath,
                filename,
                title: probe.title || cleanTitleFromFilename(filename),
                trackNumber: probe.trackNumber || idx + 1,
                duration: probe.duration,
                size: probe.size,
                bitrate: probe.bitrate,
                codec: probe.codec || ext,
                format: ext,
                modifiedAt: probe.modifiedAt,
                streamUrl: makeStreamUrl(item.source, item.relativePath)
            };
        });

        const firstProbe = bucket.items[0].probe;
        const folderName = bucket.folder ? path.posix.basename(bucket.folder) : '';
        const isMultiTrack = Boolean(bucket.folder) || tracks.length > 1;
        const derivedTitle = isMultiTrack
            ? firstProbe.album || folderName || tracks[0].title
            : firstProbe.title || firstProbe.album || cleanTitleFromFilename(tracks[0].filename);

        const coverFile =
            userMeta.coverFile !== undefined
                ? userMeta.coverFile
                : bucket.items.find((entry) => entry.probe.coverFile)?.probe.coverFile ?? null;

        const totalDuration = tracks.reduce((sum, t) => sum + (Number.isFinite(t.duration) ? t.duration : 0), 0);
        const totalSize = tracks.reduce((sum, t) => sum + t.size, 0);
        const formats = [...new Set(tracks.map((t) => t.format).filter(Boolean))];
        const newestMs = Math.max(...tracks.map((t) => Date.parse(t.modifiedAt) || 0));

        const rawProgress = userMeta.progress || defaultProgress();
        const clampedTrackIndex = Math.max(0, Math.min(tracks.length - 1, Math.floor(rawProgress.trackIndex || 0)));

        audiobooks.push({
            id,
            source: bucket.source,
            folder: bucket.folder,
            isMultiTrack,
            title: (userMeta.title || '').trim() || derivedTitle,
            author: (userMeta.author ?? firstProbe.artist ?? '').trim(),
            narrator: (userMeta.narrator ?? firstProbe.narrator ?? '').trim(),
            section: (userMeta.section ?? firstProbe.genre ?? '').trim(),
            tags: normalizeUserTags(userMeta.tags),
            rating:
                typeof userMeta.rating === 'number' && Number.isFinite(userMeta.rating)
                    ? Math.max(0, Math.min(5, Math.round(userMeta.rating)))
                    : 0,
            finished: userMeta.finished === true,
            notes: typeof userMeta.notes === 'string' ? userMeta.notes : '',
            linkedBook: typeof userMeta.linkedBook === 'string' ? userMeta.linkedBook : '',
            coverUrl: makeCoverUrl(coverFile),
            totalDuration,
            totalSize,
            trackCount: tracks.length,
            formats,
            modifiedAt: newestMs > 0 ? new Date(newestMs).toISOString() : new Date().toISOString(),
            tracks,
            progress: {
                trackIndex: clampedTrackIndex,
                currentTime: Math.max(0, Number(rawProgress.currentTime) || 0),
                playbackRate: Number.isFinite(rawProgress.playbackRate)
                    ? Math.max(0.5, Math.min(3, Number(rawProgress.playbackRate)))
                    : 1,
                updatedAt: rawProgress.updatedAt || new Date(0).toISOString()
            },
            bookmarks: Array.isArray(userMeta.bookmarks) ? userMeta.bookmarks : []
        });
    }

    audiobooks.sort((a, b) => (Date.parse(b.modifiedAt) || 0) - (Date.parse(a.modifiedAt) || 0));

    if (storeDirty) {
        await persistStore(store);
    }

    return {
        audioDir,
        libraryDir,
        folders: audioScan.folders,
        audiobooks,
        stats: {
            totalBooks: audiobooks.length,
            totalTracks: audiobooks.reduce((sum, b) => sum + b.trackCount, 0),
            totalDuration: audiobooks.reduce((sum, b) => sum + b.totalDuration, 0),
            totalSize: audiobooks.reduce((sum, b) => sum + b.totalSize, 0),
            finishedCount: audiobooks.filter((b) => b.finished).length
        }
    };
}

export function resolveSafeAudioPath(source: unknown, relativePath: unknown): string | null {
    if ((source !== 'audio' && source !== 'library') || typeof relativePath !== 'string' || !relativePath) {
        return null;
    }
    if (path.posix.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) return null;
    const normalized = relativePath.replace(/\\/g, '/');
    const segments = normalized.split('/');
    if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
    if (!isAudioFilename(normalized)) return null;
    const root = source === 'audio' ? getAudioDir() : getLibraryDir();
    const absPath = path.resolve(root, ...segments);
    if (!absPath.startsWith(root + path.sep)) return null;
    return absPath;
}

export function resolveSafeCoverPath(coverFile: unknown): string | null {
    if (typeof coverFile !== 'string' || !/^[0-9a-f]{10,40}\.(jpg|png|webp|gif)$/i.test(coverFile)) {
        return null;
    }
    const absPath = path.resolve(AUDIO_COVERS_DIR, coverFile);
    if (!absPath.startsWith(AUDIO_COVERS_DIR + path.sep)) return null;
    return absPath;
}

export function resolveAudioFolderPath(folder: unknown): string | null {
    if (typeof folder !== 'string' || folder.includes('\\')) return null;
    const cleaned = folder
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean);
    const root = getAudioDir();
    if (cleaned.length === 0) return root;
    if (cleaned.some((seg) => !isSafeLibraryName(seg))) return null;
    const target = path.resolve(root, ...cleaned);
    if (target !== root && !target.startsWith(root + path.sep)) return null;
    return target;
}

export async function createAudioFolder(folderName: string, parent = ''): Promise<string> {
    await ensureAudioDir();
    const trimmed = String(folderName || '').trim();
    if (!isSafeLibraryName(trimmed)) {
        throw new HttpError('نام پوشهٔ صوتی معتبر نیست.');
    }
    const parentPath = resolveAudioFolderPath(parent);
    if (!parentPath) {
        throw new HttpError('مسیر پوشهٔ والد معتبر نیست.');
    }
    const target = path.join(parentPath, trimmed);
    const root = getAudioDir();
    if (!target.startsWith(root + path.sep)) {
        throw new HttpError('مسیر پوشه معتبر نیست.');
    }
    await fs.promises.mkdir(target, { recursive: true });
    return path.relative(root, target).split(path.sep).join('/');
}

export async function saveUploadedAudioStream(
    req: IncomingMessage,
    options: {
        folder?: string;
        filename: string;
        bookTitle?: string;
        author?: string;
        narrator?: string;
        section?: string;
    }
): Promise<{ relativePath: string; size: number }> {
    await ensureAudioDir();
    const rawName = path.basename(String(options.filename || '').trim());
    if (!isSafeLibraryName(rawName) || !isAudioFilename(rawName)) {
        throw new HttpError(
            'فرمت یا نام فایل صوتی پشتیبانی نمی‌شود. فرمت‌های مجاز: MP3, M4A, M4B, OGG, OPUS, WAV, FLAC, AAC, WEBM.'
        );
    }

    const folderPath = resolveAudioFolderPath(options.folder || '');
    if (!folderPath) {
        throw new HttpError('نام پوشهٔ مقصد معتبر نیست.');
    }
    await fs.promises.mkdir(folderPath, { recursive: true });

    let targetName = rawName;
    let targetPath = path.join(folderPath, targetName);
    try {
        await fs.promises.access(targetPath);
        const ext = path.extname(rawName);
        const stem = path.basename(rawName, ext);
        targetName = `${stem}-${Date.now().toString(36)}${ext}`;
        targetPath = path.join(folderPath, targetName);
    } catch {
        // file does not exist yet
    }

    const tempPath = path.join(
        folderPath,
        `.${targetName}.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`
    );

    let totalBytes = 0;
    await new Promise<void>((resolve, reject) => {
        const writeStream = fs.createWriteStream(tempPath, { flags: 'wx' });
        let settled = false;
        const fail = (err: unknown) => {
            if (settled) return;
            settled = true;
            writeStream.destroy();
            void fs.promises.rm(tempPath, { force: true }).catch(() => {});
            reject(err);
        };

        req.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_UPLOAD_BYTES) {
                fail(new HttpError('حجم فایل صوتی بیش از حد مجاز است (حداکثر ۲ گیگابایت).', 413));
            }
        });
        req.on('error', fail);
        req.on('aborted', () => fail(new HttpError('بارگذاری فایل صوتی لغو شد.', 499)));
        writeStream.on('error', () => fail(new HttpError('ذخیرهٔ فایل صوتی روی دیسک انجام نشد.', 500)));
        writeStream.on('finish', () => {
            if (settled) return;
            settled = true;
            resolve();
        });
        req.pipe(writeStream);
    });

    if (totalBytes === 0) {
        await fs.promises.rm(tempPath, { force: true }).catch(() => {});
        throw new HttpError('فایل صوتی خالی است.');
    }

    await fs.promises.rename(tempPath, targetPath);

    const relativePath = path.relative(getAudioDir(), targetPath).split(path.sep).join('/');

    // Apply optional initial metadata to the audiobook record
    const relDir = path.posix.dirname(relativePath);
    const folder = relDir === '.' ? '' : relDir;
    const groupKey = folder ? `audio:dir:${folder}` : `audio:file:${relativePath}`;
    const bookId = hashId(groupKey);
    const hasCustomMeta =
        Boolean(options.bookTitle?.trim()) ||
        Boolean(options.author?.trim()) ||
        Boolean(options.narrator?.trim()) ||
        Boolean(options.section?.trim());
    if (hasCustomMeta) {
        const store = await loadStore();
        const current = store.books[bookId] || {};
        store.books[bookId] = {
            ...current,
            ...(options.bookTitle?.trim() ? { title: options.bookTitle.trim() } : {}),
            ...(options.author?.trim() ? { author: options.author.trim() } : {}),
            ...(options.narrator?.trim() ? { narrator: options.narrator.trim() } : {}),
            ...(options.section?.trim() ? { section: options.section.trim() } : {})
        };
        await persistStore(store);
    }

    return { relativePath, size: totalBytes };
}

export async function updateAudiobookMetadata(
    id: string,
    patch: {
        title?: string;
        author?: string;
        narrator?: string;
        section?: string;
        tags?: string[];
        rating?: number;
        finished?: boolean;
        notes?: string;
        linkedBook?: string;
    }
): Promise<AudiobookSummary> {
    if (typeof id !== 'string' || !id) {
        throw new HttpError('شناسهٔ کتاب صوتی معتبر نیست.');
    }
    const store = await loadStore();
    const current = store.books[id] || {};
    store.books[id] = {
        ...current,
        ...(typeof patch.title === 'string' ? { title: patch.title.trim() } : {}),
        ...(typeof patch.author === 'string' ? { author: patch.author.trim() } : {}),
        ...(typeof patch.narrator === 'string' ? { narrator: patch.narrator.trim() } : {}),
        ...(typeof patch.section === 'string' ? { section: patch.section.trim() } : {}),
        ...(Array.isArray(patch.tags) ? { tags: normalizeUserTags(patch.tags) } : {}),
        ...(typeof patch.rating === 'number' && Number.isFinite(patch.rating)
            ? { rating: Math.max(0, Math.min(5, Math.round(patch.rating))) }
            : {}),
        ...(typeof patch.finished === 'boolean' ? { finished: patch.finished } : {}),
        ...(typeof patch.notes === 'string' ? { notes: patch.notes } : {}),
        ...(typeof patch.linkedBook === 'string' ? { linkedBook: patch.linkedBook.trim() } : {})
    };
    await persistStore(store);

    const snapshot = await getAudiobooksSnapshot();
    const updated = snapshot.audiobooks.find((book) => book.id === id);
    if (!updated) throw new HttpError('کتاب صوتی پیدا نشد.', 404);
    return updated;
}

export async function saveAudiobookProgress(
    id: string,
    payload: {
        trackIndex?: number;
        currentTime?: number;
        playbackRate?: number;
        finished?: boolean;
    }
): Promise<AudioProgress> {
    if (typeof id !== 'string' || !id) {
        throw new HttpError('شناسهٔ کتاب صوتی معتبر نیست.');
    }
    const store = await loadStore();
    const current = store.books[id] || {};
    const prevProgress = current.progress || defaultProgress();
    const nextProgress: AudioProgress = {
        trackIndex:
            typeof payload.trackIndex === 'number' && Number.isFinite(payload.trackIndex)
                ? Math.max(0, Math.floor(payload.trackIndex))
                : prevProgress.trackIndex,
        currentTime:
            typeof payload.currentTime === 'number' && Number.isFinite(payload.currentTime)
                ? Math.max(0, payload.currentTime)
                : prevProgress.currentTime,
        playbackRate:
            typeof payload.playbackRate === 'number' && Number.isFinite(payload.playbackRate)
                ? Math.max(0.5, Math.min(3, payload.playbackRate))
                : prevProgress.playbackRate,
        updatedAt: new Date().toISOString()
    };
    store.books[id] = {
        ...current,
        progress: nextProgress,
        ...(typeof payload.finished === 'boolean' ? { finished: payload.finished } : {})
    };
    await persistStore(store);
    return nextProgress;
}

export async function addAudiobookBookmark(
    id: string,
    payload: { trackIndex: number; time: number; label?: string }
): Promise<AudioBookmark[]> {
    if (typeof id !== 'string' || !id) {
        throw new HttpError('شناسهٔ کتاب صوتی معتبر نیست.');
    }
    const store = await loadStore();
    const current = store.books[id] || {};
    const list = Array.isArray(current.bookmarks) ? [...current.bookmarks] : [];
    const entry: AudioBookmark = {
        id: crypto.randomBytes(6).toString('hex'),
        trackIndex: Math.max(0, Math.floor(Number(payload.trackIndex) || 0)),
        time: Math.max(0, Number(payload.time) || 0),
        label: String(payload.label || '').trim() || 'نشانک صوتی',
        createdAt: new Date().toISOString()
    };
    list.unshift(entry);
    store.books[id] = { ...current, bookmarks: list.slice(0, 200) };
    await persistStore(store);
    return store.books[id].bookmarks || [];
}

export async function removeAudiobookBookmark(id: string, bookmarkId: string): Promise<AudioBookmark[]> {
    if (typeof id !== 'string' || !id) {
        throw new HttpError('شناسهٔ کتاب صوتی معتبر نیست.');
    }
    const store = await loadStore();
    const current = store.books[id] || {};
    const next = (Array.isArray(current.bookmarks) ? current.bookmarks : []).filter(
        (item) => item.id !== bookmarkId
    );
    store.books[id] = { ...current, bookmarks: next };
    await persistStore(store);
    return next;
}

export async function deleteAudiobook(id: string): Promise<boolean> {
    const snapshot = await getAudiobooksSnapshot();
    const target = snapshot.audiobooks.find((book) => book.id === id);
    if (!target) throw new HttpError('کتاب صوتی پیدا نشد.', 404);

    for (const track of target.tracks) {
        const abs = resolveSafeAudioPath(track.source, track.relativePath);
        if (abs) {
            await fs.promises.rm(abs, { force: true }).catch(() => {});
        }
    }

    if (target.source === 'audio' && target.folder) {
        const folderPath = resolveAudioFolderPath(target.folder);
        if (folderPath && folderPath !== getAudioDir()) {
            try {
                const remaining = await fs.promises.readdir(folderPath);
                if (remaining.length === 0) {
                    await fs.promises.rmdir(folderPath);
                }
            } catch {
                // ignore if folder still has non-audio files
            }
        }
    }

    const store = await loadStore();
    delete store.books[id];
    for (const track of target.tracks) {
        delete store.probes[`${track.source}:${track.relativePath}`];
    }
    await persistStore(store);
    return true;
}
