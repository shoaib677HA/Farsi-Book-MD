import type {
    AddBookResult,
    AudioBookmark,
    AudioProgress,
    AudiobookSummary,
    AudiobooksPayload,
    BatchMetadataChanges,
    BatchMetadataResult,
    BatchReplaceOptions,
    BatchReplaceResult,
    BilingualDisplayMode,
    BookBookmark,
    BookContentPayload,
    BookHighlight,
    BookMetadata,
    BookPosition,
    BookStudyRecord,
    BrowseFolderResult,
    ChatAnswerMode,
    ChatBootstrapPayload,
    ChatModelId,
    ChatProviderId,
    ChatRoleId,
    ChatSendResponse,
    ChatSessionPublic,
    ConfirmLibraryResult,
    CustomShelf,
    DataLocationInfo,
    DirListingPayload,
    EmbedImagesResult,
    ExportFormat,
    GeminiPlan,
    GlossaryDiscoveryResult,
    LibraryPayload,
    LibraryReport,
    LocalModelsPayload,
    MediaSettings,
    PanelId,
    PanelLayout,
    QueuedBookJob,
    RagEmbedProvider,
    RagIndexStatus,
    RelocateResult,
    SearchOptions,
    SearchStreamEvent,
    ServerUserPreferences,
    Snapshot,
    SwitchLibraryResult,
    TranslateConfigPayload,
    TranslateConfigPublic,
    TranslateEngineId,
    TranslationEstimate,
    TranslationJob,
    TranslationMode,
    TranslationPresetId,
    TranslationPreviewResult,
    TranslationUsage
} from '../types';

export class ApiError extends Error {
    status: number;

    constructor(message: string, status: number) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
    }
}

async function request<T>(
    url: string,
    init: RequestInit = {},
    cache: RequestCache = 'no-store'
): Promise<T> {
    const response = await fetch(url, {
        ...init,
        headers: {
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
            ...(init.headers || {})
        },
        cache
    });

    let payload: unknown = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }

    if (!response.ok) {
        const message =
            payload && typeof payload === 'object' && 'error' in payload
                ? String((payload as { error: unknown }).error)
                : 'درخواست به سرور انجام نشد.';
        throw new ApiError(message, response.status);
    }
    return payload as T;
}

function post<T>(url: string, body: unknown): Promise<T> {
    return request<T>(url, { method: 'POST', body: JSON.stringify(body) });
}

