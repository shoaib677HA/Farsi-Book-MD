import { createElement, lazy, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import { AudioLibraryView } from './components/audio/AudioLibraryView';
import { AudioMiniPlayer } from './components/audio/AudioMiniPlayer';
import { LibraryOnboardingModal } from './components/dialogs/LibraryOnboardingModal';
import { Footer } from './components/layout/Footer';
import { Hero } from './components/layout/Hero';
import { TopBar } from './components/layout/TopBar';
import { LibraryView } from './components/library/LibraryView';
import { NotesLibraryView } from './components/notes/NotesLibraryView';
import { FilterPanel } from './components/panels/FilterPanel';
import { FloatingPanel } from './components/panels/FloatingPanel';
import type { ModalSearchScope } from './components/search/GlobalSearchModal';
import { ToastStack } from './components/ui/Toasts';
import { Icon, type IconName } from './components/icons';
import { useAudiobooks } from './hooks/useAudiobooks';
import { useAudioPlayer } from './hooks/useAudioPlayer';
import { useHotkeys } from './hooks/useHotkeys';
import { useLibrary } from './hooks/useLibrary';
import { usePanels } from './hooks/usePanels';
import { useSettings } from './hooks/useSettings';
import { useStudyState } from './hooks/useStudyState';
import { useToasts } from './hooks/useToasts';
import { api, ApiError } from './lib/api';
import { activeFilterCount, applyFilters, buildFacets, emptyFilters, matchesQuery } from './lib/filters';
import { createEmptyOutcome, defaultSearchOptions, describeQuery, matchesFolded, normalizeTerm, parseQuery, summarize } from './lib/search';
import type {
    AudiobookSummary,
    BookMetadata,
    BookSummary,
    DataLocationInfo,
    EmbedImagesResult,
    LibraryFilters,
    PanelId,
    SearchBookResult,
    SearchHitOpener,
    SearchIndexing,
    SearchOptions,
    SearchOutcome,
    SearchPageHit,
    SearchSnippet
} from './types';

// Keep rarely used views out of the initial library bundle. Each view has its
// own boundary so loading a panel does not replace the library underneath it.
function lazyView<F extends (props: never) => unknown>(load: () => Promise<{ default: F }>) {
    type Props = Parameters<F>[0] & object;
    const View = lazy(load as unknown as () => Promise<{ default: ComponentType<Props> }>) as ComponentType<Props>;
    return function DeferredView(props: Props) {
        return (
            <Suspense fallback={<div className="view-loading" role="status">در حال بارگذاری…</div>}>
                {createElement(View, props)}
            </Suspense>
        );
    };
}

const loadReader = () => import('./components/reader/Reader').then((module) => ({ default: module.Reader }));
const Reader = lazyView(loadReader);
const GlobalSearchModal = lazyView(() => import('./components/search/GlobalSearchModal').then((module) => ({ default: module.GlobalSearchModal })));
const AssistantPanel = lazyView(() => import('./components/panels/AssistantPanel').then((module) => ({ default: module.AssistantPanel })));
const BackupsPanel = lazyView(() => import('./components/panels/BackupsPanel').then((module) => ({ default: module.BackupsPanel })));
const BatchPanel = lazyView(() => import('./components/panels/BatchPanel').then((module) => ({ default: module.BatchPanel })));
const ReportPanel = lazyView(() => import('./components/panels/ReportPanel').then((module) => ({ default: module.ReportPanel })));
const SettingsPanel = lazyView(() => import('./components/panels/SettingsPanel').then((module) => ({ default: module.SettingsPanel })));
const TranslateDialog = lazyView(() => import('./components/dialogs/TranslateDialog').then((module) => ({ default: module.TranslateDialog })));
const AudioPlayerDrawer = lazyView(() => import('./components/audio/AudioPlayerDrawer').then((module) => ({ default: module.AudioPlayerDrawer })));
const AddBookDialog = lazyView(() => import('./components/dialogs/AddBookDialog').then((module) => ({ default: module.AddBookDialog })));
const EditBookDialog = lazyView(() => import('./components/dialogs/EditBookDialog').then((module) => ({ default: module.EditBookDialog })));
const AddAudiobookDialog = lazyView(() => import('./components/audio/AddAudiobookDialog').then((module) => ({ default: module.AddAudiobookDialog })));
const EditAudiobookDialog = lazyView(() => import('./components/audio/EditAudiobookDialog').then((module) => ({ default: module.EditAudiobookDialog })));

const PANEL_META: Record<PanelId, { title: string; subtitle: string; icon: IconName }> = {
    filter: { title: 'فیلتر و جست‌وجو', subtitle: 'کتابخانهٔ شما', icon: 'filter' },
    search: { title: 'جست‌وجوی کتابخانه', subtitle: 'جست‌وجو و مدیریت نتیجه‌ها', icon: 'search' },
    settings: { title: 'تنظیمات مطالعه', subtitle: 'شخصی‌سازی کتابخانه', icon: 'settings' },
    report: { title: 'گزارش کتابخانه', subtitle: 'تحلیل و خروجی', icon: 'chart' },
    batch: { title: 'ابزارهای گروهی', subtitle: 'کارهای گروهی روی کتاب‌ها', icon: 'tools' },
    backups: { title: 'نسخه‌های پشتیبان', subtitle: 'ایمنی کتابخانه', icon: 'shield' },
    assistant: { title: 'دستیار هوش مصنوعی', subtitle: 'خواندن، ترجمه و ذخیرهٔ کتاب‌ها', icon: 'chat' }
};

interface ReaderTarget {
    pageIndex: number;
    matchIndex: number;
    text?: string;
    context?: string;
}

interface ReaderState {
    book: BookSummary;
    content: string;
    revision: string;
    initialQuery?: string;
    initialTarget?: ReaderTarget;
    initialHeadingIndex?: number;
    initialCompanionBook?: string | null;
}

export default function App() {
    const library = useLibrary();
    const audioLib = useAudiobooks();
    const study = useStudyState();
    const settings = useSettings();
    const panels = usePanels();
    const { toasts, notify, removeToast } = useToasts();
    const audioPlayer = useAudioPlayer(audioLib.audiobooks, audioLib.updateBookLocal, notify);

    const [workspace, setWorkspace] = useState<'books' | 'audio' | 'notes'>('books');
    const [filters, setFilters] = useState<LibraryFilters>(emptyFilters);
    const [selection, setSelection] = useState<Set<string>>(new Set());
    const [reader, setReader] = useState<ReaderState | null>(null);
    const [editing, setEditing] = useState<BookSummary | null>(null);
    const [addOpen, setAddOpen] = useState(false);
    const [addAudioOpen, setAddAudioOpen] = useState(false);
    const [editingAudio, setEditingAudio] = useState<AudiobookSummary | null>(null);
    const [inspectedAudioId, setInspectedAudioId] = useState<string | null>(null);
    const [translating, setTranslating] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [searchModalScope, setSearchModalScope] = useState<ModalSearchScope>('all');
    const [searchOptions, setSearchOptions] = useState<SearchOptions>(defaultSearchOptions);
    const [searchOutcome, setSearchOutcome] = useState<SearchOutcome>(createEmptyOutcome);
    const [searchLoading, setSearchLoading] = useState(false);
    const [settledQuery, setSettledQuery] = useState('');
    const [onlySelected, setOnlySelected] = useState(false);
    const [locationInfo, setLocationInfo] = useState<DataLocationInfo | null>(null);
    const [onboardingDismissed, setOnboardingDismissed] = useState(false);
    const [activeShelfId, setActiveShelfId] = useState<string | null>(null);

    const refreshLocation = useCallback(async () => {
        try {
            const info = await api.location();
            setLocationInfo(info);
        } catch {
            /* ignore transient location check error */
        }
    }, []);

    useEffect(() => {
        void refreshLocation();
    }, [refreshLocation]);

    const facets = useMemo(() => buildFacets(library.books), [library.books]);
    const sectionCount = facets.sections.length;
    const favoriteCount = library.books.filter((book) => Number(book.frontmatter['امتیاز']) > 0).length;
    const readCount = library.books.filter((book) => book.frontmatter['خوانده شده'] === true).length;
    const libraryBytes = library.books.reduce((sum, book) => sum + book.size, 0);

    const filteredByFacets = useMemo(() => applyFilters(library.books, filters), [library.books, filters]);
    const activeShelf = useMemo(
        () => (activeShelfId ? study.shelves.find((s) => s.id === activeShelfId) ?? null : null),
        [activeShelfId, study.shelves]
    );
    const visibleBooks = useMemo(() => {
        let base = filteredByFacets;
        if (activeShelf) {
            const set = new Set(activeShelf.books);
            base = base.filter((book) => set.has(book.filename));
        }
        if (filters.query.trim()) {
            return base.filter((book) => matchesQuery(book, filters.query));
        }
        return base;
    }, [filteredByFacets, activeShelf, filters.query]);

    const matchedSearchBooks = useMemo(() => {
        const raw = searchQuery.trim();
        if (!raw) return [];
        const base =
            onlySelected && selection.size
                ? library.books.filter((book) => selection.has(book.filename))
                : filters.inFiltered
                    ? filteredByFacets
                    : library.books;
        const parsed = parseQuery(raw, { ...searchOptions, mode: 'all' });
        if (!parsed.fields.length) {
            return base.filter((book) => matchesQuery(book, raw));
        }
        return base.filter((book) => {
            const meta = book.frontmatter;
            const rawMap = {
                title: String(meta['نام کتاب'] || book.filename),
                author: String(meta['نویسنده'] || ''),
                translator: String(meta['مترجم'] || ''),
                section: String(meta['بخش'] || ''),
                tag: Array.isArray(meta['برچسب ها']) ? meta['برچسب ها'].join(' ') : '',
                folder: book.filename.replace(/\/[^/]*$/, '')
            };
            for (const f of parsed.fields) {
                if (!normalizeTerm(f.value)) continue;
                const hit = matchesFolded(rawMap[f.field], f.value);
                if (f.negative ? hit : !hit) return false;
            }
            const positiveTerms = parsed.terms.filter((t) => !t.negative && t.text);
            if (!positiveTerms.length) return true;
            const rawHaystack = `${rawMap.title} ${rawMap.author} ${rawMap.translator} ${rawMap.section} ${rawMap.tag} ${rawMap.folder}`;
            return positiveTerms.every((t) => matchesFolded(rawHaystack, t.raw));
        });
    }, [searchQuery, searchOptions, onlySelected, selection, library.books, filters.inFiltered, filteredByFacets]);

    // The query only settles once typing pauses, so full-text search never reacts
    // to half-written words.
    useEffect(() => {
        if (searchQuery === settledQuery) return;
        const delay = searchQuery.trim() ? 260 : 0;
        const timer = setTimeout(() => setSettledQuery(searchQuery), delay);
        return () => clearTimeout(timer);
    }, [searchQuery, settledQuery]);

    useEffect(() => {
        setSelection((current) => {
            const valid = new Set(library.books.map((book) => book.filename));
            const next = new Set([...current].filter((filename) => valid.has(filename)));
            return next.size === current.size ? current : next;
        });
    }, [library.books]);

    useEffect(() => {
        if (!searchOpen || searchModalScope === 'books') {
            if (searchModalScope === 'books') {
                setSearchOutcome(createEmptyOutcome());
                setSearchLoading(false);
            }
            return;
        }
        const query = settledQuery.trim();
        if (searchQuery.trim() !== query) return;
        if (query.length < 2) {
            setSearchOutcome(createEmptyOutcome());
            setSearchLoading(false);
            return;
        }

        const options: SearchOptions =
            searchModalScope === 'toc' ? { ...searchOptions, headingsOnly: true } : { ...searchOptions, headingsOnly: false };
        const description = describeQuery(query, options);
        if (description.error) {
            setSearchOutcome({
                ...createEmptyOutcome(),
                error: description.error,
                terms: description.terms,
                fields: description.fields
            });
            setSearchLoading(false);
            return;
        }

        const candidates =
            onlySelected && selection.size
                ? library.books.filter((book) => selection.has(book.filename))
                : filters.inFiltered
                    ? applyFilters(library.books, filters)
                    : null;

        const controller = new AbortController();
        let cancelled = false;
        const collected = new Map<string, SearchBookResult>();
        let scanned = 0;
        let candidateCount = 0;
        let indexing: SearchIndexing | undefined;
        const started = performance.now();
        const totalBooks = library.books.length;

        const publish = (running: boolean) => {
            setSearchOutcome(
                summarize([...collected.values()], {
                    options,
                    scanned,
                    candidates: candidateCount,
                    totalBooks,
                    tookMs: performance.now() - started,
                    terms: description.terms,
                    fields: description.fields,
                    running,
                    indexing
                })
            );
        };

        setSearchLoading(true);
        setSearchOutcome({
            ...createEmptyOutcome(),
            terms: description.terms,
            fields: description.fields,
            running: true,
            totalBooks
        });

        // The server skips every book its content index rules out and streams
        // each hit as soon as it is found, so nothing is downloaded in bulk.
        void api
            .searchLibrary(
                {
                    query,
                    options,
                    filenames: candidates ? candidates.map((book) => book.filename) : undefined
                },
                (event) => {
                    if (cancelled) return;
                    if (event.type === 'meta') {
                        candidateCount = event.candidates;
                        indexing = event.indexing;
                        publish(true);
                    } else if (event.type === 'progress') {
                        scanned = event.scanned;
                        candidateCount = event.candidates;
                        setSearchOutcome((current) =>
                            current.scanned === scanned && current.candidates === candidateCount
                                ? current
                                : { ...current, scanned, candidates: candidateCount, tookMs: performance.now() - started }
                        );
                    } else if (event.type === 'results') {
                        scanned = event.scanned;
                        candidateCount = event.candidates;
                        for (const result of event.results) collected.set(result.filename, result);
                        publish(event.running);
                    } else if (event.type === 'done') {
                        scanned = event.scanned;
                        candidateCount = event.candidates;
                        indexing = event.indexing;
                        // The server checks unindexed books as well, so the result is complete.
                        publish(false);
                        setSearchLoading(false);
                    } else if (event.type === 'error') {
                        setSearchOutcome((current) => ({ ...current, error: event.error, running: false }));
                        setSearchLoading(false);
                    }
                },
                controller.signal
            )
            .catch((error) => {
                if (cancelled || controller.signal.aborted) return;
                setSearchOutcome((current) => ({
                    ...current,
                    error: error instanceof Error ? error.message : 'جست‌وجو انجام نشد.',
                    running: false
                }));
            })
            .finally(() => {
                if (cancelled) return;
                setSearchLoading(false);
            });

        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [searchOpen, searchModalScope, filters, settledQuery, searchQuery, searchOptions, onlySelected, selection, library.books]);

    const openBook = useCallback(
        async (
            book: BookSummary,
            initialQuery?: string,
            initialTarget?: ReaderTarget,
            initialHeadingIndex?: number,
            initialCompanionBook?: string | null
        ) => {
            try {
                // Fetch the reader bundle alongside the book, not after it.
                void loadReader().catch(() => {});
                const payload = await library.ensureContent(book);
                const canonicalName = payload.filename || book.filename;
                const matched = library.books.find((item) => item.filename === canonicalName);
                const fresh: BookSummary = matched
                    ? { ...matched, frontmatter: payload.frontmatter }
                    : {
                          ...book,
                          filename: canonicalName,
                          frontmatter: payload.frontmatter,
                          url: '/' + canonicalName.split('/').map(encodeURIComponent).join('/')
                      };
                study.migrateLegacyIfNeeded(canonicalName);
                setReader({
                    book: fresh,
                    content: payload.content,
                    revision: payload.revision,
                    initialQuery,
                    initialTarget,
                    initialHeadingIndex,
                    initialCompanionBook
                });
                if (payload.movedFrom && payload.movedFrom !== canonicalName) {
                    notify('کتاب به پوشهٔ جدید جابه‌جا شده بود؛ مسیر آن به‌روزرسانی شد.', 'info');
                }
                panels.closePanel('filter');
            } catch (error) {
                notify(error instanceof Error ? error.message : 'بارگذاری کتاب انجام نشد.', 'error');
            }
        },
        [library, notify, panels, study]
    );

    const openBookByFilename = useCallback(
        async (
            filename: string,
            pageNumber?: number,
            excerpt?: string,
            headingIndex?: number
        ) => {
            const target: ReaderTarget | undefined =
                typeof pageNumber === 'number' && Number.isFinite(pageNumber) && pageNumber > 0
                    ? {
                          pageIndex: Math.max(0, Math.floor(pageNumber) - 1),
                          matchIndex: 0,
                          context: excerpt ? excerpt.slice(0, 120) : undefined
                      }
                    : undefined;
            try {
                const existing = library.books.find((item) => item.filename === filename);
                if (existing) {
                    await openBook(existing, undefined, target, headingIndex);
                    return;
                }
                const payload = await api.content(filename);
                const canonicalName = payload.filename || filename;
                const fallbackBook: BookSummary = {
                    filename: canonicalName,
                    frontmatter: payload.frontmatter,
                    size: payload.content.length,
                    modifiedAt: new Date().toISOString(),
                    url: '/' + canonicalName.split('/').map(encodeURIComponent).join('/')
                };
                study.migrateLegacyIfNeeded(canonicalName);
                setReader({
                    book: fallbackBook,
                    content: payload.content,
                    revision: payload.revision,
                    initialTarget: target,
                    initialHeadingIndex: headingIndex
                });
                if (payload.movedFrom && payload.movedFrom !== canonicalName) {
                    notify('کتاب به پوشهٔ جدید جابه‌جا شده بود؛ مسیر آن به‌روزرسانی شد.', 'info');
                }
                void library.refresh();
            } catch (error) {
                if (error instanceof ApiError && error.status === 404) {
                    void library.refresh();
                }
                notify(error instanceof Error ? error.message : 'باز کردن کتاب انجام نشد.', 'error');
            }
        },
        [library, notify, openBook, study]
    );

    const handleAssistantLibraryChanged = useCallback(
        async (savedFiles: string[]) => {
            for (const file of savedFiles) {
                library.invalidateContent(file);
            }
            await library.refresh();
            const current = reader;
            if (current && savedFiles.includes(current.book.filename)) {
                try {
                    const payload = await api.content(current.book.filename);
                    setReader((state) =>
                        state && state.book.filename === current.book.filename
                            ? {
                                  ...state,
                                  content: payload.content,
                                  revision: payload.revision,
                                  book: { ...state.book, frontmatter: payload.frontmatter }
                              }
                            : state
                    );
                } catch {
                    // ignore reload error
                }
            }
        },
        [library, reader]
    );

    const jumpToResult = useCallback(
        (result: SearchBookResult, page: SearchPageHit, snippet?: SearchSnippet) => {
            const book = library.books.find((item) => item.filename === result.filename);
            if (!book) return;
            const target = snippet ?? page.snippets[0];
            const range = target?.ranges[0];
            // The reader highlights every occurrence on the page, while a hit is
            // counted only inside the searched blocks (headings, body or a
            // single footnote). Sending the surrounding text lets the reader
            // pick the mark that actually matches this hit.
            const context =
                target && range
                    ? target.text.slice(
                          Math.max(0, range.start - 48),
                          Math.min(target.text.length, range.end + 48)
                      )
                    : '';
            void openBook(book, target?.highlight || undefined, {
                pageIndex: page.pageIndex,
                matchIndex: target?.occurrence ?? 0,
                text: target && range ? target.text.slice(range.start, range.end) : '',
                context
            });
        },
        [library.books, openBook]
    );

    const openHit = useCallback<SearchHitOpener>(
        (result, page, snippet) => jumpToResult(result, page, snippet),
        [jumpToResult]
    );

    const openSearchBook = useCallback(
        (result: SearchBookResult) => {
            const page = result.pages[0];
            if (page) jumpToResult(result, page);
        },
        [jumpToResult]
    );

    const saveReaderMeta = useCallback(
        async (book: BookSummary, metadata: BookMetadata) => {
            const saved = await library.saveMetadata(book, metadata);
            setReader((current) =>
                current && current.book.filename === book.filename
                    ? { ...current, book: { ...current.book, frontmatter: saved } }
                    : current
            );
        },
        [library]
    );

    const saveReaderContent = useCallback(
        async (content: string) => {
            const current = reader;
            if (!current) throw new Error('کتابی برای ذخیره باز نیست.');
            const result = await api.saveContent(current.book.filename, content, current.revision);
            const savedContent = typeof result.content === 'string' ? result.content : content;
            library.invalidateContent(current.book.filename);
            setReader((state) =>
                state && state.book.filename === current.book.filename
                    ? {
                          ...state,
                          content: savedContent,
                          revision: result.revision,
                          book: { ...state.book, frontmatter: result.frontmatter }
                      }
                    : state
            );
            void library.refresh();
        },
        [reader, library]
    );

    const handleImagesEmbedded = useCallback(
        async (result: EmbedImagesResult) => {
            await handleAssistantLibraryChanged(result.updatedFiles);
        },
        [handleAssistantLibraryChanged]
    );

    const handleLibraryFolderChanged = useCallback(async () => {
        setReader(null);
        setEditing(null);
        setSelection(new Set());
        library.invalidateContent();
        await Promise.all([library.refresh(), refreshLocation()]);
    }, [library, refreshLocation]);

    const toggleRead = useCallback(
        async (book: BookSummary) => {
            const read = book.frontmatter['خوانده شده'] === true;
            try {
                await library.saveMetadata(book, { ...book.frontmatter, 'خوانده شده': !read });
                notify(read ? 'کتاب به خوانده‌نشده برگشت.' : 'کتاب خوانده‌شده علامت‌گذاری شد.');
            } catch (error) {
                notify(error instanceof Error ? error.message : 'ذخیرهٔ وضعیت انجام نشد.', 'error');
            }
        },
        [library, notify]
    );

    const saveEditedBook = useCallback(
        async (book: BookSummary, metadata: BookMetadata) => {
            const saved = await library.saveMetadata(book, metadata);
            setReader((current) =>
                current && current.book.filename === book.filename
                    ? { ...current, book: { ...current.book, frontmatter: saved } }
                    : current
            );
        },
        [library]
    );

    const openFilters = useCallback(() => panels.openPanel('filter'), [panels]);
    const applyFiltersPanel = useCallback(() => panels.closePanel('filter'), [panels]);
    const clearFilters = useCallback(() => setFilters({ ...emptyFilters }), []);

    const isBlocked = useCallback(
        () =>
            searchOpen ||
            Boolean(reader) ||
            addOpen ||
            addAudioOpen ||
            Boolean(editing) ||
            Boolean(editingAudio) ||
            Boolean(inspectedAudioId) ||
            audioPlayer.drawerOpen ||
            Boolean(document.querySelector('.modal-layer')),
        [searchOpen, reader, addOpen, addAudioOpen, editing, editingAudio, inspectedAudioId, audioPlayer.drawerOpen]
    );

    const hotkeys = useMemo(
        () => ({
            onSearch: () => setSearchOpen(true),
            onSearchPanel: () => setSearchOpen((open) => !open),
            onFilter: () => panels.togglePanel('filter'),
            onSettings: () => panels.togglePanel('settings'),
            onReport: () => panels.togglePanel('report'),
            onBatch: () => panels.togglePanel('batch'),
            onAssistant: () => panels.togglePanel('assistant'),
            onRefresh: () => {
                void library.refresh();
                notify('کتابخانه تازه‌سازی شد.', 'info');
            },
            isBlocked
        }),
        [panels, library, notify, isBlocked]
    );
    useHotkeys(hotkeys);

    const zIndexFor = (id: PanelId) => {
        const index = panels.order.indexOf(id);
        const base = 1200 + (index < 0 ? 0 : index * 10);
        return id === 'assistant' && reader ? base + 2500 : base;
    };

    const minimized = (Object.keys(PANEL_META) as PanelId[]).filter(
        (id) => id !== 'search' && panels.panels[id].open && panels.panels[id].minimized
    );

    const drawerAudiobook = useMemo(() => {
        if (inspectedAudioId) {
            return audioLib.audiobooks.find((item) => item.id === inspectedAudioId) ?? null;
        }
        if (audioPlayer.drawerOpen && audioPlayer.activeBook) {
            return audioPlayer.activeBook;
        }
        return null;
    }, [inspectedAudioId, audioLib.audiobooks, audioPlayer.drawerOpen, audioPlayer.activeBook]);

    const linkedReaderAudio = useMemo(() => {
        if (!reader) return null;
        return audioLib.audiobooks.find((item) => item.linkedBook === reader.book.filename) ?? null;
    }, [reader, audioLib.audiobooks]);

    return (
        <div className={audioPlayer.activeBook ? 'app app--has-player' : 'app'}>
            <span className="app__orb app__orb--1" aria-hidden="true" />
            <span className="app__orb app__orb--2" aria-hidden="true" />

            <TopBar
                theme={settings.theme}
                workspace={workspace}
                filterCount={activeFilterCount(filters)}
                audioCount={audioLib.audiobooks.length}
                notesCount={study.totals.totalItems}
                audioPlaying={audioPlayer.playing}
                loading={workspace === 'audio' ? audioLib.loading : workspace === 'notes' ? study.loading : library.loading}
                searchOpen={searchOpen}
                hasSearchQuery={Boolean(searchQuery.trim() || filters.query.trim())}
                onSearch={() => setSearchOpen(true)}
                onCycleTheme={settings.cycleTheme}
                onSwitchWorkspace={(mode) => {
                    setWorkspace(mode);
                    if (mode === 'audio' && audioLib.loading) void audioLib.refresh(false);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onFilter={openFilters}
                onSettings={() => panels.togglePanel('settings')}
                onReport={() => panels.togglePanel('report')}
                onBatch={() => panels.togglePanel('batch')}
                onBackups={() => panels.togglePanel('backups')}
                onAssistant={() => panels.togglePanel('assistant')}
                onAdd={() => setAddOpen(true)}
                onAddAudio={() => setAddAudioOpen(true)}
                onRefresh={() => {
                    if (workspace === 'audio') {
                        void audioLib.refresh(true);
                    } else if (workspace === 'notes') {
                        void study.refresh();
                    } else {
                        void library.refresh();
                    }
                }}
                onHome={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            />

            <main className="app__main">
                {workspace === 'audio' ? (
                    <AudioLibraryView
                        audiobooks={audioLib.audiobooks}
                        textBooks={library.books}
                        stats={audioLib.stats}
                        audioDir={audioLib.audioDir}
                        loading={audioLib.loading}
                        error={audioLib.error}
                        player={audioPlayer}
                        onAddAudio={() => setAddAudioOpen(true)}
                        onRescan={() => void audioLib.refresh(true)}
                        onInspect={(book) => setInspectedAudioId(book.id)}
                        onEdit={(book) => setEditingAudio(book)}
                        onToggleFinished={(book) => {
                            void audioLib
                                .saveMeta(book.id, { finished: !book.finished })
                                .then(() =>
                                    notify(
                                        book.finished
                                            ? 'کتاب صوتی به شنیده‌نشده برگشت.'
                                            : 'کتاب صوتی شنیده‌شده علامت‌گذاری شد.'
                                    )
                                )
                                .catch((err) =>
                                    notify(
                                        err instanceof Error ? err.message : 'ذخیرهٔ وضعیت انجام نشد.',
                                        'error'
                                    )
                                );
                        }}
                        onOpenLinkedBook={(filename) => void openBookByFilename(filename)}
                        onLinkBook={async (audioId, filename) => {
                            try {
                                await audioLib.saveMeta(audioId, { linkedBook: filename });
                                notify('اتصال هوشمند کتاب صوتی و متنی انجام شد.', 'success');
                            } catch (err) {
                                notify(err instanceof Error ? err.message : 'اتصال انجام نشد.', 'error');
                            }
                        }}
                    />
                ) : workspace === 'notes' ? (
                    <NotesLibraryView
                        records={study.records}
                        books={library.books}
                        totals={study.totals}
                        loading={study.loading}
                        onOpenBook={(filename, pageIndex, quote) =>
                            void openBookByFilename(
                                filename,
                                typeof pageIndex === 'number' ? pageIndex + 1 : undefined,
                                quote
                            )
                        }
                        onUpdateHighlight={study.updateHighlight}
                        onDeleteHighlight={study.deleteHighlight}
                        onDeleteBookmark={study.deleteBookmark}
                        notify={notify}
                    />
                ) : (
                    <>
                        <Hero
                            total={library.books.length}
                            sections={sectionCount}
                            favorites={favoriteCount}
                            read={readCount}
                            loading={library.loading}
                        />

                        {library.error ? (
                            <div className="error-banner" role="alert">
                                <Icon name="alert" size={18} />
                                <span>{library.error}</span>
                                <button type="button" onClick={() => void library.refresh()}>
                                    تلاش دوباره
                                </button>
                            </div>
                        ) : null}

                        <LibraryView
                            books={visibleBooks}
                            allBooks={library.books}
                            totalBooks={library.books.length}
                            filters={filters}
                            loading={library.loading}
                            selection={selection}
                            searchOutcome={searchOutcome}
                            searchLoading={searchLoading}
                            searchActive={false}
                            studyRecords={study.records}
                            audiobooks={audioLib.audiobooks}
                            activeAudioId={audioPlayer.activeBook?.id ?? null}
                            audioPlaying={audioPlayer.playing}
                            shelves={study.shelves}
                            activeShelfId={activeShelfId}
                            onSelectShelf={setActiveShelfId}
                            onCreateShelf={async (name, color) => {
                                const shelf = await study.createShelf(name, color);
                                notify(`قفسهٔ «${shelf.name}» ساخته شد.`, 'success');
                            }}
                            onUpdateShelf={async (id, patch) => {
                                await study.updateShelf(id, patch);
                                notify('قفسه به‌روزرسانی شد.', 'success');
                            }}
                            onDeleteShelf={async (id) => {
                                await study.deleteShelf(id);
                                notify('قفسه حذف شد.', 'info');
                            }}
                            onToggleBookShelf={async (shelfId, filename) => {
                                await study.toggleBookShelf(shelfId, filename);
                            }}
                            onPlayAudio={(ab) => {
                                if (audioPlayer.activeBook?.id === ab.id) audioPlayer.togglePlay();
                                else audioPlayer.playBook(ab);
                            }}
                            onOpen={(book) => void openBook(book)}
                            onEdit={setEditing}
                            onToggleRead={(book) => void toggleRead(book)}
                            onSelectionChange={setSelection}
                            onOpenHit={openHit}
                            onOpenSearchBook={openSearchBook}
                            onOpenFilters={openFilters}
                            onFiltersChange={setFilters}
                            onClearFilters={clearFilters}
                            onAdd={() => setAddOpen(true)}
                            onBatch={() => panels.openPanel('batch')}
                        />
                    </>
                )}
            </main>

            <Footer
                onReport={() => panels.openPanel('report')}
                onBatch={() => panels.openPanel('batch')}
                onBackups={() => panels.openPanel('backups')}
                onTop={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            />

            {panels.panels.filter.open && !panels.panels.filter.minimized ? (
                <FloatingPanel
                    {...PANEL_META.filter}
                    layout={panels.panels.filter.layout}
                    zIndex={zIndexFor('filter')}
                    focused={panels.topPanel === 'filter'}
                    onFocus={() => panels.focusPanel('filter')}
                    onClose={() => panels.closePanel('filter')}
                    onMinimize={() => panels.minimizePanel('filter')}
                    onToggleMaximize={() => panels.toggleMaximize('filter')}
                    onLayoutChange={(layout) => panels.updateLayout('filter', layout)}
                >
                    <FilterPanel
                        filters={filters}
                        facets={facets}
                        matchCount={filteredByFacets.length}
                        onChange={setFilters}
                        onApply={applyFiltersPanel}
                    />
                </FloatingPanel>
            ) : null}

            {searchOpen ? <GlobalSearchModal
                open={searchOpen}
                query={searchQuery}
                scope={searchModalScope}
                inFiltered={filters.inFiltered}
                onlySelected={onlySelected}
                selectionCount={selection.size}
                options={searchOptions}
                outcome={searchOutcome}
                loading={searchLoading}
                matchedBooks={matchedSearchBooks}
                facets={facets}
                onClose={() => setSearchOpen(false)}
                onQuery={setSearchQuery}
                onScope={setSearchModalScope}
                onInFiltered={(inFiltered) => setFilters((current) => ({ ...current, inFiltered }))}
                onOnlySelected={setOnlySelected}
                onOptions={setSearchOptions}
                onOpenBookSummary={(book) => void openBook(book)}
                onOpenHit={openHit}
                onOpenSearchBook={openSearchBook}
                onOpenFilters={openFilters}
                onApplyToShelf={(q) => {
                    setWorkspace('books');
                    setFilters((current) => ({ ...current, query: q, scope: 'books' }));
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onSelectBooks={(filenames) => setSelection(new Set(filenames))}
                notify={notify}
            /> : null}

            {panels.panels.settings.open && !panels.panels.settings.minimized ? (
                <FloatingPanel
                    {...PANEL_META.settings}
                    layout={panels.panels.settings.layout}
                    zIndex={zIndexFor('settings')}
                    focused={panels.topPanel === 'settings'}
                    onFocus={() => panels.focusPanel('settings')}
                    onClose={() => panels.closePanel('settings')}
                    onMinimize={() => panels.minimizePanel('settings')}
                    onToggleMaximize={() => panels.toggleMaximize('settings')}
                    onLayoutChange={(layout) => panels.updateLayout('settings', layout)}
                >
                    <SettingsPanel
                        theme={settings.theme}
                        font={settings.font}
                        zoom={settings.zoom}
                        cornerRadius={settings.cornerRadius}
                        bilingual={settings.bilingual}
                        libraryDir={library.libraryDir}
                        folders={library.folders}
                        bookCount={library.books.length}
                        libraryBytes={libraryBytes}
                        embedImages={settings.embedImages}
                        onTheme={settings.setTheme}
                        onFont={settings.setFont}
                        onZoom={settings.setZoom}
                        onCornerRadius={settings.setCornerRadius}
                        onBilingual={settings.setBilingual}
                        onResetBilingual={settings.resetBilingual}
                        onEmbedImages={settings.setEmbedImages}
                        onImagesEmbedded={handleImagesEmbedded}
                        onAddBook={() => setAddOpen(true)}
                        onCreateFolder={library.createFolder}
                        onLibraryFolderChanged={handleLibraryFolderChanged}
                        notify={notify}
                    />
                </FloatingPanel>
            ) : null}

            {panels.panels.report.open && !panels.panels.report.minimized ? (
                <FloatingPanel
                    {...PANEL_META.report}
                    layout={panels.panels.report.layout}
                    zIndex={zIndexFor('report')}
                    focused={panels.topPanel === 'report'}
                    onFocus={() => panels.focusPanel('report')}
                    onClose={() => panels.closePanel('report')}
                    onMinimize={() => panels.minimizePanel('report')}
                    onToggleMaximize={() => panels.toggleMaximize('report')}
                    onLayoutChange={(layout) => panels.updateLayout('report', layout)}
                >
                    <ReportPanel notify={notify} />
                </FloatingPanel>
            ) : null}

            {panels.panels.batch.open && !panels.panels.batch.minimized ? (
                <FloatingPanel
                    {...PANEL_META.batch}
                    layout={panels.panels.batch.layout}
                    zIndex={zIndexFor('batch')}
                    focused={panels.topPanel === 'batch'}
                    onFocus={() => panels.focusPanel('batch')}
                    onClose={() => panels.closePanel('batch')}
                    onMinimize={() => panels.minimizePanel('batch')}
                    onToggleMaximize={() => panels.toggleMaximize('batch')}
                    onLayoutChange={(layout) => panels.updateLayout('batch', layout)}
                >
                    <BatchPanel
                        books={visibleBooks}
                        selection={selection}
                        onSelectionChange={setSelection}
                        notify={notify}
                        onApplied={library.refresh}
                    />
                </FloatingPanel>
            ) : null}

            {panels.panels.backups.open && !panels.panels.backups.minimized ? (
                <FloatingPanel
                    {...PANEL_META.backups}
                    layout={panels.panels.backups.layout}
                    zIndex={zIndexFor('backups')}
                    focused={panels.topPanel === 'backups'}
                    onFocus={() => panels.focusPanel('backups')}
                    onClose={() => panels.closePanel('backups')}
                    onMinimize={() => panels.minimizePanel('backups')}
                    onToggleMaximize={() => panels.toggleMaximize('backups')}
                    onLayoutChange={(layout) => panels.updateLayout('backups', layout)}
                >
                    <BackupsPanel notify={notify} onRestored={library.refresh} />
                </FloatingPanel>
            ) : null}

            {panels.panels.assistant.open && !panels.panels.assistant.minimized ? (
                <FloatingPanel
                    {...PANEL_META.assistant}
                    layout={panels.panels.assistant.layout}
                    zIndex={zIndexFor('assistant')}
                    focused={panels.topPanel === 'assistant'}
                    onFocus={() => panels.focusPanel('assistant')}
                    onClose={() => panels.closePanel('assistant')}
                    onMinimize={() => panels.minimizePanel('assistant')}
                    onToggleMaximize={() => panels.toggleMaximize('assistant')}
                    onLayoutChange={(layout) => panels.updateLayout('assistant', layout)}
                >
                    <AssistantPanel
                        books={library.books}
                        readerBook={reader?.book ?? null}
                        onOpenBook={(book) => void openBook(book)}
                        onOpenBookByFilename={(filename, pageNumber, excerpt) =>
                            void openBookByFilename(filename, pageNumber, excerpt)
                        }
                        onLibraryChanged={handleAssistantLibraryChanged}
                        notify={notify}
                    />
                </FloatingPanel>
            ) : null}

            {minimized.length ? (
                <div className="panel-tray" role="toolbar" aria-label="پنل‌های کوچک‌شده">
                    {minimized.map((id) => (
                        <div key={id} className="tray-item">
                            <button type="button" className="tray-item__restore" onClick={() => panels.restorePanel(id)}>
                                <Icon name={PANEL_META[id].icon} size={15} />
                                <span>{PANEL_META[id].title}</span>
                            </button>
                            <button
                                type="button"
                                className="tray-item__close"
                                onClick={() => panels.closePanel(id)}
                                aria-label={`بستن ${PANEL_META[id].title}`}
                            >
                                ×
                            </button>
                        </div>
                    ))}
                </div>
            ) : null}

            {addOpen ? <AddBookDialog
                open={addOpen}
                folders={library.folders}
                embedImages={settings.embedImages}
                onClose={() => setAddOpen(false)}
                onAddBook={library.addBook}
                onCreateFolder={library.createFolder}
                notify={notify}
            /> : null}

            {editing ? <EditBookDialog
                book={editing}
                onClose={() => setEditing(null)}
                onSave={saveEditedBook}
                notify={notify}
            /> : null}

            {reader ? (
                <Reader
                    key={`${reader.book.filename}-${reader.initialQuery || ''}-${reader.initialTarget?.pageIndex ?? ''}-${reader.initialTarget?.matchIndex ?? ''}-${reader.initialHeadingIndex ?? ''}-${reader.initialCompanionBook ?? ''}`}
                    book={reader.book}
                    content={reader.content}
                    initialQuery={reader.initialQuery}
                    initialTarget={reader.initialTarget}
                    initialHeadingIndex={reader.initialHeadingIndex}
                    initialCompanionBook={reader.initialCompanionBook}
                    libraryBooks={library.books}
                    readerFontSize={settings.readerFontSize}
                    onReaderFontSizeChange={settings.setReaderFontSize}
                    studyRecord={study.getRecord(reader.book.filename)}
                    onSavePosition={(pos, immediate) =>
                        study.savePosition(reader.book.filename, pos, immediate)
                    }
                    onAddBookmark={(payload) => study.addBookmark(reader.book.filename, payload)}
                    onDeleteBookmark={(id) => study.deleteBookmark(reader.book.filename, id)}
                    onAddHighlight={(payload) => study.addHighlight(reader.book.filename, payload)}
                    onUpdateHighlight={(id, patch) =>
                        study.updateHighlight(reader.book.filename, id, patch)
                    }
                    onDeleteHighlight={(id) => study.deleteHighlight(reader.book.filename, id)}
                    onOpenNotesView={() => {
                        setWorkspace('notes');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    bilingualDisplay={settings.bilingual.display}
                    onBilingualDisplay={(display) =>
                        settings.setBilingual({ ...settings.bilingual, display })
                    }
                    onClose={() => setReader(null)}
                    onSaveMeta={saveReaderMeta}
                    onSaveContent={saveReaderContent}
                    onEdit={() => setEditing(reader.book)}
                    onTranslate={() => setTranslating(true)}
                    onAssistant={() => panels.openPanel('assistant')}
                    hasLinkedAudio={Boolean(linkedReaderAudio)}
                    linkedAudio={linkedReaderAudio}
                    isAudioPlaying={
                        Boolean(linkedReaderAudio) &&
                        audioPlayer.activeBook?.id === linkedReaderAudio?.id &&
                        audioPlayer.playing
                    }
                    audioTrackIndex={
                        linkedReaderAudio && audioPlayer.activeBook?.id === linkedReaderAudio.id
                            ? audioPlayer.trackIndex
                            : linkedReaderAudio?.progress.trackIndex ?? 0
                    }
                    audioCurrentTime={
                        linkedReaderAudio && audioPlayer.activeBook?.id === linkedReaderAudio.id
                            ? audioPlayer.currentTime
                            : linkedReaderAudio?.progress.currentTime ?? 0
                    }
                    audioDuration={
                        linkedReaderAudio && audioPlayer.activeBook?.id === linkedReaderAudio.id
                            ? audioPlayer.duration
                            : linkedReaderAudio?.tracks[linkedReaderAudio.progress.trackIndex]?.duration ?? 0
                    }
                    onToggleLinkedAudio={() => {
                        if (!linkedReaderAudio) return;
                        if (audioPlayer.activeBook?.id === linkedReaderAudio.id) {
                            audioPlayer.togglePlay();
                        } else {
                            audioPlayer.playBook(linkedReaderAudio);
                        }
                    }}
                    onAudioSeekBy={(delta) => {
                        if (!linkedReaderAudio) return;
                        if (audioPlayer.activeBook?.id !== linkedReaderAudio.id) {
                            audioPlayer.playBook(linkedReaderAudio);
                        }
                        audioPlayer.skipBy(delta);
                    }}
                    onOpenLinkedAudio={() => {
                        if (!linkedReaderAudio) return;
                        setInspectedAudioId(linkedReaderAudio.id);
                    }}
                    notify={notify}
                />
            ) : null}

            {addAudioOpen ? <AddAudiobookDialog
                open={addAudioOpen}
                folders={audioLib.folders}
                onClose={() => setAddAudioOpen(false)}
                onUploaded={() => audioLib.refresh(false)}
                notify={notify}
            /> : null}

            {editingAudio ? <EditAudiobookDialog
                audiobook={editingAudio}
                textBooks={library.books}
                onClose={() => setEditingAudio(null)}
                onSave={audioLib.saveMeta}
                notify={notify}
            /> : null}

            {drawerAudiobook ? <AudioPlayerDrawer
                audiobook={drawerAudiobook}
                allAudiobooks={audioLib.audiobooks}
                open={Boolean(drawerAudiobook)}
                player={audioPlayer}
                onClose={() => {
                    setInspectedAudioId(null);
                    audioPlayer.setDrawerOpen(false);
                }}
                onEdit={(book) => setEditingAudio(book)}
                onDelete={async (id) => {
                    await audioLib.removeBook(id);
                    notify('کتاب صوتی حذف شد.', 'info');
                }}
                onSaveMeta={audioLib.saveMeta}
                onOpenLinkedBook={(filename, headingIndex) =>
                    void openBookByFilename(filename, undefined, undefined, headingIndex)
                }
            /> : null}

            <AudioMiniPlayer
                player={audioPlayer}
                onOpenLinkedBook={(filename) => void openBookByFilename(filename)}
            />

            {translating && reader ? <TranslateDialog
                open={translating && Boolean(reader)}
                book={reader?.book ?? null}
                notify={notify}
                onClose={() => setTranslating(false)}
                onTranslated={async (job) => {
                    const current = reader;
                    if (!current || job.filename !== current.book.filename) return;
                    library.invalidateContent(job.filename);
                    try {
                        const payload = await library.ensureContent(current.book);
                        setReader((state) =>
                            state && state.book.filename === job.filename
                                ? { ...state, content: payload.content, revision: payload.revision }
                                : state
                        );
                        void library.refresh();
                        if (job.status === 'done') {
                            notify('ترجمهٔ کتاب کامل شد؛ نسخهٔ ترجمه‌شده نمایش داده شد.', 'success');
                        }
                    } catch {
                        notify('کتاب ترجمه شد اما بازخوانی متن انجام نشد؛ دوباره باز کنید.', 'error');
                    }
                }}
            /> : null}

            <LibraryOnboardingModal
                open={Boolean(locationInfo && !locationInfo.configured && !onboardingDismissed)}
                locationInfo={locationInfo}
                currentBooksCount={library.books.length}
                onCompleted={async (res) => {
                    setOnboardingDismissed(true);
                    if (res.switched) {
                        await handleLibraryFolderChanged();
                    } else {
                        await refreshLocation();
                    }
                }}
                onDismiss={() => setOnboardingDismissed(true)}
                notify={notify}
            />

            <ToastStack toasts={toasts} onDismiss={removeToast} />
        </div>
    );
}
