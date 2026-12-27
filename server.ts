import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import {
    APP_ROOT,
    AUDIO_COVERS_DIR,
    BACKUP_DIR,
    BACKUP_INDEX_FILE,
    DIST_DIR,
    PANEL_IDS,
    PORT,
    STORAGE_DIR,
    getAudioDir,
    getLibraryDir,
    type PanelId
} from './server/config.js';
import {
    ensureLibraryDir,
    isSafeLibraryName,
    listLibraryFolders,
    listMarkdownFiles,
    normalizeBookMetadata,
    parseFrontmatter,
    resolveBookPath,
    resolveLibraryFolder,
    serializeBookFrontmatter
} from './server/library.js';
import {
    findMovedBookPath,
    getLibrarySnapshot,
    invalidateCachedBook
} from './server/library-index.js';
import {
    beginInteractiveRequest,
    endInteractiveRequest,
    ensureSearchIndex,
    getSearchIndexStatusAsync
} from './server/search-index.js';
import { streamLibrarySearch } from './server/search-service.js';
import {
    HttpError,
    readJsonBody,
    sendJson,
    sendJsonCached,
    serveAbsoluteFile,
    serveLibraryFile,
    serveStatic
} from './server/http.js';
import { buildLibraryReport, reportToCsv } from './server/report.js';
import { applyBookMetadataChanges, applyReplacement, buildReplacePattern } from './server/batch.js';
import {
    createBookSnapshot,
    createSnapshot,
    deleteSnapshot,
    readBackupIndex,
    restoreSnapshot
} from './server/backups.js';
import {
    isPanelId,
    normalizePanelLayout,
    readAppSettings,
    updateSettings
} from './server/settings.js';
import {
    confirmDefaultLibrary,
    createBrowseDirectory,
    currentDataLocation,
    listBrowseDirectories,
    openInOsFileManager,
    pickOsFolder,
    relocateDataRoot,
    switchLibraryFolder,
    validateTargetRoot
} from './server/location.js';
import type { ExportFormat } from './server/export.js';
import { embedImagesInMarkdown, embedLibraryBookImages } from './server/embed-images.js';
import {
    addAudiobookBookmark,
    createAudioFolder,
    deleteAudiobook,
    getAudiobooksSnapshot,
    removeAudiobookBookmark,
    resolveSafeAudioPath,
    resolveSafeCoverPath,
    saveAudiobookProgress,
    saveUploadedAudioStream,
    updateAudiobookMetadata
} from './server/audiobooks.js';
import {
    addBookBookmark,
    addBookHighlight,
    createCustomShelf,
    deleteBookBookmark,
    deleteBookHighlight,
    deleteCustomShelf,
    exportStudyNotesMarkdown,
    getAllStudyState,
    getBookStudyState,
    saveBookPosition,
    toggleBookInShelf,
    updateBookHighlight,
    updateCustomShelf
} from './server/study-state.js';

async function readBookContent(filename: unknown): Promise<{
    filename: string;
    movedFrom?: string;
    content: string;
    revision: string;
    frontmatter: Record<string, unknown>;
} | null> {
    const requested = typeof filename === 'string' ? filename.replace(/\\/g, '/') : '';
    if (!requested) return null;

    const readFrom = async (
        canonicalName: string,
        movedFrom?: string
    ): Promise<{
        filename: string;
        movedFrom?: string;
        content: string;
        revision: string;
        frontmatter: Record<string, unknown>;
    } | null> => {
        const filePath = resolveBookPath(canonicalName);
        if (!filePath) return null;
        try {
            const stat = await fs.promises.stat(filePath);
            if (!stat.isFile()) return null;
            const content = await fs.promises.readFile(filePath, 'utf8');
            return {
                filename: canonicalName,
                ...(movedFrom && movedFrom !== canonicalName ? { movedFrom } : {}),
                content,
                revision: `${stat.size}-${Math.floor(stat.mtimeMs)}`,
                frontmatter: normalizeBookMetadata(parseFrontmatter(content), canonicalName)
            };
        } catch {
            return null;
        }
    };

    const direct = await readFrom(requested);
    if (direct) return direct;

    // If the file was moved across subfolders inside data/ after the library
    // list was loaded, locate it cleanly when the move target is unambiguous.
    const movedPath = await findMovedBookPath(requested);
    if (!movedPath) return null;
    return readFrom(movedPath, requested);
}

async function handleSettings(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET') {
        const settings = await readAppSettings();
        sendJson(res, 200, settings);
        return;
    }
    if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
    }

    const data = await readJsonBody<Record<string, unknown>>(req, 16 * 1024);

    if (data.panelStyle && typeof data.panelStyle === 'object' && !Array.isArray(data.panelStyle)) {
        const cornerRadius = Number((data.panelStyle as Record<string, unknown>).cornerRadius);
        if (!Number.isFinite(cornerRadius) || cornerRadius < 0 || cornerRadius > 36) {
            throw new HttpError('مقدار گردی گوشه‌ها معتبر نیست.');
        }
        const settings = await updateSettings((draft) => {
            draft.panelStyle = { ...draft.panelStyle, cornerRadius: Math.round(cornerRadius) };
        });
        sendJson(res, 200, { success: true, settings });
        return;
    }

    if (data.media && typeof data.media === 'object' && !Array.isArray(data.media)) {
        const incoming = data.media as Record<string, unknown>;
        if (typeof incoming.embedExternalImages !== 'boolean') {
            throw new HttpError('مقدار تنظیم امبدسازی عکس‌ها معتبر نیست.');
        }
        const settings = await updateSettings((draft) => {
            draft.media = {
                ...draft.media,
                embedExternalImages: incoming.embedExternalImages as boolean
            };
        });
        sendJson(res, 200, { success: true, settings });
        return;
    }

    if (data.preferences && typeof data.preferences === 'object' && !Array.isArray(data.preferences)) {
        const incoming = data.preferences as Record<string, unknown>;
        const settings = await updateSettings((draft) => {
            const next = { ...(draft.preferences || {}) };
            if (typeof incoming.theme === 'string' && ['dark', 'light', 'sepia', 'glass'].includes(incoming.theme)) {
                next.theme = incoming.theme;
            }
            if (typeof incoming.font === 'string' && incoming.font.trim()) {
                next.font = incoming.font.trim().slice(0, 64);
            }
            if (incoming.zoom !== undefined) {
                const zoom = Number(incoming.zoom);
                if (Number.isFinite(zoom)) next.zoom = Math.min(140, Math.max(80, Math.round(zoom)));
            }
            if (incoming.cornerRadius !== undefined) {
                const radius = Number(incoming.cornerRadius);
                if (Number.isFinite(radius)) next.cornerRadius = Math.min(36, Math.max(0, Math.round(radius)));
            }
            if (incoming.readerFontSize !== undefined) {
                const rSize = Number(incoming.readerFontSize);
                if (Number.isFinite(rSize)) next.readerFontSize = Math.min(200, Math.max(70, Math.round(rSize)));
            }
            if (incoming.bilingual && typeof incoming.bilingual === 'object' && !Array.isArray(incoming.bilingual)) {
                next.bilingual = incoming.bilingual as Record<string, unknown>;
            }
            draft.preferences = next;
        });
        sendJson(res, 200, { success: true, settings });
        return;
    }

    if (data.panels && typeof data.panels === 'object' && !Array.isArray(data.panels)) {
        const incoming = data.panels as Record<string, unknown>;
        const settings = await updateSettings((draft) => {
            draft.panels = draft.panels || {};
            for (const [key, value] of Object.entries(incoming)) {
                if (!isPanelId(key) || !value || typeof value !== 'object') continue;
                const state = value as Record<string, unknown>;
                draft.panels[key] = {
                    open: state.open === true,
                    minimized: state.minimized === true
                };
            }
        });
        sendJson(res, 200, { success: true, settings });
        return;
    }

    const panel = data.panel;
    if (!isPanelId(panel)) {
        throw new HttpError('شناسهٔ پنل معتبر نیست.');
    }
    const layout = normalizePanelLayout(data.layout);
    if (!layout) {
        throw new HttpError('اندازه یا موقعیت پنل معتبر نیست.');
    }
    await updateSettings((draft) => {
        draft.panelLayouts = draft.panelLayouts || {};
        draft.panelLayouts[panel as PanelId] = layout;
    });
    sendJson(res, 200, { success: true, layout });
}