export const api = {
    library: (refresh = false) => request<LibraryPayload>(refresh ? '/api/library?refresh=1' : '/api/library', {}, 'default'),

    /**
     * Streams a full-text search from the server. Each event carries the hits
     * found so far, so results appear while the remaining books are checked.
     */
    searchLibrary: async (
        body: { query: string; options: SearchOptions; filenames?: string[] },
        onEvent: (event: SearchStreamEvent) => void,
        signal?: AbortSignal
    ): Promise<void> => {
        const response = await fetch('/api/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
            cache: 'no-store'
        });

        if (!response.ok) {
            let message = 'جست‌وجو انجام نشد.';
            try {
                const payload = (await response.json()) as { error?: unknown };
                if (payload && typeof payload.error === 'string') message = payload.error;
            } catch {
                // keep the generic message
            }
            throw new Error(message);
        }
        if (!response.body) throw new Error('جست‌وجوی زنده در دسترس نیست.');

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const emit = (line: string) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            try {
                onEvent(JSON.parse(trimmed) as SearchStreamEvent);
            } catch {
                // A partial or malformed line is ignored; the stream continues.
            }
        };

        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let newline = buffer.indexOf('\n');
            while (newline >= 0) {
                emit(buffer.slice(0, newline));
                buffer = buffer.slice(newline + 1);
                newline = buffer.indexOf('\n');
            }
        }
        buffer += decoder.decode();
        emit(buffer);
    },

    content: (filename: string) =>
        request<BookContentPayload>(`/api/books/content?filename=${encodeURIComponent(filename)}`),

    saveBook: (filename: string, frontmatter: BookMetadata) =>
        post<{ success: boolean; frontmatter: BookMetadata }>('/api/save-book', {
            filename,
            frontmatter
        }),

    saveContent: (filename: string, content: string, revision: string) =>
        post<{
            success: boolean;
            revision: string;
            content?: string;
            embeddedImages?: number;
            failedImages?: number;
            frontmatter: BookMetadata;
        }>('/api/save-content', {
            filename,
            content,
            revision
        }),

    addBook: (folder: string, filename: string, content: string) =>
        post<AddBookResult>('/api/add-book', {
            folder,
            filename,
            content
        }),

    createFolder: (parent: string, name: string) =>
        post<{ success: boolean; path: string }>('/api/create-folder', { parent, name }),

    settings: () =>
        request<{
            panelLayouts: Partial<Record<PanelId, PanelLayout>>;
            panelStyle: { cornerRadius?: number };
            panels?: Partial<Record<PanelId, { open: boolean; minimized: boolean }>>;
            media?: MediaSettings;
            preferences?: ServerUserPreferences;
        }>('/api/settings'),

    savePreferences: (preferences: ServerUserPreferences) =>
        post<{ success: boolean }>('/api/settings', { preferences }),

    savePanelLayout: (panel: PanelId, layout: PanelLayout) =>
        post<{ success: boolean }>('/api/settings', { panel, layout }),

    savePanelStyle: (cornerRadius: number) =>
        post<{ success: boolean }>('/api/settings', { panelStyle: { cornerRadius } }),

    saveMediaSettings: (media: MediaSettings) =>
        post<{ success: boolean }>('/api/settings', { media }),

    embedLibraryImages: (files?: string[]) =>
        post<EmbedImagesResult>('/api/embed-images', files?.length ? { files } : {}),

    savePanelsState: (panels: Partial<Record<PanelId, { open: boolean; minimized: boolean }>>) =>
        post<{ success: boolean }>('/api/settings', { panels }),

    report: () => request<LibraryReport>('/api/report'),

    snapshots: () => request<{ snapshots: Snapshot[] }>('/api/snapshots'),

    createSnapshot: () => post<{ success: boolean; snapshot: Snapshot }>('/api/snapshot', {}),

    restoreSnapshot: (id: string) =>
        post<{ success: boolean; restored: number; safety: string }>('/api/restore-snapshot', { id }),

    deleteSnapshot: (id: string) => post<{ success: boolean; id: string }>('/api/delete-snapshot', { id }),

    batchMetadata: (files: string[], changes: BatchMetadataChanges, dryRun: boolean) =>
        post<BatchMetadataResult>('/api/batch-metadata', { files, changes, dryRun }),

    batchReplace: (
        files: string[],
        search: string,
        replace: string,
        options: BatchReplaceOptions,
        dryRun: boolean
    ) =>
        post<BatchReplaceResult>('/api/batch-replace', {
            files,
            search,
            replace,
            options,
            dryRun
        }),

    translationSnapshot: (filename: string) =>
        post<{ success: boolean; snapshot: Snapshot }>('/api/translation-snapshot', { filename }),

    translateConfig: () => request<TranslateConfigPayload>('/api/translate/config'),

    saveTranslateConfig: (config: {
        engine: TranslateEngineId;
        endpoint: string;
        model: string;
        apiKey?: string;
        clearApiKey?: boolean;
        geminiPlan?: GeminiPlan;
        preset?: TranslationPresetId;
        prompt: string;
        rules: string;
        fmRules: string;
        glossary: string;
        concurrency: number;
        order: 'page' | 'structured';
        bilingual?: boolean;
    }) =>
        post<{ success: boolean; config: TranslateConfigPublic }>('/api/translate/config', config),

    translateEstimate: (
        filename: string,
        target: string,
        force: boolean,
        mode: TranslationMode = 'translate',
        pageRange?: string
    ) =>
        post<TranslationEstimate>('/api/translate/estimate', {
            filename,
            target,
            force,
            mode,
            ...(pageRange ? { pageRange } : {})
        }),

    translatePreview: (filename: string, target: string, page = 1) =>
        post<TranslationPreviewResult>('/api/translate/preview', { filename, target, page }),

    translateDiscoverGlossary: (filename: string, target: string, saveToConfig = false) =>
        post<GlossaryDiscoveryResult>('/api/translate/discover-glossary', {
            filename,
            target,
            saveToConfig
        }),

    translateSegment: (text: string, target = 'fa') =>
        post<{ translated: string; qaOk: boolean; qaIssue?: string; usage: TranslationUsage }>(
            '/api/translate/segment',
            { text, target }
        ),

    translateTmUpdate: (source: string, translated: string, target = 'fa') =>
        post<{ saved: boolean }>('/api/translate/tm-update', { source, translated, target }),

    translateQueueList: () => request<{ queue: QueuedBookJob[] }>('/api/translate/queue'),

    translateQueueAdd: (
        items: Array<{
            filename: string;
            target?: string;
            mode?: TranslationMode;
            bilingual?: boolean;
            force?: boolean;
            markTranslator?: boolean;
            pageRange?: string;
            autoGlossary?: boolean;
        }>
    ) =>
        post<{ success: boolean; queue: QueuedBookJob[]; startedImmediately: boolean }>(
            '/api/translate/queue',
            { items }
        ),

    translateQueueRemove: (id: string) =>
        post<{ success: boolean; queue: QueuedBookJob[] }>('/api/translate/queue/remove', { id }),

    translateQueueClear: () =>
        post<{ success: boolean; queue: QueuedBookJob[] }>('/api/translate/queue/clear', {}),

    translateStart: (
        filename: string,
        target: string,
        options: {
            force: boolean;
            markTranslator: boolean;
            mode: TranslationMode;
            bilingual?: boolean;
            pageRange?: string;
            autoGlossary?: boolean;
        }
    ) =>
        post<{ success: boolean; job: TranslationJob }>('/api/translate/start', {
            filename,
            target,
            ...options
        }),

    translateTest: () =>
        post<{
            ok: boolean;
            engine: string;
            engineLabel: string;
            model: string;
            milliseconds: number;
            sample: string;
        }>('/api/translate/test', {}),

    translateStatus: () =>
        request<{ job: TranslationJob | null; queue?: QueuedBookJob[] }>('/api/translate/status'),

    translatePause: () => post<{ success: boolean; job: TranslationJob | null }>('/api/translate/pause', {}),

    translateResume: () => post<{ success: boolean; job: TranslationJob | null }>('/api/translate/resume', {}),

    translateCancel: () => post<{ success: boolean; job: TranslationJob | null }>('/api/translate/cancel', {}),

    exportUrl: (filename: string, format: ExportFormat, display?: BilingualDisplayMode) =>
        `/api/export?format=${format}&filename=${encodeURIComponent(filename)}${
            display && display !== 'both' ? `&display=${encodeURIComponent(display)}` : ''
        }`,

    location: () => request<DataLocationInfo>('/api/location'),

    setLocation: (root: string, move: boolean) => post<RelocateResult>('/api/location', { root, move }),

    browseFolder: (initialDir?: string, title?: string) =>
        post<BrowseFolderResult>('/api/location/browse', {
            ...(initialDir ? { initialDir } : {}),
            ...(title ? { title } : {})
        }),

    openFolderInOs: (targetPath?: string) =>
        post<{ supported: boolean; opened: boolean; path: string; reason?: string }>(
            '/api/location/open',
            targetPath ? { path: targetPath } : {}
        ),

    listDirs: (targetPath = '') =>
        request<DirListingPayload>(
            `/api/location/dirs${targetPath ? `?path=${encodeURIComponent(targetPath)}` : ''}`
        ),

    mkdirAt: (parent: string, name: string) =>
        post<{ success: boolean; path: string; name: string }>('/api/location/mkdir', { parent, name }),

    setLibraryFolder: (libraryDir: string, move = false) =>
        post<SwitchLibraryResult>('/api/location/library', { libraryDir, move }),

    confirmLibraryLocation: () => post<ConfirmLibraryResult>('/api/location/confirm', {}),

    chatBootstrap: () => request<ChatBootstrapPayload>('/api/chat/config'),

    chatLocalModels: (provider: 'ollama' | 'openai', endpoint: string) =>
        request<LocalModelsPayload>(
            `/api/chat/local-models?provider=${encodeURIComponent(provider)}&endpoint=${encodeURIComponent(endpoint)}`
        ),

    chatSession: (id: string) =>
        request<ChatSessionPublic>(`/api/chat/session?id=${encodeURIComponent(id)}`),

    chatCreateSession: (payload: {
        title?: string;
        provider?: ChatProviderId;
        endpoint?: string;
        model?: ChatModelId;
        role?: ChatRoleId;
        answerMode?: ChatAnswerMode;
        systemInstruction?: string;
        activeBook?: string | null;
    } = {}) => post<{ session: ChatSessionPublic }>('/api/chat/sessions', payload),

    chatUpdateSession: (payload: {
        sessionId: string;
        provider?: ChatProviderId;
        endpoint?: string;
        model?: ChatModelId;
        role?: ChatRoleId;
        answerMode?: ChatAnswerMode;
        systemInstruction?: string;
        activeBook?: string | null;
        title?: string;
    }) => post<ChatSessionPublic>('/api/chat/session', payload),

    chatDeleteSession: (id: string) =>
        request<{ activeSession: ChatSessionPublic }>(
            `/api/chat/sessions?id=${encodeURIComponent(id)}`,
            { method: 'DELETE' }
        ),

    chatSendMessage: (payload: {
        sessionId?: string;
        message: string;
        provider?: ChatProviderId;
        endpoint?: string;
        model?: ChatModelId;
        role?: ChatRoleId;
        answerMode?: ChatAnswerMode;
        systemInstruction?: string;
        activeBook?: string | null;
    }) => post<ChatSendResponse>('/api/chat/message', payload),

    ragStatus: () => request<RagIndexStatus>('/api/rag/status'),

    ragIndex: (payload: {
        embedProvider: RagEmbedProvider;
        embedModel?: string;
        embedEndpoint?: string;
        force?: boolean;
    }) => post<RagIndexStatus>('/api/rag/index', payload),

    ragClear: () => request<RagIndexStatus>('/api/rag/index', { method: 'DELETE' }),

    audiobooks: () => request<AudiobooksPayload>('/api/audiobooks'),

    audiobooksRescan: () => post<AudiobooksPayload>('/api/audiobooks/rescan', {}),

    audiobookCreateFolder: (name: string, parent = '') =>
        post<{ success: boolean; path: string }>('/api/audiobooks/folder', { name, parent }),

    audiobookUpload: (
        file: File,
        options: {
            folder?: string;
            bookTitle?: string;
            author?: string;
            narrator?: string;
            section?: string;
            onProgress?: (percent: number) => void;
        } = {}
    ): Promise<{ success: boolean; relativePath: string; size: number }> =>
        new Promise((resolve, reject) => {
            const params = new URLSearchParams({ filename: file.name });
            if (options.folder) params.set('folder', options.folder);
            if (options.bookTitle) params.set('bookTitle', options.bookTitle);
            if (options.author) params.set('author', options.author);
            if (options.narrator) params.set('narrator', options.narrator);
            if (options.section) params.set('section', options.section);

            const xhr = new XMLHttpRequest();
            xhr.open('POST', `/api/audiobooks/upload?${params.toString()}`);
            xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
            xhr.upload.onprogress = (event) => {
                if (event.lengthComputable && options.onProgress) {
                    options.onProgress(Math.round((event.loaded / event.total) * 100));
                }
            };
            xhr.onload = () => {
                let payload: { success?: boolean; error?: string; relativePath?: string; size?: number } = {};
                try {
                    payload = JSON.parse(xhr.responseText || '{}');
                } catch {
                    // ignore
                }
                if (xhr.status >= 200 && xhr.status < 300) {
                    resolve({
                        success: true,
                        relativePath: payload.relativePath || file.name,
                        size: payload.size || file.size
                    });
                } else {
                    reject(new Error(payload.error || 'بارگذاری فایل صوتی انجام نشد.'));
                }
            };
            xhr.onerror = () => reject(new Error('خطا در اتصال هنگام بارگذاری فایل صوتی.'));
            xhr.onabort = () => reject(new Error('بارگذاری لغو شد.'));
            xhr.send(file);
        }),

    audiobookSaveMeta: (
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
    ) => post<{ success: boolean; audiobook: AudiobookSummary }>('/api/audiobooks/meta', { id, ...patch }),

    audiobookSaveProgress: (
        id: string,
        payload: { trackIndex?: number; currentTime?: number; playbackRate?: number; finished?: boolean }
    ) => post<{ success: boolean; progress: AudioProgress }>('/api/audiobooks/progress', { id, ...payload }),

    audiobookAddBookmark: (id: string, trackIndex: number, time: number, label: string) =>
        post<{ success: boolean; bookmarks: AudioBookmark[] }>('/api/audiobooks/bookmarks', {
            id,
            trackIndex,
            time,
            label
        }),

    audiobookDeleteBookmark: (id: string, bookmarkId: string) =>
        request<{ success: boolean; bookmarks: AudioBookmark[] }>(
            `/api/audiobooks/bookmarks?id=${encodeURIComponent(id)}&bookmarkId=${encodeURIComponent(bookmarkId)}`,
            { method: 'DELETE' }
        ),

    audiobookDelete: (id: string) => post<{ success: boolean }>('/api/audiobooks/delete', { id }),

    studyStateAll: () =>
        request<{ books: Record<string, BookStudyRecord>; shelves?: CustomShelf[] }>('/api/study-state'),

    studyStateBook: (filename: string) =>
        request<BookStudyRecord>(`/api/study-state/book?filename=${encodeURIComponent(filename)}`),

    studySavePosition: (filename: string, position: { scrollTop: number; pageIndex: number; progress: number }) =>
        post<{ success: boolean; position: BookPosition }>('/api/study-state/position', { filename, ...position }),

    studyAddBookmark: (
        filename: string,
        payload: { label: string; pageIndex: number; pageLabel: string; scrollTop: number }
    ) => post<{ success: boolean; bookmarks: BookBookmark[] }>('/api/study-state/bookmarks', { filename, ...payload }),

    studyDeleteBookmark: (filename: string, id: string) =>
        request<{ success: boolean; bookmarks: BookBookmark[] }>(
            `/api/study-state/bookmarks?filename=${encodeURIComponent(filename)}&id=${encodeURIComponent(id)}`,
            { method: 'DELETE' }
        ),

    studyAddHighlight: (
        filename: string,
        payload: { quote: string; note: string; color: string; pageIndex: number; pageLabel: string }
    ) => post<{ success: boolean; highlight: BookHighlight }>('/api/study-state/highlights', { filename, ...payload }),

    studyUpdateHighlight: (
        filename: string,
        id: string,
        patch: { note?: string; color?: string }
    ) =>
        request<{ success: boolean; highlight: BookHighlight }>('/api/study-state/highlights', {
            method: 'PATCH',
            body: JSON.stringify({ filename, id, ...patch })
        }),

    studyDeleteHighlight: (filename: string, id: string) =>
        request<{ success: boolean; highlights: BookHighlight[] }>(
            `/api/study-state/highlights?filename=${encodeURIComponent(filename)}&id=${encodeURIComponent(id)}`,
            { method: 'DELETE' }
        ),

    studyCreateShelf: (name: string, color: string) =>
        post<{ success: boolean; shelf: CustomShelf }>('/api/study-state/shelves', { name, color }),

    studyUpdateShelf: (id: string, patch: { name?: string; color?: string; books?: string[] }) =>
        request<{ success: boolean; shelf: CustomShelf }>('/api/study-state/shelves', {
            method: 'PATCH',
            body: JSON.stringify({ id, ...patch })
        }),

    studyDeleteShelf: (id: string) =>
        request<{ success: boolean; shelves: CustomShelf[] }>(
            `/api/study-state/shelves?id=${encodeURIComponent(id)}`,
            { method: 'DELETE' }
        ),

    studyToggleBookShelf: (id: string, filename: string) =>
        post<{ success: boolean; shelf: CustomShelf }>('/api/study-state/shelves/toggle', { id, filename }),

    studyExportUrl: (filename?: string) =>
        `/api/study-state/export${filename ? `?filename=${encodeURIComponent(filename)}` : ''}`
};
