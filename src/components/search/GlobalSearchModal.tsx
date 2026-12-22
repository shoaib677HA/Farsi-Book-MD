import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode
} from 'react';
import type { Facets } from '../../lib/filters';
import { cn, faNumber } from '../../lib/format';
import { defaultSearchOptions } from '../../lib/search';
import type {
    BookSummary,
    SearchBookResult,
    SearchHitOpener,
    SearchOptions,
    SearchOutcome,
    SearchPageHit,
    SearchScope,
    SearchSnippet,
    SearchSnippetKind
} from '../../types';
import { Icon, type IconName } from '../icons';

export type ModalSearchScope = 'all' | SearchScope;

interface SavedSearch {
    id: string;
    query: string;
    scope: ModalSearchScope;
    options: SearchOptions;
    createdAt: number;
}

interface RecentSearch {
    query: string;
    scope: ModalSearchScope;
    at: number;
}

interface GlobalSearchModalProps {
    open: boolean;
    query: string;
    scope: ModalSearchScope;
    inFiltered: boolean;
    onlySelected: boolean;
    selectionCount: number;
    options: SearchOptions;
    outcome: SearchOutcome;
    loading: boolean;
    matchedBooks: BookSummary[];
    facets: Facets;
    onClose: () => void;
    onQuery: (value: string) => void;
    onScope: (value: ModalSearchScope) => void;
    onInFiltered: (value: boolean) => void;
    onOnlySelected: (value: boolean) => void;
    onOptions: (options: SearchOptions) => void;
    onOpenBookSummary: (book: BookSummary) => void;
    onOpenHit: SearchHitOpener;
    onOpenSearchBook: (result: SearchBookResult) => void;
    onOpenFilters: () => void;
    onApplyToShelf: (query: string) => void;
    onSelectBooks: (filenames: string[]) => void;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

const RECENT_KEY = 'mdlib:search:recent:v2';
const SAVED_KEY = 'mdlib:search:saved:v2';
const MAX_RECENT = 10;
const MAX_BOOKS_IN_ALL = 6;
const MAX_VISIBLE_SNIPPETS = 3;
const MAX_VISIBLE_PAGES = 6;
const AUTO_EXPANDED_BOOKS = 3;

const SCOPE_OPTIONS: { value: ModalSearchScope; label: string; icon: IconName }[] = [
    { value: 'all', label: 'همه', icon: 'search' },
    { value: 'books', label: 'کتاب‌ها', icon: 'books' },
    { value: 'content', label: 'متن و صفحات', icon: 'file' },
    { value: 'toc', label: 'فهرست مطالب', icon: 'list' }
];

const MODE_OPTIONS: { value: SearchOptions['mode']; label: string }[] = [
    { value: 'phrase', label: 'عبارت دقیق' },
    { value: 'all', label: 'همهٔ واژه‌ها' },
    { value: 'any', label: 'هر واژه' },
    { value: 'regex', label: 'الگوی منظم' }
];

const SORT_OPTIONS: { value: SearchOptions['sort']; label: string }[] = [
    { value: 'relevance', label: 'مرتبط‌ترین' },
    { value: 'matches', label: 'بیشترین مورد' },
    { value: 'title', label: 'عنوان' }
];

const GROUP_OPTIONS: { value: 'section' | 'folder' | 'book'; label: string }[] = [
    { value: 'section', label: 'بخش' },
    { value: 'folder', label: 'پوشه' },
    { value: 'book', label: 'کتاب' }
];

const KIND_OPTIONS: { value: 'all' | SearchSnippetKind; label: string }[] = [
    { value: 'all', label: 'همه' },
    { value: 'text', label: 'متن' },
    { value: 'heading', label: 'عنوان' },
    { value: 'footnote', label: 'پاورقی' }
];

const KIND_LABEL: Record<SearchSnippetKind, string> = {
    text: 'متن',
    heading: 'عنوان',
    footnote: 'پاورقی'
};

const FIELD_TITLES: Record<SearchOutcome['fields'][number]['field'], string> = {
    title: 'نام',
    author: 'نویسنده',
    translator: 'مترجم',
    section: 'موضوع',
    tag: 'برچسب',
    folder: 'پوشه'
};

const FIELD_SHORTCUTS: { prefix: string; label: string; facetKey: keyof Facets }[] = [
    { prefix: 'نویسنده:', label: 'نویسنده', facetKey: 'authors' },
    { prefix: 'موضوع:', label: 'موضوع', facetKey: 'sections' },
    { prefix: 'برچسب:', label: 'برچسب', facetKey: 'tags' },
    { prefix: 'پوشه:', label: 'پوشه', facetKey: 'folders' }
];

const SYNTAX_HELP = [
    { token: '"عبارت"', desc: 'ترتیب دقیق واژه‌ها' },
    { token: '-واژه', desc: 'حذف از نتیجه' },
    { token: 'واژه*', desc: 'شروع واژه' },
    { token: 'الف | ب', desc: 'هر یک از دو واژه' }
];

function readStorage<T>(key: string, fallback: T): T {
    try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
}

function writeStorage<T>(key: string, value: T): void {
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // ignore quota errors
    }
}

function downloadBlob(filename: string, content: string, type: string) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
}

function csvCell(value: string): string {
    return `"${String(value).replace(/"/g, '""')}"`;
}

function SnippetText({ text, ranges }: { text: string; ranges: SearchSnippet['ranges'] }) {
    const parts: ReactNode[] = [];
    let cursor = 0;
    ranges.forEach((range, index) => {
        if (range.start > cursor) parts.push(text.slice(cursor, range.start));
        parts.push(<mark key={index}>{text.slice(range.start, range.end)}</mark>);
        cursor = range.end;
    });
    if (cursor < text.length) parts.push(text.slice(cursor));
    return <>{parts}</>;
}

function scopeLabel(scope: ModalSearchScope): string {
    return SCOPE_OPTIONS.find((item) => item.value === scope)?.label ?? 'همه';
}

function normalizeLite(value: string): string {
    return String(value || '')
        .toLocaleLowerCase('fa')
        .replace(/[\u064B-\u0652\u0640]/g, '')
        .replace(/\u200c/g, ' ')
        .replace(/[يی]/g, 'ی')
        .replace(/[كک]/g, 'ک')
        .trim();
}