async function handleBatchMetadata(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const data = await readJsonBody<{
        files?: unknown;
        changes?: Record<string, unknown>;
        dryRun?: boolean;
    }>(req, 512 * 1024);

    if (!Array.isArray(data.files) || !data.files.length || data.files.length > 10000) {
        throw new HttpError('فهرست کتاب‌ها معتبر نیست.');
    }
    if (!data.changes || typeof data.changes !== 'object' || Array.isArray(data.changes)) {
        throw new HttpError('تغییرات معتبر نیست.');
    }

    const dryRun = data.dryRun === true;
    const updated: string[] = [];
    const unchanged: string[] = [];
    const failed: string[] = [];
    const writes: { filename: string; filePath: string; content: string }[] = [];

    for (const filename of data.files) {
        const filePath = resolveBookPath(filename);
        if (!filePath) {
            failed.push(String(filename));
            continue;
        }
        try {
            const content = await fs.promises.readFile(filePath, 'utf8');
            const result = applyBookMetadataChanges(content, data.changes, filePath ? String(filename) : '');
            if (!result.changed) {
                unchanged.push(String(filename));
                continue;
            }
            updated.push(String(filename));
            if (!dryRun) writes.push({ filename: String(filename), filePath, content: result.content });
        } catch {
            failed.push(String(filename));
        }
    }

    if (!dryRun) {
        for (const item of writes) await fs.promises.writeFile(item.filePath, item.content, 'utf8');
    }
    const snapshot: string | null = null;

    sendJson(res, 200, {
        success: true,
        dryRun,
        updated: updated.length,
        files: updated,
        unchanged: unchanged.length,
        failed,
        snapshot
    });
}

async function handleBatchReplace(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const data = await readJsonBody<{
        files?: unknown;
        search?: string;
        replace?: string;
        options?: Record<string, unknown>;
        dryRun?: boolean;
    }>(req, 512 * 1024);

    if (!Array.isArray(data.files) || !data.files.length || data.files.length > 10000) {
        throw new HttpError('فهرست کتاب‌ها معتبر نیست.');
    }
    const search = typeof data.search === 'string' ? data.search : '';
    if (!search) throw new HttpError('متن جست‌وجو خالی است.');

    const requested = data.options && typeof data.options === 'object' ? data.options : {};
    const options = {
        regex: requested.regex === true,
        caseSensitive: requested.caseSensitive === true,
        scope: (['body', 'metadata', 'both'] as const).includes(
            requested.scope as 'body' | 'metadata' | 'both'
        )
            ? (requested.scope as 'body' | 'metadata' | 'both')
            : 'both'
    } as const;

    try {
        buildReplacePattern(search, options);
    } catch {
        throw new HttpError('الگوی جست‌وجوی regex معتبر نیست.');
    }

    const dryRun = data.dryRun !== false;
    const results: {
        filename: string;
        matches: number;
        metadata: number;
        body: number;
        samples: string[];
    }[] = [];
    const writes: { filename: string; filePath: string; content: string }[] = [];
    const failed: string[] = [];
    let totalMatches = 0;

    for (const filename of data.files) {
        const filePath = resolveBookPath(filename);
        if (!filePath) {
            failed.push(String(filename));
            continue;
        }
        try {
            const content = await fs.promises.readFile(filePath, 'utf8');
            const outcome = applyReplacement(content, search, String(data.replace ?? ''), options);
            if (!outcome.count) continue;
            totalMatches += outcome.count;
            results.push({
                filename: String(filename),
                matches: outcome.count,
                metadata: outcome.counts.metadata,
                body: outcome.counts.body,
                samples: outcome.samples
            });
            if (!dryRun) writes.push({ filename: String(filename), filePath, content: outcome.content });
        } catch {
            failed.push(String(filename));
        }
    }

    if (!dryRun) {
        for (const item of writes) await fs.promises.writeFile(item.filePath, item.content, 'utf8');
    }
    const snapshot: string | null = null;

    sendJson(res, 200, {
        success: true,
        dryRun,
        totalMatches,
        updated: writes.length,
        results,
        failed,
        snapshot
    });
}

async function handleTranslationSave(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const data = await readJsonBody<{
        filename?: string;
        content?: string;
        snapshot?: string;
        revision?: string;
    }>(req, 32 * 1024 * 1024);

    const filePath = resolveBookPath(data.filename);
    if (!filePath || typeof data.content !== 'string' || typeof data.snapshot !== 'string' || typeof data.revision !== 'string') {
        throw new HttpError('اطلاعات ذخیرهٔ ترجمه معتبر نیست.');
    }

    const snapshots = await readBackupIndex();
    const snapshot = snapshots.find(
        (item) =>
            item &&
            item.id === data.snapshot &&
            item.reason === 'before-translation' &&
            item.scope === 'book' &&
            item.filename === data.filename
    );
    if (!snapshot) throw new HttpError('نسخهٔ پشتیبانِ همین کتاب پیدا نشد؛ ترجمه را دوباره آغاز کنید.');

    try {
        const currentStat = await fs.promises.stat(filePath);
        const currentRevision = `${currentStat.size}-${Math.floor(currentStat.mtimeMs)}`;
        if (data.revision !== currentRevision) {
            throw new HttpError('فایل کتاب از جای دیگری تغییر کرده است. صفحه را تازه کنید.', 409);
        }

        const tempPath = path.join(
            path.dirname(filePath),
            `.${path.basename(filePath)}.translation-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`
        );
        try {
            await fs.promises.writeFile(tempPath, data.content, { encoding: 'utf8', flag: 'wx' });
            await fs.promises.rename(tempPath, filePath);
        } catch (error) {
            await fs.promises.rm(tempPath, { force: true }).catch(() => {});
            throw error;
        }

        const savedStat = await fs.promises.stat(filePath);
        invalidateCachedBook(String(data.filename));
        sendJson(res, 200, {
            success: true,
            revision: `${savedStat.size}-${Math.floor(savedStat.mtimeMs)}`
        });
    } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError('ذخیرهٔ ترجمه روی فایل اصلی انجام نشد.', 500);
    }
}

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const route = url.pathname;

    if (route === '/api/health') {
        sendJson(res, 200, { ok: true, libraryDir: getLibraryDir(), version: '2.0.0' });
        return true;
    }

    if (route === '/api/library' && req.method === 'GET') {
        const snapshot = await getLibrarySnapshot(url.searchParams.get('refresh') === '1');
        sendJsonCached(
            req,
            res,
            200,
            {
                generatedAt: snapshot.scannedAt,
                libraryDir: snapshot.libraryDir,
                books: snapshot.books,
                folders: snapshot.folders
            },
            { etag: snapshot.etag, cacheControl: 'private, max-age=0, must-revalidate' }
        );
        return true;
    }

    if (route === '/api/search' && req.method === 'POST') {
        const data = await readJsonBody<Record<string, unknown>>(req, 8 * 1024 * 1024);
        await streamLibrarySearch(req, res, {
            query: String(data.query || ''),
            options: data.options as never,
            filenames: Array.isArray(data.filenames)
                ? data.filenames.filter((item): item is string => typeof item === 'string')
                : undefined
        });
        return true;
    }

    if (route === '/api/search/status' && req.method === 'GET') {
        sendJson(res, 200, await getSearchIndexStatusAsync());
        return true;
    }

    if (route === '/api/books' && req.method === 'GET') {
        sendJson(res, 200, await listMarkdownFiles());
        return true;
    }

    if (route === '/api/books-meta' && req.method === 'GET') {
        const snapshot = await getLibrarySnapshot();
        sendJson(res, 200, snapshot.books.map((book) => ({ filename: book.filename, frontmatter: book.frontmatter })));
        return true;
    }

    if (route === '/api/books/content' && req.method === 'GET') {
        const requested = url.searchParams.get('filename');
        const directPath = typeof requested === 'string' ? resolveBookPath(requested.replace(/\\/g, '/')) : null;
        if (directPath) {
            try {
                const stat = await fs.promises.stat(directPath);
                if (stat.isFile()) {
                    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
                    if (req.headers['if-none-match'] === etag) {
                        res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, max-age=0, must-revalidate' });
                        res.end();
                        return true;
                    }
                }
            } catch {
                // Fall through to readBookContent (handles moved files and 404s)
            }
        }
        const book = await readBookContent(requested);
        if (!book) {
            sendJson(res, 404, { error: 'کتاب پیدا نشد.' });
            return true;
        }
        sendJsonCached(req, res, 200, book, {
            etag: `W/"${book.revision}"`,
            cacheControl: 'private, max-age=0, must-revalidate'
        });
        return true;
    }

    if (route === '/api/export' && req.method === 'GET') {
        const requested = String(url.searchParams.get('format') || 'md').toLowerCase();
        const allowed: ExportFormat[] = ['md', 'html', 'docx', 'pdf'];
        if (!allowed.includes(requested as ExportFormat)) {
            throw new HttpError('قالب خروجی پشتیبانی نمی‌شود.');
        }
        const rawDisplay = String(
            url.searchParams.get('display') || url.searchParams.get('mode') || 'both'
        ).toLowerCase();
        const display =
            rawDisplay === 'translated' || rawDisplay === 'original' ? rawDisplay : 'both';
        const result = await (await import('./server/export.js')).buildExport(
            url.searchParams.get('filename'),
            requested as ExportFormat,
            display
        );
        const headers: Record<string, string | number> = {
            'Content-Type': result.contentType,
            'Cache-Control': 'no-store'
        };
        if (!result.inline) {
            headers['Content-Disposition'] =
                `attachment; filename="${result.asciiName}"; ` +
                `filename*=UTF-8''${encodeURIComponent(result.fileName)}`;
            headers['Content-Length'] = result.data.length;
        }
        res.writeHead(200, headers);
        res.end(result.data);
        return true;
    }

    if (route === '/api/folders' && req.method === 'GET') {
        sendJson(res, 200, await listLibraryFolders());
        return true;
    }

    if (route === '/api/settings') {
        await handleSettings(req, res);
        return true;
    }

    if (route === '/api/location') {
        if (req.method === 'GET') {
            sendJson(res, 200, currentDataLocation());
            return true;
        }
        if (req.method !== 'POST') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return true;
        }
        const data = await readJsonBody<{ root?: unknown; move?: unknown }>(req, 16 * 1024);
        const root = validateTargetRoot(data.root);
        if (!root) {
            throw new HttpError(
                'مسیر پوشهٔ داده معتبر نیست؛ یک مسیر کامل و مطلق انتخاب کنید.'
            );
        }
        try {
            const result = await relocateDataRoot(root, data.move === true);
            sendJson(res, 200, { success: true, ...result });
        } catch (error) {
            throw new HttpError(
                error instanceof Error && error.message
                    ? error.message
                    : 'تغییر پوشهٔ داده انجام نشد.'
            );
        }
        return true;
    }

    if (route === '/api/location/browse' && req.method === 'POST') {
        const data = await readJsonBody<{ initialDir?: unknown; title?: unknown }>(req, 16 * 1024);
        const result = await pickOsFolder(data.initialDir, data.title);
        sendJson(res, 200, result);
        return true;
    }

    if (route === '/api/location/open' && req.method === 'POST') {
        const data = await readJsonBody<{ path?: unknown }>(req, 16 * 1024);
        const result = await openInOsFileManager(data.path);
        sendJson(res, 200, result);
        return true;
    }

    if (route === '/api/location/dirs' && req.method === 'GET') {
        const target = url.searchParams.get('path') || '';
        const payload = await listBrowseDirectories(target);
        sendJson(res, 200, payload);
        return true;
    }

    if (route === '/api/location/mkdir' && req.method === 'POST') {
        const data = await readJsonBody<{ parent?: unknown; name?: unknown }>(req, 16 * 1024);
        try {
            const created = await createBrowseDirectory(data.parent, data.name);
            sendJson(res, 201, { success: true, ...created });
        } catch (error) {
            throw new HttpError(
                error instanceof Error && error.message ? error.message : 'ساخت پوشه انجام نشد.'
            );
        }
        return true;
    }

    if (route === '/api/location/library' && req.method === 'POST') {
        const data = await readJsonBody<{ libraryDir?: unknown; move?: unknown }>(req, 16 * 1024);
        try {
            const result = await switchLibraryFolder(String(data.libraryDir || ''), data.move === true);
            sendJson(res, 200, result);
        } catch (error) {
            throw new HttpError(
                error instanceof Error && error.message ? error.message : 'تغییر پوشهٔ کتابخانه انجام نشد.'
            );
        }
        return true;
    }

    if (route === '/api/location/confirm' && req.method === 'POST') {
        const result = await confirmDefaultLibrary();
        sendJson(res, 200, result);
        return true;
    }

    if (route === '/api/create-folder' && req.method === 'POST') {
        await ensureLibraryDir();
        const libraryDir = getLibraryDir();
        const data = await readJsonBody<{ parent?: string; name?: string }>(req, 8 * 1024);
        const parentPath = resolveLibraryFolder(data.parent || '');
        const folderName = typeof data.name === 'string' ? data.name.trim() : '';
        if (!parentPath || !isSafeLibraryName(folderName)) {
            throw new HttpError('نام یا مسیر پوشه معتبر نیست.');
        }
        const folderPath = path.join(parentPath, folderName);
        if (!folderPath.startsWith(libraryDir + path.sep)) {
            throw new HttpError('مسیر پوشه معتبر نیست.');
        }
        try {
            await fs.promises.mkdir(parentPath, { recursive: true });
            await fs.promises.mkdir(folderPath);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'EEXIST') throw new HttpError('این پوشه از قبل وجود دارد.', 409);
            throw new HttpError('ساخت پوشه انجام نشد.');
        }
        const relativePath = path.relative(libraryDir, folderPath).split(path.sep).join('/');
        sendJson(res, 201, { success: true, path: relativePath });
        return true;
    }

    if (route === '/api/add-book' && req.method === 'POST') {
        await ensureLibraryDir();
        const data = await readJsonBody<{
            folder?: string;
            filename?: string;
            content?: string;
        }>(req, 32 * 1024 * 1024);
        const folderPath = resolveLibraryFolder(data.folder || '');
        const filename = typeof data.filename === 'string' ? data.filename.trim() : '';
        const content = data.content;
        if (
            !folderPath ||
            !isSafeLibraryName(filename) ||
            path.basename(filename) !== filename ||
            path.extname(filename).toLowerCase() !== '.md' ||
            typeof content !== 'string'
        ) {
            throw new HttpError('فایل یا پوشهٔ انتخاب‌شده معتبر نیست.');
        }
        const filePath = resolveBookPath(data.folder ? `${data.folder}/${filename}` : filename);
        if (!filePath || !filePath.startsWith(folderPath + path.sep)) {
            throw new HttpError('مسیر فایل معتبر نیست.');
        }
        const hasBom = content.charCodeAt(0) === 0xfeff;
        const normalizedContent = hasBom ? content.slice(1) : content;
        const newline = normalizedContent.includes('\r\n') ? '\r\n' : '\n';
        const existingFrontmatter = normalizedContent.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
        let bookBody = existingFrontmatter
            ? normalizedContent.slice(existingFrontmatter[0].length)
            : normalizedContent;
        const appSettings = await readAppSettings();
        let embeddedImages = 0;
        let failedImages = 0;
        if (appSettings.media?.embedExternalImages !== false) {
            const embedded = await embedImagesInMarkdown(bookBody, { skipFrontmatter: false });
            bookBody = embedded.content;
            embeddedImages = embedded.embeddedCount;
            failedImages = embedded.failedCount;
        }
        const canonicalContent =
            (hasBom ? '\uFEFF' : '') +
            serializeBookFrontmatter(parseFrontmatter(normalizedContent), newline, filename) +
            bookBody;
        try {
            await fs.promises.writeFile(filePath, canonicalContent, { encoding: 'utf8', flag: 'wx' });
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'EEXIST') throw new HttpError('کتابی با این نام در این پوشه وجود دارد.', 409);
            throw new HttpError('افزودن کتاب انجام نشد.');
        }
        const savedFilename = data.folder ? `${data.folder}/${filename}` : filename;
        invalidateCachedBook(savedFilename);
        sendJson(res, 201, {
            success: true,
            filename: savedFilename,
            embeddedImages,
            failedImages
        });
        return true;
    }

    if (route === '/api/save-book' && req.method === 'POST') {
        const data = await readJsonBody<{ filename?: string; frontmatter?: Record<string, unknown> }>(
            req,
            256 * 1024
        );
        const filePath = resolveBookPath(data.filename);
        if (!filePath || !data.frontmatter || typeof data.frontmatter !== 'object') {
            throw new HttpError('نام فایل یا مشخصات کتاب معتبر نیست.');
        }
        let content: string;
        try {
            content = await fs.promises.readFile(filePath, 'utf8');
        } catch {
            throw new HttpError('فایل کتاب پیدا نشد.', 404);
        }
        const newline = content.includes('\r\n') ? '\r\n' : '\n';
        const existingFrontmatter = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
        const bookBody = existingFrontmatter
            ? content.slice(existingFrontmatter[0].length)
            : content.replace(/^\uFEFF/, '');
        const newContent =
            serializeBookFrontmatter(data.frontmatter, newline, String(data.filename)) + bookBody;
        await fs.promises.writeFile(filePath, newContent, 'utf8');
        invalidateCachedBook(String(data.filename));
        sendJson(res, 200, {
            success: true,
            frontmatter: normalizeBookMetadata(data.frontmatter, String(data.filename))
        });
        return true;
    }

    if (route === '/api/save-content' && req.method === 'POST') {
        const data = await readJsonBody<{ filename?: unknown; content?: unknown; revision?: unknown }>(
            req,
            32 * 1024 * 1024
        );
        const filePath = resolveBookPath(data.filename);
        if (!filePath || typeof data.content !== 'string' || typeof data.revision !== 'string') {
            throw new HttpError('اطلاعات ویرایش متن کتاب معتبر نیست.');
        }

        try {
            const currentStat = await fs.promises.stat(filePath);
            const currentRevision = `${currentStat.size}-${Math.floor(currentStat.mtimeMs)}`;
            if (data.revision && data.revision !== currentRevision) {
                throw new HttpError('فایل کتاب از جای دیگری تغییر کرده است. کتاب را دوباره باز کنید.', 409);
            }

            const appSettings = await readAppSettings();
            let finalContent = data.content;
            let embeddedImages = 0;
            let failedImages = 0;
            if (appSettings.media?.embedExternalImages !== false) {
                const embedded = await embedImagesInMarkdown(data.content, { skipFrontmatter: true });
                finalContent = embedded.content;
                embeddedImages = embedded.embeddedCount;
                failedImages = embedded.failedCount;
            }

            const tempPath = path.join(
                path.dirname(filePath),
                `.${path.basename(filePath)}.edit-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`
            );
            try {
                await fs.promises.writeFile(tempPath, finalContent, { encoding: 'utf8', flag: 'wx' });
                await fs.promises.rename(tempPath, filePath);
            } catch (error) {
                await fs.promises.rm(tempPath, { force: true }).catch(() => {});
                throw error;
            }

            const savedStat = await fs.promises.stat(filePath);
            invalidateCachedBook(String(data.filename));
            sendJson(res, 200, {
                success: true,
                revision: `${savedStat.size}-${Math.floor(savedStat.mtimeMs)}`,
                content: finalContent,
                embeddedImages,
                failedImages,
                frontmatter: normalizeBookMetadata(parseFrontmatter(finalContent), String(data.filename))
            });
        } catch (error) {
            if (error instanceof HttpError) throw error;
            throw new HttpError('ذخیرهٔ متن کتاب انجام نشد.', 500);
        }
        return true;
    }

    if (route === '/api/embed-images' && req.method === 'POST') {
        const appSettings = await readAppSettings();
        if (appSettings.media?.embedExternalImages === false) {
            throw new HttpError('گزینهٔ امبدسازی عکس‌ها در تنظیمات خاموش است.', 400);
        }
        const data = await readJsonBody<{ filename?: unknown; files?: unknown }>(req, 256 * 1024);
        let targetFiles: string[] | undefined;
        if (typeof data.filename === 'string' && data.filename.trim()) {
            targetFiles = [data.filename.trim()];
        } else if (Array.isArray(data.files)) {
            targetFiles = data.files.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
        }
        const result = await embedLibraryBookImages(targetFiles);
        sendJson(res, 200, { success: true, ...result });
        return true;
    }

    if (route === '/api/translate/status' && req.method === 'GET') {
        sendJson(res, 200, { job: (await import('./server/translate.js')).getTranslationJob(), queue: (await import('./server/translate.js')).getTranslationQueue() });
        return true;
    }

    if (route === '/api/translate/events' && req.method === 'GET') {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no'
        });
        const writeEvent = (payload: unknown) => {
            if (res.writableEnded || res.destroyed) return;
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
        };
        writeEvent({ job: (await import('./server/translate.js')).getTranslationJob(), queue: (await import('./server/translate.js')).getTranslationQueue() });
        const unsubscribe = (await import('./server/translate.js')).subscribeTranslationEvents((payload) => {
            writeEvent(payload);
        });
        const heartbeat = setInterval(() => {
            if (!res.writableEnded && !res.destroyed) {
                res.write(': ping\n\n');
            }
        }, 25_000);
        heartbeat.unref?.();
        const cleanup = () => {
            clearInterval(heartbeat);
            unsubscribe();
            if (!res.writableEnded) res.end();
        };
        req.on('close', cleanup);
        req.on('error', cleanup);
        return true;
    }

    if (route === '/api/translate/config') {
        if (req.method === 'GET') {
            const config = await (await import('./server/translate-config.js')).readTranslateConfig();
            sendJson(res, 200, { config: (await import('./server/translate-config.js')).publicTranslateConfig(config), ...(await import('./server/translate-config.js')).translateCatalogs() });
            return true;
        }
        if (req.method !== 'POST') {
            sendJson(res, 405, { error: 'Method not allowed' });
            return true;
        }
        const data = await readJsonBody<Record<string, unknown>>(req, 512 * 1024);
        const config = await (await import('./server/translate-config.js')).updateTranslateConfig(data);
        sendJson(res, 200, { success: true, config: (await import('./server/translate-config.js')).publicTranslateConfig(config) });
        return true;
    }

    if (route === '/api/translate/test' && req.method === 'POST') {
        sendJson(res, 200, await (await import('./server/translate.js')).testTranslationProvider());
        return true;
    }

    if (route === '/api/translate/estimate' && req.method === 'POST') {
        const data = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
        sendJson(res, 200, await (await import('./server/translate.js')).estimateTranslation(data.filename, data));
        return true;
    }

    if (route === '/api/translate/preview' && req.method === 'POST') {
        const data = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
        sendJson(res, 200, await (await import('./server/translate.js')).previewTranslationPage(data.filename, data));
        return true;
    }

    if (route === '/api/translate/discover-glossary' && req.method === 'POST') {
        const data = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
        const result = await (await import('./server/translate.js')).discoverBookGlossary(data.filename, data);
        if (data.saveToConfig === true && result.mergedCount > 0) {
            await (await import('./server/translate-config.js')).updateTranslateConfig({ glossary: result.glossary });
        }
        sendJson(res, 200, result);
        return true;
    }

    if (route === '/api/translate/segment' && req.method === 'POST') {
        const data = await readJsonBody<{ text?: unknown; target?: unknown }>(req, 128 * 1024);
        sendJson(res, 200, await (await import('./server/translate.js')).retranslateSegment(data));
        return true;
    }

    if (route === '/api/translate/tm-update' && req.method === 'POST') {
        const data = await readJsonBody<{ source?: unknown; translated?: unknown; target?: unknown }>(
            req,
            128 * 1024
        );
        sendJson(res, 200, await (await import('./server/translate.js')).saveMemoryEntry(data));
        return true;
    }

    if (route === '/api/translate/queue') {
        if (req.method === 'GET') {
            sendJson(res, 200, { queue: (await import('./server/translate.js')).getTranslationQueue() });
            return true;
        }
        if (req.method === 'POST') {
            const data = await readJsonBody<Record<string, unknown>>(req, 256 * 1024);
            const rawItems = Array.isArray(data.items)
                ? (data.items as Array<Record<string, unknown>>)
                : [data];
            const result = await (await import('./server/translate.js')).enqueueTranslations(rawItems);
            sendJson(res, 200, { success: true, ...result });
            return true;
        }
        if (req.method === 'DELETE') {
            const id = url.searchParams.get('id');
            const queue = id ? (await import('./server/translate.js')).removeQueuedTranslation(id) : (await import('./server/translate.js')).clearTranslationQueue();
            sendJson(res, 200, { success: true, queue });
            return true;
        }
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
    }

    if (route === '/api/translate/queue/remove' && req.method === 'POST') {
        const data = await readJsonBody<{ id?: unknown }>(req, 16 * 1024);
        sendJson(res, 200, { success: true, queue: (await import('./server/translate.js')).removeQueuedTranslation(data.id) });
        return true;
    }

    if (route === '/api/translate/queue/clear' && req.method === 'POST') {
        sendJson(res, 200, { success: true, queue: (await import('./server/translate.js')).clearTranslationQueue() });
        return true;
    }

    if (route === '/api/translate/start' && req.method === 'POST') {
        const data = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
        const job = await (await import('./server/translate.js')).startTranslation(data.filename, data);
        sendJson(res, 202, { success: true, job });
        return true;
    }

    if (route === '/api/translate/pause' && req.method === 'POST') {
        sendJson(res, 200, { success: true, job: (await import('./server/translate.js')).pauseTranslation() });
        return true;
    }

    if (route === '/api/translate/resume' && req.method === 'POST') {
        sendJson(res, 200, { success: true, job: (await import('./server/translate.js')).resumeTranslation() });
        return true;
    }

    if (route === '/api/translate/cancel' && req.method === 'POST') {
        sendJson(res, 200, { success: true, job: (await import('./server/translate.js')).cancelTranslation() });
        return true;
    }

    if (route === '/api/translation-snapshot' && req.method === 'POST') {
        const data = await readJsonBody<{ filename?: string }>(req, 64 * 1024);
        if (!resolveBookPath(data.filename)) {
            throw new HttpError('فایل کتاب برای پشتیبان معتبر نیست.');
        }
        const snapshot = await createBookSnapshot(String(data.filename), 'before-translation');
        sendJson(res, 201, { success: true, snapshot });
        return true;
    }

    if (route === '/api/save-translation' && req.method === 'POST') {
        await handleTranslationSave(req, res);
        return true;
    }

    if (route === '/api/report' && req.method === 'GET') {
        const report = await buildLibraryReport();
        sendJsonCached(req, res, 200, report, { cacheControl: 'private, max-age=0, must-revalidate' });
        return true;
    }

    if (route === '/api/report/download' && req.method === 'GET') {
        const format = (url.searchParams.get('format') || 'csv').toLowerCase();
        const report = await buildLibraryReport();
        const stamp = new Date().toISOString().slice(0, 10);
        if (format === 'json') {
            res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Disposition': `attachment; filename="library-report-${stamp}.json"`
            });
            res.end(JSON.stringify(report, null, 2), 'utf-8');
            return true;
        }
        res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="library-report-${stamp}.csv"`
        });
        res.end('\uFEFF' + reportToCsv(report), 'utf-8');
        return true;
    }

    if (route === '/api/batch-metadata' && req.method === 'POST') {
        await handleBatchMetadata(req, res);
        return true;
    }

    if (route === '/api/batch-replace' && req.method === 'POST') {
        await handleBatchReplace(req, res);
        return true;
    }

    if (route === '/api/snapshots' && req.method === 'GET') {
        sendJson(res, 200, { snapshots: await readBackupIndex(), storage: path.dirname(BACKUP_INDEX_FILE) });
        return true;
    }

    if (route === '/api/snapshot' && req.method === 'POST') {
        sendJson(res, 201, { success: true, snapshot: await createSnapshot('manual') });
        return true;
    }

    if (route === '/api/delete-snapshot' && req.method === 'POST') {
        const data = await readJsonBody<{ id?: unknown }>(req, 64 * 1024);
        const deleted = await deleteSnapshot(data.id);
        if (!deleted) throw new HttpError('نسخهٔ پشتیبان انتخاب‌شده پیدا نشد.');
        sendJson(res, 200, { success: true, id: data.id });
        return true;
    }

    if (route === '/api/restore-snapshot' && req.method === 'POST') {
        const data = await readJsonBody<{ id?: string }>(req, 64 * 1024);
        const result = await restoreSnapshot(data.id);
        if (!result) throw new HttpError('نسخهٔ پشتیبان انتخاب‌شده پیدا نشد.');
        sendJson(res, 200, { success: true, restored: result.restored, safety: result.safety });
        return true;
    }

    if (route === '/api/chat/config' && req.method === 'GET') {
        sendJson(res, 200, await (await import('./server/chat.js')).getChatBootstrap());
        return true;
    }

    if (route === '/api/chat/local-models' && req.method === 'GET') {
        const provider = url.searchParams.get('provider') || 'ollama';
        const endpoint = url.searchParams.get('endpoint') || '';
        sendJson(res, 200, await (await import('./server/chat.js')).listLocalModels({ provider, endpoint }));
        return true;
    }

    if (route === '/api/rag/status' && req.method === 'GET') {
        sendJson(res, 200, await (await import('./server/rag.js')).getRagStatus());
        return true;
    }

    if (route === '/api/rag/index' && req.method === 'POST') {
        const data = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
        const status = await (await import('./server/rag.js')).startRagIndexing({
            embedProvider: data.embedProvider,
            embedModel: data.embedModel,
            embedEndpoint: data.embedEndpoint,
            apiKey: data.apiKey,
            force: data.force === true
        });
        sendJson(res, 202, status);
        return true;
    }

    if (route === '/api/rag/index' && req.method === 'DELETE') {
        sendJson(res, 200, await (await import('./server/rag.js')).clearRagIndex());
        return true;
    }

    if (route === '/api/chat/session' && req.method === 'GET') {
        const id = url.searchParams.get('id');
        sendJson(res, 200, await (await import('./server/chat.js')).getChatSession(id));
        return true;
    }

    if (route === '/api/chat/session' && req.method === 'POST') {
        const data = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
        sendJson(
            res,
            200,
            await (await import('./server/chat.js')).updateChatSessionSettings({
                sessionId: data.sessionId,
                provider: data.provider,
                endpoint: data.endpoint,
                model: data.model,
                role: data.role,
                answerMode: data.answerMode,
                systemInstruction: data.systemInstruction,
                activeBook: data.activeBook,
                title: data.title
            })
        );
        return true;
    }

    if (route === '/api/chat/sessions') {
        if (req.method === 'POST') {
            const data = await readJsonBody<Record<string, unknown>>(req, 64 * 1024);
            const session = await (await import('./server/chat.js')).createChatSession({
                title: typeof data.title === 'string' ? data.title : undefined,
                provider: data.provider,
                endpoint: data.endpoint,
                model: data.model,
                role: data.role,
                answerMode: data.answerMode,
                systemInstruction:
                    typeof data.systemInstruction === 'string' ? data.systemInstruction : undefined,
                activeBook: typeof data.activeBook === 'string' ? data.activeBook : null
            });
            sendJson(res, 201, { session });
            return true;
        }
        if (req.method === 'DELETE') {
            const id = url.searchParams.get('id');
            sendJson(res, 200, await (await import('./server/chat.js')).deleteChatSession(id));
            return true;
        }
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
    }

    if (route === '/api/chat/message' && req.method === 'POST') {
        const data = await readJsonBody<Record<string, unknown>>(req, 512 * 1024);
        const result = await (await import('./server/chat.js')).sendChatMessage({
            sessionId: data.sessionId,
            message: data.message,
            provider: data.provider,
            endpoint: data.endpoint,
            model: data.model,
            role: data.role,
            answerMode: data.answerMode,
            systemInstruction: data.systemInstruction,
            activeBook: data.activeBook,
            apiKey: data.apiKey
        });
        sendJson(res, 200, result);
        return true;
    }

    if (route === '/api/audiobooks' && req.method === 'GET') {
        sendJson(res, 200, await getAudiobooksSnapshot(false));
        return true;
    }

    if (route === '/api/audiobooks/rescan' && req.method === 'POST') {
        sendJson(res, 200, await getAudiobooksSnapshot(true));
        return true;
    }

    if (route === '/api/audiobooks/folder' && req.method === 'POST') {
        const data = await readJsonBody<{ parent?: string; name?: string }>(req, 16 * 1024);
        const created = await createAudioFolder(String(data.name || ''), String(data.parent || ''));
        sendJson(res, 201, { success: true, path: created });
        return true;
    }

    if (route === '/api/audiobooks/upload' && req.method === 'POST') {
        const filename = url.searchParams.get('filename') || '';
        const folder = url.searchParams.get('folder') || '';
        const bookTitle = url.searchParams.get('bookTitle') || '';
        const author = url.searchParams.get('author') || '';
        const narrator = url.searchParams.get('narrator') || '';
        const section = url.searchParams.get('section') || '';
        const uploaded = await saveUploadedAudioStream(req, {
            folder,
            filename,
            bookTitle,
            author,
            narrator,
            section
        });
        sendJson(res, 201, { success: true, ...uploaded });
        return true;
    }

    if (route === '/api/audiobooks/meta' && req.method === 'POST') {
        const data = await readJsonBody<{
            id?: string;
            title?: string;
            author?: string;
            narrator?: string;
            section?: string;
            tags?: string[];
            rating?: number;
            finished?: boolean;
            notes?: string;
            linkedBook?: string;
        }>(req, 128 * 1024);
        const audiobook = await updateAudiobookMetadata(String(data.id || ''), data);
        sendJson(res, 200, { success: true, audiobook });
        return true;
    }

    if (route === '/api/audiobooks/progress' && req.method === 'POST') {
        const data = await readJsonBody<{
            id?: string;
            trackIndex?: number;
            currentTime?: number;
            playbackRate?: number;
            finished?: boolean;
        }>(req, 32 * 1024);
        const progress = await saveAudiobookProgress(String(data.id || ''), data);
        sendJson(res, 200, { success: true, progress });
        return true;
    }

    if (route === '/api/audiobooks/bookmarks') {
        if (req.method === 'POST') {
            const data = await readJsonBody<{
                id?: string;
                trackIndex?: number;
                time?: number;
                label?: string;
            }>(req, 32 * 1024);
            const bookmarks = await addAudiobookBookmark(String(data.id || ''), {
                trackIndex: Number(data.trackIndex) || 0,
                time: Number(data.time) || 0,
                label: data.label
            });
            sendJson(res, 201, { success: true, bookmarks });
            return true;
        }
        if (req.method === 'DELETE') {
            const id = url.searchParams.get('id') || '';
            const bookmarkId = url.searchParams.get('bookmarkId') || '';
            const bookmarks = await removeAudiobookBookmark(id, bookmarkId);
            sendJson(res, 200, { success: true, bookmarks });
            return true;
        }
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
    }

    if (route === '/api/audiobooks/delete' && req.method === 'POST') {
        const data = await readJsonBody<{ id?: string }>(req, 16 * 1024);
        await deleteAudiobook(String(data.id || ''));
        sendJson(res, 200, { success: true });
        return true;
    }

    if (route === '/api/study-state' && req.method === 'GET') {
        sendJson(res, 200, await getAllStudyState());
        return true;
    }

    if (route === '/api/study-state/book' && req.method === 'GET') {
        const filename = url.searchParams.get('filename') || '';
        sendJson(res, 200, await getBookStudyState(filename));
        return true;
    }

    if (route === '/api/study-state/position' && req.method === 'POST') {
        const data = await readJsonBody<{
            filename?: string;
            scrollTop?: number;
            pageIndex?: number;
            progress?: number;
        }>(req, 16 * 1024);
        const position = await saveBookPosition(data.filename, data);
        sendJson(res, 200, { success: true, position });
        return true;
    }

    if (route === '/api/study-state/bookmarks') {
        if (req.method === 'POST') {
            const data = await readJsonBody<{
                filename?: string;
                label?: string;
                pageIndex?: number;
                pageLabel?: string;
                scrollTop?: number;
            }>(req, 32 * 1024);
            const bookmarks = await addBookBookmark(data.filename, data);
            sendJson(res, 201, { success: true, bookmarks });
            return true;
        }
        if (req.method === 'DELETE') {
            const filename = url.searchParams.get('filename') || '';
            const id = url.searchParams.get('id') || '';
            const bookmarks = await deleteBookBookmark(filename, id);
            sendJson(res, 200, { success: true, bookmarks });
            return true;
        }
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
    }

    if (route === '/api/study-state/highlights') {
        if (req.method === 'POST') {
            const data = await readJsonBody<{
                filename?: string;
                quote?: string;
                note?: string;
                color?: string;
                pageIndex?: number;
                pageLabel?: string;
            }>(req, 64 * 1024);
            const highlight = await addBookHighlight(data.filename, data);
            sendJson(res, 201, { success: true, highlight });
            return true;
        }
        if (req.method === 'PATCH') {
            const data = await readJsonBody<{
                filename?: string;
                id?: string;
                note?: string;
                color?: string;
            }>(req, 64 * 1024);
            const highlight = await updateBookHighlight(data.filename, data.id, data);
            sendJson(res, 200, { success: true, highlight });
            return true;
        }
        if (req.method === 'DELETE') {
            const filename = url.searchParams.get('filename') || '';
            const id = url.searchParams.get('id') || '';
            const highlights = await deleteBookHighlight(filename, id);
            sendJson(res, 200, { success: true, highlights });
            return true;
        }
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
    }

    if (route === '/api/study-state/shelves') {
        if (req.method === 'POST') {
            const data = await readJsonBody<{ name?: string; color?: string }>(req, 16 * 1024);
            const shelf = await createCustomShelf(data);
            sendJson(res, 201, { success: true, shelf });
            return true;
        }
        if (req.method === 'PATCH') {
            const data = await readJsonBody<{ id?: string; name?: string; color?: string; books?: string[] }>(
                req,
                64 * 1024
            );
            const shelf = await updateCustomShelf(data.id, data);
            sendJson(res, 200, { success: true, shelf });
            return true;
        }
        if (req.method === 'DELETE') {
            const id = url.searchParams.get('id') || '';
            const shelves = await deleteCustomShelf(id);
            sendJson(res, 200, { success: true, shelves });
            return true;
        }
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
    }

    if (route === '/api/study-state/shelves/toggle' && req.method === 'POST') {
        const data = await readJsonBody<{ id?: string; filename?: string }>(req, 16 * 1024);
        const shelf = await toggleBookInShelf(data.id, data.filename);
        sendJson(res, 200, { success: true, shelf });
        return true;
    }

    if (route === '/api/study-state/export' && req.method === 'GET') {
        const filename = url.searchParams.get('filename');
        const exported = await exportStudyNotesMarkdown(filename);
        const buf = Buffer.from(exported.markdown, 'utf8');
        res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition':
                `attachment; filename="${exported.asciiName}"; ` +
                `filename*=UTF-8''${encodeURIComponent(exported.fileName)}`,
            'Content-Length': buf.length,
            'Cache-Control': 'no-store'
        });
        res.end(buf);
        return true;
    }

    if (route === '/api/audiobooks/stream' && (req.method === 'GET' || req.method === 'HEAD')) {
        const source = url.searchParams.get('source');
        const file = url.searchParams.get('file');
        const absPath = resolveSafeAudioPath(source, file);
        if (!absPath) {
            sendJson(res, 400, { error: 'مسیر فایل صوتی معتبر نیست.' });
            return true;
        }
        await serveAbsoluteFile(req, res, absPath, 'فایل صوتی پیدا نشد.');
        return true;
    }

    if (route.startsWith('/api/audiobooks/cover/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const coverFile = decodeURIComponent(route.slice('/api/audiobooks/cover/'.length));
        const absPath = resolveSafeCoverPath(coverFile);
        if (!absPath) {
            sendJson(res, 404, { error: 'تصویر جلد پیدا نشد.' });
            return true;
        }
        await serveAbsoluteFile(req, res, absPath, 'تصویر جلد پیدا نشد.');
        return true;
    }

    if (route.startsWith('/api/')) {
        sendJson(res, 404, { error: 'مسیر API پیدا نشد.' });
        return true;
    }
    return false;
}

export const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    // Indexing parks between books while any request is being served, so the
    // app never waits on a background build.
    beginInteractiveRequest();

    try {
        if (url.pathname.startsWith('/api/')) {
            await handleApi(req, res, url);
            return;
        }

        if (url.pathname.startsWith('/data/')) {
            serveLibraryFile(req, res, url.pathname);
            return;
        }

        if (viteMiddleware) {
            viteMiddleware(req, res, () => {
                if (!res.headersSent) {
                    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('Not Found');
                }
            });
            return;
        }

        serveStatic(req, res, DIST_DIR, url.pathname, {
            spaFallback: req.method === 'GET' && !path.extname(url.pathname)
        });
    } catch (error) {
        const status = error instanceof HttpError ? error.statusCode : 500;
        if (!(error instanceof HttpError)) console.error('Request failed:', error);
        if (!res.headersSent) {
            sendJson(res, status, {
                error:
                    error instanceof HttpError
                        ? error.message
                        : 'خطای غیرمنتظره در سرور رخ داد.'
            });
        } else {
            res.end();
        }
    } finally {
        endInteractiveRequest();
    }
});

for (const folder of [getLibraryDir(), getAudioDir(), AUDIO_COVERS_DIR, STORAGE_DIR, BACKUP_DIR]) {
    try {
        fs.mkdirSync(folder, { recursive: true });
    } catch {
        console.warn(`ساخت پوشه ممکن نشد: ${folder}`);
    }
}

function openInChrome(target: string): void {
    if (process.env.APP_NO_BROWSER || process.env.NODE_ENV === 'development') return;
    if (process.platform === 'win32') {
        exec(`start chrome "${target}"`, (error) => {
            if (error) exec(`start "" "${target}"`);
        });
    } else if (process.platform === 'darwin') {
        exec(`open -a "Google Chrome" "${target}"`, (error) => {
            if (error) exec(`open "${target}"`);
        });
    } else {
        exec(`google-chrome "${target}"`, (error) => {
            if (error) exec(`xdg-open "${target}"`);
        });
    }
}

function listen(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const onListening = () => {
            const address = server.address();
            const actualPort = typeof address === 'object' && address ? address.port : port;
            const url = `http://localhost:${actualPort}/`;
            console.log(`\n  کتابخانه فارسی MD — سرور فعال است\n  ${url}\n  کتابخانه: ${getLibraryDir()}\n`);
            if (process.env.NODE_ENV !== 'development') openInChrome(url);

            // Warm the metadata cache, then build the content index in the
            // background so the first full-text search is already fast. Both
            // steps are optional: the app works normally while they run.
            if (process.env.SEARCH_INDEX !== 'off') {
                const timer = setTimeout(() => {
                    void getLibrarySnapshot()
                        .then(() => ensureSearchIndex())
                        .catch(() => {});
                }, 20000);
                timer.unref?.();
            }
            resolve(true);
        };

        const onError = (error: NodeJS.ErrnoException) => {
            server.removeListener('listening', onListening);
            if (error.code === 'EADDRINUSE' && !process.env.PORT && port < 65535) {
                console.warn(`پورت ${port} مشغول است؛ تلاش با پورت ${port + 1}…`);
                void listen(port + 1).then(resolve);
                return;
            }
            console.error(`راه‌اندازی سرور ناموفق بود: ${error.message}`);
            process.exitCode = 1;
            resolve(false);
        };

        server.once('listening', onListening);
        server.once('error', onError);
        if (process.env.HOST) server.listen(port, process.env.HOST);
        else server.listen(port);
    });
}

let viteMiddleware:
    | ((req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void)
    | null = null;

async function startServer(): Promise<boolean> {
    if (process.env.NODE_ENV === 'development') {
        const { createServer: createViteServer } = await import('vite');
        const vite = await createViteServer({
            server: { middlewareMode: true, hmr: false },
            appType: 'spa'
        });
        viteMiddleware = vite.middlewares;
    }
    return listen(PORT);
}

void PANEL_IDS;
void APP_ROOT;
export const serverReady = startServer();