export function GlobalSearchModal({
    open,
    query,
    scope,
    inFiltered,
    onlySelected,
    selectionCount,
    options,
    outcome,
    loading,
    matchedBooks,
    facets,
    onClose,
    onQuery,
    onScope,
    onInFiltered,
    onOnlySelected,
    onOptions,
    onOpenBookSummary,
    onOpenHit,
    onOpenSearchBook,
    onOpenFilters,
    onApplyToShelf,
    onSelectBooks,
    notify
}: GlobalSearchModalProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);

    const [optionsOpen, setOptionsOpen] = useState(false);
    const [groupBy, setGroupBy] = useState<'section' | 'folder' | 'book'>('section');
    const [kindFilter, setKindFilter] = useState<'all' | SearchSnippetKind>('all');
    const [resultFilter, setResultFilter] = useState('');
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
    const [expandedBooksOverride, setExpandedBooksOverride] = useState<Map<string, boolean>>(new Map());
    const [bulkMode, setBulkMode] = useState<'auto' | 'all' | 'none'>('auto');
    const [expandedPages, setExpandedPages] = useState<Set<string>>(new Set());
    const [expandedBookPages, setExpandedBookPages] = useState<Set<string>>(new Set());
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [recent, setRecent] = useState<RecentSearch[]>(() => readStorage<RecentSearch[]>(RECENT_KEY, []));
    const [saved, setSaved] = useState<SavedSearch[]>(() => readStorage<SavedSearch[]>(SAVED_KEY, []));
    const [showAllBooks, setShowAllBooks] = useState(false);

    // Focus input immediately on open and lock body scroll
    useEffect(() => {
        if (!open) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const timer = window.setTimeout(() => {
            inputRef.current?.focus();
            inputRef.current?.select();
        }, 20);
        return () => {
            window.clearTimeout(timer);
            document.body.style.overflow = prevOverflow;
        };
    }, [open]);

    // Reset per-query expansion state when query changes
    useEffect(() => {
        setCollapsedGroups(new Set());
        setExpandedBooksOverride(new Map());
        setBulkMode('auto');
        setExpandedPages(new Set());
        setExpandedBookPages(new Set());
        setShowAllBooks(false);
    }, [query]);

    // Persist history when a search finishes with a valid query
    const commitRecent = useCallback((text: string, targetScope: ModalSearchScope) => {
        const clean = text.trim();
        if (clean.length < 2) return;
        setRecent((current) => {
            const filtered = current.filter(
                (item) => !(item.query === clean && item.scope === targetScope)
            );
            const next = [{ query: clean, scope: targetScope, at: Date.now() }, ...filtered].slice(0, MAX_RECENT);
            writeStorage(RECENT_KEY, next);
            return next;
        });
    }, []);

    useEffect(() => {
        if (!open || loading) return;
        if (query.trim().length < 2) return;
        if (outcome.error) return;
        if (scope === 'books' && matchedBooks.length === 0) return;
        if (scope !== 'books' && !outcome.running && (outcome.results.length > 0 || matchedBooks.length > 0)) {
            const timer = window.setTimeout(() => commitRecent(query, scope), 900);
            return () => window.clearTimeout(timer);
        }
    }, [open, loading, query, scope, outcome.error, outcome.running, outcome.results.length, matchedBooks.length, commitRecent]);

    // Close on Escape
    useEffect(() => {
        if (!open) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [open, onClose]);

    const activeOptionsCount = useMemo(
        () =>
            (options.mode !== defaultSearchOptions.mode ? 1 : 0) +
            (options.fuzzy > 0 ? 1 : 0) +
            (options.wholeWord ? 1 : 0) +
            (options.caseSensitive ? 1 : 0) +
            (!options.includeHeadings ? 1 : 0) +
            (!options.includeFootnotes ? 1 : 0) +
            (options.sort !== defaultSearchOptions.sort ? 1 : 0) +
            (inFiltered ? 1 : 0) +
            (onlySelected && selectionCount > 0 ? 1 : 0),
        [options, inFiltered, onlySelected, selectionCount]
    );

    const isSaved = useMemo(
        () => saved.some((item) => item.query.trim() === query.trim() && item.scope === scope),
        [saved, query, scope]
    );

    const toggleSaveCurrent = () => {
        const clean = query.trim();
        if (clean.length < 2) return;
        setSaved((current) => {
            const exists = current.find((item) => item.query === clean && item.scope === scope);
            let next: SavedSearch[];
            if (exists) {
                next = current.filter((item) => item.id !== exists.id);
                notify('از جست‌وجوهای ذخیره‌شده حذف شد.', 'info');
            } else {
                next = [
                    {
                        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        query: clean,
                        scope,
                        options: { ...options },
                        createdAt: Date.now()
                    },
                    ...current
                ].slice(0, 16);
                notify('جست‌وجو ذخیره شد.', 'success');
            }
            writeStorage(SAVED_KEY, next);
            return next;
        });
    };

    const removeSaved = (id: string) => {
        setSaved((current) => {
            const next = current.filter((item) => item.id !== id);
            writeStorage(SAVED_KEY, next);
            return next;
        });
    };

    const removeRecent = (item: RecentSearch) => {
        setRecent((current) => {
            const next = current.filter((entry) => !(entry.query === item.query && entry.scope === item.scope));
            writeStorage(RECENT_KEY, next);
            return next;
        });
    };

    const clearRecent = () => {
        setRecent([]);
        writeStorage(RECENT_KEY, []);
    };

    // Detect if the user is typing a field prefix like نویسنده:سع
    const fieldSuggestion = useMemo(() => {
        const match = query.match(/(?:^|\s)(نویسنده|مولف|موضوع|بخش|برچسب|تگ|پوشه|قفسه):([^\s"]*)$/);
        if (!match) return null;
        const rawKey = match[1];
        const partial = normalizeLite(match[2] || '');
        let facetKey: keyof Facets = 'authors';
        let canonical = 'نویسنده:';
        if (rawKey === 'موضوع' || rawKey === 'بخش') {
            facetKey = 'sections';
            canonical = 'موضوع:';
        } else if (rawKey === 'برچسب' || rawKey === 'تگ') {
            facetKey = 'tags';
            canonical = 'برچسب:';
        } else if (rawKey === 'پوشه' || rawKey === 'قفسه') {
            facetKey = 'folders';
            canonical = 'پوشه:';
        }
        const items = facets[facetKey]
            .filter((item) => item.value && (!partial || normalizeLite(item.value).includes(partial)))
            .slice(0, 8);
        if (!items.length) return null;
        return { rawPrefix: `${rawKey}:${match[2] || ''}`, canonical, items };
    }, [query, facets]);

    const applyFieldSuggestion = (rawPrefix: string, canonical: string, value: string) => {
        const formatted = value.includes(' ') ? `${canonical}"${value}" ` : `${canonical}${value} `;
        const idx = query.lastIndexOf(rawPrefix);
        if (idx >= 0) {
            onQuery(query.slice(0, idx) + formatted + query.slice(idx + rawPrefix.length).trimStart());
        } else {
            onQuery(`${query.trim()} ${formatted}`.trim() + ' ');
        }
        inputRef.current?.focus();
    };

    const insertToken = (token: string) => {
        const trimmed = query.trimEnd();
        const next = trimmed ? `${trimmed} ${token}` : token;
        onQuery(next);
        inputRef.current?.focus();
    };

    // Client-side narrow filter inside full-text results + snippet kind filter
    const filteredResults = useMemo<SearchBookResult[]>(() => {
        const needle = normalizeLite(resultFilter);
        const list: SearchBookResult[] = [];
        for (const result of outcome.results) {
            const bookMatchesNeedle =
                !needle ||
                normalizeLite(result.title).includes(needle) ||
                normalizeLite(result.author).includes(needle) ||
                normalizeLite(result.section).includes(needle) ||
                normalizeLite(result.folder).includes(needle);

            const pages: SearchPageHit[] = [];
            for (const page of result.pages) {
                const snippets = page.snippets.filter((snippet) => {
                    if (kindFilter !== 'all' && snippet.kind !== kindFilter) return false;
                    if (needle && !bookMatchesNeedle) {
                        return (
                            normalizeLite(snippet.text).includes(needle) ||
                            normalizeLite(page.heading).includes(needle) ||
                            normalizeLite(page.pageLabel).includes(needle)
                        );
                    }
                    return true;
                });
                if (snippets.length) {
                    pages.push({ ...page, snippets });
                } else if (kindFilter === 'all' && bookMatchesNeedle) {
                    pages.push(page);
                }
            }
            if (!pages.length) continue;
            list.push({
                ...result,
                pages,
                pagesCount: pages.length,
                matches:
                    kindFilter === 'all' && !needle
                        ? result.matches
                        : pages.reduce((sum, p) => sum + p.snippets.length, 0)
            });
        }
        return list;
    }, [outcome.results, kindFilter, resultFilter]);

    const groups = useMemo(() => {
        if (groupBy === 'book') {
            return filteredResults.map((result) => ({
                key: result.filename,
                label: result.title,
                results: [result],
                matches: result.matches,
                pages: result.pagesCount
            }));
        }
        const buckets = new Map<string, SearchBookResult[]>();
        for (const result of filteredResults) {
            const key = groupBy === 'section' ? result.section || 'بدون موضوع' : result.folder || 'قفسهٔ اصلی';
            const list = buckets.get(key);
            if (list) list.push(result);
            else buckets.set(key, [result]);
        }
        return [...buckets.entries()]
            .map(([label, results]) => ({
                key: label,
                label,
                results,
                matches: results.reduce((sum, r) => sum + r.matches, 0),
                pages: results.reduce((sum, r) => sum + r.pagesCount, 0)
            }))
            .sort((a, b) => b.matches - a.matches || a.label.localeCompare(b.label, 'fa'));
    }, [filteredResults, groupBy]);

    const isBookCollapsed = useCallback(
        (filename: string, index: number) => {
            const override = expandedBooksOverride.get(filename);
            if (override !== undefined) return !override;
            if (bulkMode === 'all') return false;
            if (bulkMode === 'none') return true;
            return index >= AUTO_EXPANDED_BOOKS;
        },
        [expandedBooksOverride, bulkMode]
    );

    const toggleBook = (filename: string, index: number) => {
        setExpandedBooksOverride((current) => {
            const next = new Map(current);
            next.set(filename, isBookCollapsed(filename, index));
            return next;
        });
    };

    const toggleInSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, key: string) => {
        setter((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const copySnippet = async (key: string, result: SearchBookResult, page: SearchPageHit, snippet: SearchSnippet) => {
        const citation = `«${snippet.text}»\n— ${result.title}${result.author ? ` (${result.author})` : ''}، ${page.pageLabel}`;
        try {
            await navigator.clipboard.writeText(citation);
            setCopiedKey(key);
            notify('نقل‌قول با نشانی صفحه کپی شد.', 'success');
            window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1600);
        } catch {
            notify('کپی در حافظه انجام نشد.', 'error');
        }
    };

    const exportCsv = () => {
        if (!filteredResults.length) {
            notify('نتیجه‌ای برای خروجی گرفتن نیست.', 'info');
            return;
        }
        const rows = [['نام کتاب', 'نویسنده', 'موضوع', 'پوشه', 'صفحه', 'عنوان صفحه', 'تعداد مورد', 'گزیده']];
        filteredResults.forEach((result) => {
            result.pages.forEach((page) => {
                rows.push([
                    result.title,
                    result.author,
                    result.section,
                    result.folder,
                    page.pageLabel,
                    page.heading,
                    String(page.matches),
                    page.snippets[0]?.text ?? ''
                ]);
            });
        });
        const text = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
        downloadBlob(`search-${Date.now()}.csv`, `\uFEFF${text}`, 'text/csv;charset=utf-8');
        notify('خروجی CSV جست‌وجو ساخته شد.', 'success');
    };

    const exportJson = () => {
        if (!filteredResults.length) {
            notify('نتیجه‌ای برای خروجی گرفتن نیست.', 'info');
            return;
        }
        downloadBlob(
            `search-${Date.now()}.json`,
            JSON.stringify({ query, scope, matches: outcome.matches, results: filteredResults }, null, 2),
            'application/json;charset=utf-8'
        );
        notify('خروجی JSON جست‌وجو ساخته شد.', 'success');
    };

    const handleSelectResults = () => {
        const set = new Set<string>();
        if (scope === 'books' || scope === 'all') {
            matchedBooks.forEach((book) => set.add(book.filename));
        }
        if (scope !== 'books') {
            filteredResults.forEach((result) => set.add(result.filename));
        }
        const filenames = [...set];
        if (!filenames.length) {
            notify('نتیجه‌ای برای انتخاب نیست.', 'info');
            return;
        }
        onSelectBooks(filenames);
        notify(`${faNumber(filenames.length)} کتاب در کتابخانه انتخاب شد.`, 'success');
    };

    const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown') {
            const first = bodyRef.current?.querySelector<HTMLButtonElement>('[data-search-nav="true"]');
            if (first) {
                event.preventDefault();
                first.focus();
            }
        } else if (event.key === 'Enter' && query.trim().length >= 2) {
            commitRecent(query, scope);
            const first = bodyRef.current?.querySelector<HTMLButtonElement>('[data-search-nav="true"]');
            if (first && (event.ctrlKey || event.metaKey || scope === 'books')) {
                event.preventDefault();
                first.click();
            }
        }
    };

    const handleNavKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
            return;
        }
        const nodes = [...(bodyRef.current?.querySelectorAll<HTMLButtonElement>('[data-search-nav="true"]') ?? [])];
        const index = nodes.indexOf(event.currentTarget);
        if (index < 0) return;
        event.preventDefault();
        if (event.key === 'ArrowDown') nodes[Math.min(nodes.length - 1, index + 1)]?.focus();
        else if (event.key === 'ArrowUp') {
            if (index === 0) inputRef.current?.focus();
            else nodes[index - 1]?.focus();
        } else if (event.key === 'Home') nodes[0]?.focus();
        else if (event.key === 'End') nodes[nodes.length - 1]?.focus();
    };

    if (!open) return null;

    const trimmed = query.trim();
    const hasQuery = trimmed.length > 0;
    const contentActive = scope !== 'books' && trimmed.length >= 2;
    const showBooksSection = hasQuery && (scope === 'books' || scope === 'all');
    const showContentSection = trimmed.length >= 2 && scope !== 'books';
    const shownBooks = showAllBooks || scope === 'books' ? matchedBooks : matchedBooks.slice(0, MAX_BOOKS_IN_ALL);
    const totalSelectable = new Set([
        ...(showBooksSection ? matchedBooks.map((b) => b.filename) : []),
        ...(showContentSection ? filteredResults.map((r) => r.filename) : [])
    ]).size;

    const renderBookGroup = (result: SearchBookResult, groupIndex: number, nested: boolean) => {
        const collapsed = isBookCollapsed(result.filename, groupIndex);
        const showAllPages = expandedBookPages.has(result.filename);
        const pages = showAllPages ? result.pages : result.pages.slice(0, MAX_VISIBLE_PAGES);
        const hiddenPages = result.pages.length - pages.length;

        return (
            <section
                key={result.filename}
                className={cn('gsearch-book', nested && 'is-nested', collapsed && 'is-collapsed')}
            >
                <div className="gsearch-book__head">
                    <button
                        type="button"
                        className="gsearch-book__toggle"
                        data-search-nav="true"
                        aria-expanded={!collapsed}
                        onClick={() => toggleBook(result.filename, groupIndex)}
                        onKeyDown={handleNavKeyDown}
                    >
                        <Icon name="chevron" size={15} className="gsearch-book__chev" />
                        <span className="gsearch-book__title">{result.title}</span>
                        <span className="gsearch-book__meta">
                            {result.author || 'نویسندهٔ نامشخص'}
                            {result.section ? ` · ${result.section}` : ''}
                            {result.folder ? ` · ${result.folder}` : ''}
                        </span>
                    </button>
                    <span className="gsearch-book__stat">
                        {faNumber(result.matches)} مورد · {faNumber(result.pagesCount)} صفحه
                    </span>
                    <button
                        type="button"
                        className="gsearch-icon-btn"
                        title="باز کردن کتاب"
                        aria-label={`باز کردن ${result.title}`}
                        onClick={() => {
                            commitRecent(query, scope);
                            onOpenSearchBook(result);
                            onClose();
                        }}
                    >
                        <Icon name="external" size={14} />
                    </button>
                </div>

                {!collapsed ? (
                    <div className="gsearch-book__pages">
                        {pages.map((page) => {
                            const pageKey = `${result.filename}#${page.pageIndex}`;
                            const isExpanded = expandedPages.has(pageKey);
                            const visibleSnippets = isExpanded
                                ? page.snippets
                                : page.snippets.slice(0, MAX_VISIBLE_SNIPPETS);
                            const hiddenSnippets = page.snippets.length - visibleSnippets.length;

                            return (
                                <div key={pageKey} className="gsearch-page">
                                    <div className="gsearch-page__head">
                                        <span className="gsearch-page__label">{page.pageLabel}</span>
                                        {page.heading ? (
                                            <span className="gsearch-page__heading">{page.heading}</span>
                                        ) : null}
                                        <span className="gsearch-page__count">
                                            {faNumber(page.matches)} مورد
                                        </span>
                                    </div>
                                    <div className="gsearch-page__snippets">
                                        {visibleSnippets.map((snippet) => {
                                            const key = `${pageKey}#${snippet.line}#${snippet.occurrence}`;
                                            const isCopied = copiedKey === key;
                                            return (
                                                <div key={key} className="gsearch-snippet-row">
                                                    <button
                                                        type="button"
                                                        className="gsearch-snippet"
                                                        data-search-nav="true"
                                                        onClick={() => {
                                                            commitRecent(query, scope);
                                                            onOpenHit(result, page, snippet);
                                                            onClose();
                                                        }}
                                                        onKeyDown={handleNavKeyDown}
                                                        title="پرش به این بخش از کتاب"
                                                    >
                                                        <span className={cn('gsearch-snippet__kind', `is-${snippet.kind}`)}>
                                                            {KIND_LABEL[snippet.kind]}
                                                        </span>
                                                        <span className="gsearch-snippet__text">
                                                            <SnippetText text={snippet.text} ranges={snippet.ranges} />
                                                        </span>
                                                        <Icon name="arrowLeft" size={14} className="gsearch-snippet__arrow" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={cn('gsearch-copy-btn', isCopied && 'is-copied')}
                                                        title="کپی نقل‌قول با نشانی صفحه"
                                                        aria-label="کپی نقل‌قول"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            void copySnippet(key, result, page, snippet);
                                                        }}
                                                    >
                                                        <Icon name={isCopied ? 'check' : 'copy'} size={13} />
                                                    </button>
                                                </div>
                                            );
                                        })}
                                        {hiddenSnippets > 0 ? (
                                            <button
                                                type="button"
                                                className="gsearch-more"
                                                onClick={() => toggleInSet(setExpandedPages, pageKey)}
                                            >
                                                نمایش {faNumber(hiddenSnippets)} مورد دیگر در این صفحه
                                            </button>
                                        ) : null}
                                    </div>
                                </div>
                            );
                        })}
                        {hiddenPages > 0 ? (
                            <button
                                type="button"
                                className="gsearch-more gsearch-more--book"
                                onClick={() => toggleInSet(setExpandedBookPages, result.filename)}
                            >
                                نمایش {faNumber(hiddenPages)} صفحهٔ دیگر از این کتاب
                            </button>
                        ) : null}
                    </div>
                ) : null}
            </section>
        );
    };

    return (
        <div
            className="gsearch-overlay"
            role="presentation"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div
                className="gsearch-modal"
                role="dialog"
                aria-modal="true"
                aria-label="جست‌وجو در کتابخانه"
            >
                {/* Command Input Bar */}
                <div className="gsearch-input-bar">
                    <span className="gsearch-input-bar__icon" aria-hidden="true">
                        {loading ? <span className="spinner gsearch-spinner" /> : <Icon name="search" size={20} />}
                    </span>
                    <input
                        ref={inputRef}
                        type="text"
                        className="gsearch-input"
                        value={query}
                        onChange={(event) => onQuery(event.target.value)}
                        onKeyDown={handleInputKeyDown}
                        placeholder="نام کتاب، نویسنده، یا هر عبارتی از متن کتاب‌ها…"
                        aria-label="عبارت جست‌وجو"
                        autoComplete="off"
                        spellCheck={false}
                    />
                    <div className="gsearch-input-bar__actions">
                        {trimmed ? (
                            <button
                                type="button"
                                className="gsearch-icon-btn"
                                onClick={() => {
                                    onQuery('');
                                    setResultFilter('');
                                    inputRef.current?.focus();
                                }}
                                title="پاک‌کردن عبارت"
                                aria-label="پاک‌کردن جست‌وجو"
                            >
                                <Icon name="close" size={16} />
                            </button>
                        ) : null}
                        {trimmed.length >= 2 ? (
                            <button
                                type="button"
                                className={cn('gsearch-icon-btn', isSaved && 'is-active')}
                                onClick={toggleSaveCurrent}
                                title={isSaved ? 'حذف از ذخیره‌شده‌ها' : 'ذخیرهٔ این جست‌وجو'}
                                aria-label={isSaved ? 'حذف از جست‌وجوهای ذخیره‌شده' : 'ذخیرهٔ جست‌وجو'}
                            >
                                <Icon name="bookmark" size={16} />
                            </button>
                        ) : null}
                        <button
                            type="button"
                            className={cn('gsearch-options-btn', (optionsOpen || activeOptionsCount > 0) && 'is-active')}
                            onClick={() => setOptionsOpen((val) => !val)}
                            aria-expanded={optionsOpen}
                            title="تنظیمات جست‌وجوی پیشرفته"
                        >
                            <Icon name="settings" size={15} />
                            <span>گزینه‌ها</span>
                            {activeOptionsCount > 0 ? (
                                <span className="gsearch-options-btn__count">{faNumber(activeOptionsCount)}</span>
                            ) : null}
                        </button>
                        <button
                            type="button"
                            className="gsearch-close-btn"
                            onClick={onClose}
                            aria-label="بستن جست‌وجو"
                            title="بستن (Esc)"
                        >
                            <Icon name="close" size={17} />
                        </button>
                    </div>
                </div>

                {/* Live Field Autocomplete */}
                {fieldSuggestion ? (
                    <div className="gsearch-suggest" role="listbox" aria-label="پیشنهاد مقدار فیلد">
                        <span className="gsearch-suggest__label">پیشنهاد:</span>
                        {fieldSuggestion.items.map((item) => (
                            <button
                                key={item.value}
                                type="button"
                                className="gsearch-suggest__item"
                                onClick={() =>
                                    applyFieldSuggestion(
                                        fieldSuggestion.rawPrefix,
                                        fieldSuggestion.canonical,
                                        item.value
                                    )
                                }
                            >
                                <span>{item.value}</span>
                                <small>{faNumber(item.count)}</small>
                            </button>
                        ))}
                    </div>
                ) : null}

                {/* Single-row Scope Tabs & Live Summary */}
                <div className="gsearch-scope-bar">
                    <div className="gsearch-tabs" role="tablist" aria-label="حوزهٔ جست‌وجو">
                        {SCOPE_OPTIONS.map((item) => (
                            <button
                                key={item.value}
                                type="button"
                                role="tab"
                                aria-selected={scope === item.value}
                                className={cn('gsearch-tab', scope === item.value && 'is-active')}
                                onClick={() => onScope(item.value)}
                            >
                                <Icon name={item.icon} size={14} />
                                <span>{item.label}</span>
                                {item.value === 'books' && hasQuery ? (
                                    <span className="gsearch-tab__num">{faNumber(matchedBooks.length)}</span>
                                ) : null}
                                {(item.value === 'content' || item.value === 'toc') &&
                                contentActive &&
                                scope === item.value &&
                                outcome.matches > 0 ? (
                                    <span className="gsearch-tab__num">{faNumber(outcome.matches)}</span>
                                ) : null}
                            </button>
                        ))}
                    </div>

                    <div className="gsearch-summary">
                        {!hasQuery ? (
                            <span>جست‌وجو در نام، مشخصات، متن و پاورقی‌های کتاب‌ها</span>
                        ) : contentActive && loading && !outcome.results.length ? (
                            <span>
                                در حال بررسی {faNumber(outcome.scanned)} از {faNumber(outcome.candidates)} کتاب…
                            </span>
                        ) : contentActive && outcome.results.length > 0 ? (
                            <span>
                                {faNumber(outcome.matches)} مورد · {faNumber(outcome.pages)} صفحه ·{' '}
                                {faNumber(outcome.books)} کتاب
                                {!outcome.running ? ` · ${faNumber(outcome.tookMs)} م‌ث` : ''}
                            </span>
                        ) : showBooksSection ? (
                            <span>{faNumber(matchedBooks.length)} کتاب پیدا شد</span>
                        ) : (
                            <span>دست‌کم ۲ حرف بنویسید</span>
                        )}
                    </div>
                </div>

                {/* Collapsible Advanced Options Drawer */}
                {optionsOpen ? (
                    <div className="gsearch-options">
                        <div className="gsearch-options__grid">
                            <div className="gsearch-opt-group">
                                <span className="gsearch-opt-label">حالت تطبیق</span>
                                <div className="gsearch-seg">
                                    {MODE_OPTIONS.map((m) => (
                                        <button
                                            key={m.value}
                                            type="button"
                                            className={cn('gsearch-seg__btn', options.mode === m.value && 'is-active')}
                                            onClick={() => onOptions({ ...options, mode: m.value })}
                                        >
                                            {m.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="gsearch-opt-group">
                                <span className="gsearch-opt-label">تحمل خطای تایپ</span>
                                <div className="gsearch-seg">
                                    {[
                                        { value: 0, label: 'دقیق' },
                                        { value: 1, label: '۱ حرف' },
                                        { value: 2, label: '۲ حرف' }
                                    ].map((f) => (
                                        <button
                                            key={f.value}
                                            type="button"
                                            className={cn('gsearch-seg__btn', options.fuzzy === f.value && 'is-active')}
                                            onClick={() => onOptions({ ...options, fuzzy: f.value })}
                                        >
                                            {f.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="gsearch-opt-group">
                                <span className="gsearch-opt-label">مرتب‌سازی نتایج متن</span>
                                <div className="gsearch-seg">
                                    {SORT_OPTIONS.map((s) => (
                                        <button
                                            key={s.value}
                                            type="button"
                                            className={cn('gsearch-seg__btn', options.sort === s.value && 'is-active')}
                                            onClick={() => onOptions({ ...options, sort: s.value })}
                                        >
                                            {s.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>

                        <div className="gsearch-options__checks">
                            <label className="gsearch-check">
                                <input
                                    type="checkbox"
                                    checked={options.wholeWord}
                                    onChange={(e) => onOptions({ ...options, wholeWord: e.target.checked })}
                                />
                                <span>فقط واژهٔ کامل</span>
                            </label>
                            <label className="gsearch-check">
                                <input
                                    type="checkbox"
                                    checked={options.caseSensitive}
                                    onChange={(e) => onOptions({ ...options, caseSensitive: e.target.checked })}
                                />
                                <span>حساس به حروف</span>
                            </label>
                            <label className="gsearch-check">
                                <input
                                    type="checkbox"
                                    checked={options.includeHeadings}
                                    onChange={(e) => onOptions({ ...options, includeHeadings: e.target.checked })}
                                />
                                <span>جست‌وجو در عنوان‌ها</span>
                            </label>
                            <label className="gsearch-check">
                                <input
                                    type="checkbox"
                                    checked={options.includeFootnotes}
                                    onChange={(e) => onOptions({ ...options, includeFootnotes: e.target.checked })}
                                />
                                <span>جست‌وجو در پاورقی‌ها</span>
                            </label>
                            <label className="gsearch-check">
                                <input
                                    type="checkbox"
                                    checked={inFiltered}
                                    onChange={(e) => onInFiltered(e.target.checked)}
                                />
                                <span>فقط کتاب‌های فیلترشده</span>
                            </label>
                            {selectionCount > 0 ? (
                                <label className="gsearch-check">
                                    <input
                                        type="checkbox"
                                        checked={onlySelected}
                                        onChange={(e) => onOnlySelected(e.target.checked)}
                                    />
                                    <span>فقط انتخاب‌شده‌ها ({faNumber(selectionCount)})</span>
                                </label>
                            ) : null}
                        </div>

                        <div className="gsearch-options__builders">
                            <span className="gsearch-opt-label">افزودن سریع:</span>
                            {FIELD_SHORTCUTS.map((fs) => (
                                <button
                                    key={fs.prefix}
                                    type="button"
                                    className="gsearch-builder-btn"
                                    onClick={() => insertToken(fs.prefix)}
                                >
                                    {fs.prefix}
                                </button>
                            ))}
                            <button
                                type="button"
                                className="gsearch-builder-btn"
                                onClick={() => insertToken('""')}
                            >
                                &quot;عبارت&quot;
                            </button>
                            <button
                                type="button"
                                className="gsearch-builder-btn"
                                onClick={() => insertToken('-')}
                            >
                                -حذف
                            </button>
                            <button
                                type="button"
                                className="gsearch-builder-btn"
                                onClick={() => insertToken('| ')}
                            >
                                الف | ب
                            </button>
                            <button
                                type="button"
                                className="gsearch-reset-btn"
                                onClick={() => {
                                    onOptions({ ...defaultSearchOptions, headingsOnly: options.headingsOnly });
                                    onInFiltered(false);
                                    onOnlySelected(false);
                                }}
                            >
                                <Icon name="refresh" size={13} />
                                <span>بازنشانی</span>
                            </button>
                        </div>
                    </div>
                ) : null}

                {/* Main Scrollable Body */}
                <div className="gsearch-body" ref={bodyRef}>
                    {!hasQuery ? (
                        <div className="gsearch-home">
                            {saved.length > 0 ? (
                                <section className="gsearch-home__section">
                                    <div className="gsearch-home__head">
                                        <h3>جست‌وجوهای ذخیره‌شده</h3>
                                    </div>
                                    <div className="gsearch-list">
                                        {saved.map((item) => (
                                            <div key={item.id} className="gsearch-history-row">
                                                <button
                                                    type="button"
                                                    className="gsearch-history-btn"
                                                    data-search-nav="true"
                                                    onClick={() => {
                                                        onScope(item.scope);
                                                        onOptions({ ...item.options });
                                                        onQuery(item.query);
                                                    }}
                                                    onKeyDown={handleNavKeyDown}
                                                >
                                                    <Icon name="bookmark" size={14} className="gsearch-history-icon is-saved" />
                                                    <span className="gsearch-history-text">{item.query}</span>
                                                    <span className="gsearch-history-scope">{scopeLabel(item.scope)}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    className="gsearch-icon-btn gsearch-icon-btn--sm"
                                                    aria-label="حذف جست‌وجوی ذخیره‌شده"
                                                    onClick={() => removeSaved(item.id)}
                                                >
                                                    <Icon name="trash" size={13} />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                </section>
                            ) : null}

                            {recent.length > 0 ? (
                                <section className="gsearch-home__section">
                                    <div className="gsearch-home__head">
                                        <h3>جست‌وجوهای اخیر</h3>
                                        <button type="button" className="gsearch-text-btn" onClick={clearRecent}>
                                            پاک‌کردن همه
                                        </button>
                                    </div>
                                    <div className="gsearch-list">
                                        {recent.map((item) => (
                                            <div key={`${item.scope}-${item.query}`} className="gsearch-history-row">
                                                <button
                                                    type="button"
                                                    className="gsearch-history-btn"
                                                    data-search-nav="true"
                                                    onClick={() => {
                                                        onScope(item.scope);
                                                        onQuery(item.query);
                                                    }}
                                                    onKeyDown={handleNavKeyDown}
                                                >
                                                    <Icon name="clock" size={14} className="gsearch-history-icon" />
                                                    <span className="gsearch-history-text">{item.query}</span>
                                                    <span className="gsearch-history-scope">{scopeLabel(item.scope)}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    className="gsearch-icon-btn gsearch-icon-btn--sm"
                                                    aria-label="حذف از تاریخچه"
                                                    onClick={() => removeRecent(item)}
                                                >
                                                    <Icon name="close" size={13} />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                </section>
                            ) : null}

                            {(facets.sections.length > 0 || facets.authors.length > 0) ? (
                                <section className="gsearch-home__section">
                                    <div className="gsearch-home__head">
                                        <h3>کاوش سریع در کتابخانه</h3>
                                    </div>
                                    <div className="gsearch-explore-grid">
                                        {facets.sections.slice(0, 4).map((sec) => (
                                            <button
                                                key={`sec-${sec.value}`}
                                                type="button"
                                                className="gsearch-explore-btn"
                                                data-search-nav="true"
                                                onClick={() => {
                                                    onScope('books');
                                                    onQuery(sec.value);
                                                }}
                                                onKeyDown={handleNavKeyDown}
                                            >
                                                <Icon name="layers" size={14} />
                                                <span className="gsearch-explore-btn__name">{sec.value}</span>
                                                <span className="gsearch-explore-btn__count">{faNumber(sec.count)}</span>
                                            </button>
                                        ))}
                                        {facets.authors.slice(0, 4).map((author) => (
                                            <button
                                                key={`auth-${author.value}`}
                                                type="button"
                                                className="gsearch-explore-btn"
                                                data-search-nav="true"
                                                onClick={() => {
                                                    onScope('books');
                                                    onQuery(author.value);
                                                }}
                                                onKeyDown={handleNavKeyDown}
                                            >
                                                <Icon name="user" size={14} />
                                                <span className="gsearch-explore-btn__name">{author.value}</span>
                                                <span className="gsearch-explore-btn__count">{faNumber(author.count)}</span>
                                            </button>
                                        ))}
                                    </div>
                                </section>
                            ) : null}

                            <div className="gsearch-syntax-strip">
                                {SYNTAX_HELP.map((item) => (
                                    <button
                                        key={item.token}
                                        type="button"
                                        className="gsearch-syntax-item"
                                        onClick={() => insertToken(item.token === '"عبارت"' ? '""' : item.token === '-واژه' ? '-' : item.token === 'واژه*' ? '*' : '| ')}
                                    >
                                        <code>{item.token}</code>
                                        <span>{item.desc}</span>
                                    </button>
                                ))}
                                <span className="gsearch-syntax-note">
                                    ي/ك، اعراب، نیم‌فاصله و ارقام خودکار یکسان می‌شوند.
                                </span>
                            </div>
                        </div>
                    ) : (
                        <div className="gsearch-results-wrap">
                            {/* Parsed query terms */}
                            {(outcome.terms.length > 0 || outcome.fields.length > 0) && contentActive ? (
                                <div className="gsearch-terms-row">
                                    {outcome.terms.map((term) => (
                                        <span
                                            key={`term-${term}`}
                                            className={cn('gsearch-term', term.startsWith('−') && 'is-negative')}
                                        >
                                            {term.startsWith('−') ? 'حذف: ' : ''}
                                            {term.replace(/^−/, '')}
                                        </span>
                                    ))}
                                    {outcome.fields.map((field) => (
                                        <span
                                            key={`field-${field.field}-${field.value}`}
                                            className={cn('gsearch-term is-field', field.negative && 'is-negative')}
                                        >
                                            {FIELD_TITLES[field.field]}: {field.value}
                                        </span>
                                    ))}
                                </div>
                            ) : null}

                            {/* Matched Books Section */}
                            {showBooksSection && matchedBooks.length > 0 ? (
                                <section className="gsearch-section">
                                    <div className="gsearch-section__head">
                                        <h3>
                                            <Icon name="books" size={15} />
                                            <span>کتاب‌های منطبق</span>
                                            <span className="gsearch-section__count">{faNumber(matchedBooks.length)}</span>
                                        </h3>
                                        {scope === 'all' && matchedBooks.length > MAX_BOOKS_IN_ALL && !showAllBooks ? (
                                            <button
                                                type="button"
                                                className="gsearch-text-btn"
                                                onClick={() => setShowAllBooks(true)}
                                            >
                                                نمایش همه ({faNumber(matchedBooks.length)})
                                            </button>
                                        ) : null}
                                    </div>
                                    <div className="gsearch-books-grid">
                                        {shownBooks.map((book) => {
                                            const title = String(book.frontmatter['نام کتاب'] || book.filename);
                                            const author = String(book.frontmatter['نویسنده'] || '');
                                            const section = String(book.frontmatter['بخش'] || '');
                                            const rating = Number(book.frontmatter['امتیاز']) || 0;
                                            const read = book.frontmatter['خوانده شده'] === true;
                                            return (
                                                <button
                                                    key={book.filename}
                                                    type="button"
                                                    className="gsearch-book-card"
                                                    data-search-nav="true"
                                                    onClick={() => {
                                                        commitRecent(query, scope);
                                                        onOpenBookSummary(book);
                                                        onClose();
                                                    }}
                                                    onKeyDown={handleNavKeyDown}
                                                >
                                                    <span className="gsearch-book-card__icon">
                                                        <Icon name="book" size={16} />
                                                    </span>
                                                    <span className="gsearch-book-card__body">
                                                        <strong className="gsearch-book-card__title">{title}</strong>
                                                        <small className="gsearch-book-card__meta">
                                                            {author || 'نویسندهٔ نامشخص'}
                                                            {section ? ` · ${section}` : ''}
                                                            {read ? ' · خوانده‌شده' : ''}
                                                            {rating > 0 ? ` · ${faNumber(rating)}★` : ''}
                                                        </small>
                                                    </span>
                                                    <Icon name="arrowLeft" size={14} className="gsearch-book-card__arrow" />
                                                </button>
                                            );
                                        })}
                                    </div>
                                </section>
                            ) : null}

                            {/* Full-Text / TOC Section */}
                            {showContentSection ? (
                                <section className="gsearch-section">
                                    <div className="gsearch-section__head gsearch-section__head--toolbar">
                                        <h3>
                                            <Icon name={scope === 'toc' ? 'list' : 'file'} size={15} />
                                            <span>
                                                {scope === 'toc' ? 'نتیجه‌های فهرست مطالب' : 'نتیجه‌های متن کتاب‌ها'}
                                            </span>
                                            {outcome.indexing?.running ? (
                                                <span className="gsearch-indexing">
                                                    نمایه: {faNumber(outcome.indexing.indexed)} از{' '}
                                                    {faNumber(outcome.indexing.total)}
                                                </span>
                                            ) : null}
                                        </h3>

                                        {outcome.results.length > 0 ? (
                                            <div className="gsearch-inline-tools">
                                                <input
                                                    type="text"
                                                    className="gsearch-narrow-input"
                                                    value={resultFilter}
                                                    onChange={(e) => setResultFilter(e.target.value)}
                                                    placeholder="پالایش در نتیجه‌ها…"
                                                    aria-label="پالایش در نتیجه‌ها"
                                                />
                                                <div className="gsearch-mini-seg" role="group" aria-label="نوع گزیده">
                                                    {KIND_OPTIONS.map((k) => (
                                                        <button
                                                            key={k.value}
                                                            type="button"
                                                            className={cn(
                                                                'gsearch-mini-seg__btn',
                                                                kindFilter === k.value && 'is-active'
                                                            )}
                                                            onClick={() => setKindFilter(k.value)}
                                                        >
                                                            {k.label}
                                                        </button>
                                                    ))}
                                                </div>
                                                <div className="gsearch-mini-seg" role="group" aria-label="بخش‌بندی">
                                                    {GROUP_OPTIONS.map((g) => (
                                                        <button
                                                            key={g.value}
                                                            type="button"
                                                            className={cn(
                                                                'gsearch-mini-seg__btn',
                                                                groupBy === g.value && 'is-active'
                                                            )}
                                                            onClick={() => {
                                                                setGroupBy(g.value);
                                                                setCollapsedGroups(new Set());
                                                            }}
                                                        >
                                                            {g.label}
                                                        </button>
                                                    ))}
                                                </div>
                                                <button
                                                    type="button"
                                                    className="gsearch-icon-btn gsearch-icon-btn--sm"
                                                    title="باز کردن همه"
                                                    aria-label="باز کردن همه"
                                                    onClick={() => {
                                                        setExpandedBooksOverride(new Map());
                                                        setBulkMode('all');
                                                        setCollapsedGroups(new Set());
                                                    }}
                                                >
                                                    <Icon name="expand" size={13} />
                                                </button>
                                                <button
                                                    type="button"
                                                    className="gsearch-icon-btn gsearch-icon-btn--sm"
                                                    title="بستن همه"
                                                    aria-label="بستن همه"
                                                    onClick={() => {
                                                        setExpandedBooksOverride(new Map());
                                                        setBulkMode('none');
                                                        setCollapsedGroups(new Set(groups.map((g) => g.key)));
                                                    }}
                                                >
                                                    <Icon name="minus" size={13} />
                                                </button>
                                            </div>
                                        ) : null}
                                    </div>

                                    {outcome.error ? (
                                        <div className="gsearch-state gsearch-state--error">
                                            <Icon name="alert" size={20} />
                                            <div>
                                                <strong>جست‌وجو انجام نشد</strong>
                                                <p>{outcome.error}</p>
                                            </div>
                                        </div>
                                    ) : loading && !outcome.results.length ? (
                                        <div className="gsearch-state">
                                            <span className="spinner" />
                                            <p>
                                                در حال جست‌وجو در متن {faNumber(outcome.scanned)} از{' '}
                                                {faNumber(outcome.candidates || outcome.totalBooks)} کتاب…
                                            </p>
                                        </div>
                                    ) : !filteredResults.length ? (
                                        <div className="gsearch-state">
                                            <Icon name="search" size={22} />
                                            <div>
                                                <strong>
                                                    {outcome.results.length > 0
                                                        ? 'با این پالایش موردی پیدا نشد'
                                                        : 'در متن کتاب‌ها نتیجه‌ای پیدا نشد'}
                                                </strong>
                                                <p>
                                                    {outcome.results.length > 0
                                                        ? 'فیلتر نوع گزیده یا عبارت پالایش را تغییر دهید.'
                                                        : 'حالت تطبیق را به «همهٔ واژه‌ها» یا «تحمل خطای تایپ» تغییر دهید.'}
                                                </p>
                                            </div>
                                            {outcome.results.length === 0 ? (
                                                <button
                                                    type="button"
                                                    className="gsearch-action-btn"
                                                    onClick={() => {
                                                        setOptionsOpen(true);
                                                        onOptions({ ...options, mode: 'any', fuzzy: 1 });
                                                    }}
                                                >
                                                    جست‌وجوی انعطاف‌پذیر
                                                </button>
                                            ) : null}
                                        </div>
                                    ) : (
                                        <div className="gsearch-groups">
                                            {groupBy === 'book'
                                                ? groups.map((group, index) =>
                                                      renderBookGroup(group.results[0], index, false)
                                                  )
                                                : groups.map((group) => {
                                                      const collapsed = collapsedGroups.has(group.key);
                                                      return (
                                                          <div key={group.key} className="gsearch-group">
                                                              <button
                                                                  type="button"
                                                                  className="gsearch-group__head"
                                                                  aria-expanded={!collapsed}
                                                                  onClick={() =>
                                                                      toggleInSet(setCollapsedGroups, group.key)
                                                                  }
                                                              >
                                                                  <Icon
                                                                      name="chevron"
                                                                      size={15}
                                                                      className={cn(
                                                                          'gsearch-group__chev',
                                                                          collapsed && 'is-collapsed'
                                                                      )}
                                                                  />
                                                                  <Icon
                                                                      name={groupBy === 'section' ? 'layers' : 'folder'}
                                                                      size={15}
                                                                  />
                                                                  <strong className="gsearch-group__title">
                                                                      {group.label}
                                                                  </strong>
                                                                  <span className="gsearch-group__stat">
                                                                      {faNumber(group.results.length)} کتاب ·{' '}
                                                                      {faNumber(group.matches)} مورد
                                                                  </span>
                                                              </button>
                                                              {!collapsed ? (
                                                                  <div className="gsearch-group__body">
                                                                      {group.results.map((result, idx) =>
                                                                          renderBookGroup(result, idx, true)
                                                                      )}
                                                                  </div>
                                                              ) : null}
                                                          </div>
                                                      );
                                                  })}
                                        </div>
                                    )}
                                </section>
                            ) : null}

                            {/* Empty state for books-only scope */}
                            {scope === 'books' && matchedBooks.length === 0 ? (
                                <div className="gsearch-state">
                                    <Icon name="search" size={22} />
                                    <div>
                                        <strong>کتابی با این مشخصات پیدا نشد</strong>
                                        <p>می‌توانید همین عبارت را در متن صفحات کتاب‌ها نیز جست‌وجو کنید.</p>
                                    </div>
                                    <button
                                        type="button"
                                        className="gsearch-action-btn"
                                        onClick={() => onScope('content')}
                                    >
                                        جست‌وجو در متن کتاب‌ها
                                    </button>
                                </div>
                            ) : null}
                        </div>
                    )}
                </div>

                {/* Compact Footer Action Bar */}
                <div className="gsearch-footer">
                    <div className="gsearch-footer__hints">
                        <span>
                            <kbd>↑</kbd> <kbd>↓</kbd> جابه‌جایی
                        </span>
                        <span>
                            <kbd>Enter</kbd> باز کردن
                        </span>
                        <span>
                            <kbd>Esc</kbd> بستن
                        </span>
                    </div>

                    <div className="gsearch-footer__actions">
                        {trimmed && (scope === 'books' || scope === 'all') && matchedBooks.length > 0 ? (
                            <button
                                type="button"
                                className="gsearch-foot-btn"
                                onClick={() => {
                                    commitRecent(query, scope);
                                    onApplyToShelf(query);
                                    onClose();
                                }}
                            >
                                <Icon name="books" size={14} />
                                <span>نمایش در قفسه</span>
                            </button>
                        ) : null}
                        {totalSelectable > 0 ? (
                            <button type="button" className="gsearch-foot-btn" onClick={handleSelectResults}>
                                <Icon name="check" size={14} />
                                <span>انتخاب ({faNumber(totalSelectable)})</span>
                            </button>
                        ) : null}
                        {filteredResults.length > 0 ? (
                            <>
                                <button type="button" className="gsearch-foot-btn" onClick={exportCsv}>
                                    <Icon name="download" size={14} />
                                    <span>CSV</span>
                                </button>
                                <button type="button" className="gsearch-foot-btn" onClick={exportJson}>
                                    <Icon name="download" size={14} />
                                    <span>JSON</span>
                                </button>
                            </>
                        ) : null}
                        <button
                            type="button"
                            className="gsearch-foot-btn"
                            onClick={() => {
                                onClose();
                                onOpenFilters();
                            }}
                        >
                            <Icon name="filter" size={14} />
                            <span>فیلتر کتاب‌ها</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
