import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { extractHeadingsFromMarkdown, matchChapterToHeading } from '../../lib/audioMatch';
import { cn, faNumber, formatClockTime } from '../../lib/format';
import { buildHighlightPattern, foldChar, matchesFolded, normalizeTerm } from '../../lib/search';
import { renderRawPageHtml, splitRawBookPages, type RawBookPage } from '../../lib/markdown';
import type {
    AudiobookSummary,
    BilingualDisplayMode,
    BookBookmark,
    BookHighlight,
    BookMetadata,
    BookStudyRecord,
    BookSummary,
    ExportFormat,
    HighlightColor
} from '../../types';
import { Icon } from '../icons';
import { Button, IconButton } from '../ui/Controls';
import { Modal } from '../ui/Modal';
import { ReaderInlineEditor } from './ReaderInlineEditor';
import { ReaderSplitPane, type CompanionMode } from './ReaderSplitPane';

const HIGHLIGHT_COLORS: { value: HighlightColor; label: string }[] = [
    { value: 'amber', label: 'زرد کهربایی' },
    { value: 'emerald', label: 'سبز زمردی' },
    { value: 'sky', label: 'آبی آسمانی' },
    { value: 'rose', label: 'سرخابی ملایم' }
];

const TTS_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

interface ReaderProps {
    book: BookSummary;
    content: string;
    initialQuery?: string;
    initialTarget?: { pageIndex: number; matchIndex: number; text?: string; context?: string };
    initialHeadingIndex?: number;
    readerFontSize?: number;
    onReaderFontSizeChange?: (size: number) => void;
    studyRecord?: BookStudyRecord;
    onSavePosition?: (
        position: { scrollTop: number; pageIndex: number; progress: number },
        immediate?: boolean
    ) => void;
    onAddBookmark?: (payload: {
        label: string;
        pageIndex: number;
        pageLabel: string;
        scrollTop: number;
    }) => Promise<BookBookmark[]>;
    onDeleteBookmark?: (id: string) => Promise<BookBookmark[]>;
    onAddHighlight?: (payload: {
        quote: string;
        note: string;
        color: HighlightColor;
        pageIndex: number;
        pageLabel: string;
    }) => Promise<BookHighlight>;
    onUpdateHighlight?: (
        id: string,
        patch: { note?: string; color?: HighlightColor }
    ) => Promise<BookHighlight>;
    onDeleteHighlight?: (id: string) => Promise<BookHighlight[]>;
    onOpenNotesView?: () => void;
    bilingualDisplay?: BilingualDisplayMode;
    onBilingualDisplay?: (mode: BilingualDisplayMode) => void;
    onClose: () => void;
    onSaveMeta: (book: BookSummary, metadata: BookMetadata) => Promise<void>;
    onSaveContent: (content: string) => Promise<void>;
    onEdit: () => void;
    onTranslate: () => void;
    onAssistant?: () => void;
    libraryBooks?: BookSummary[];
    initialCompanionBook?: string | null;
    hasLinkedAudio?: boolean;
    linkedAudio?: AudiobookSummary | null;
    isAudioPlaying?: boolean;
    audioTrackIndex?: number;
    audioCurrentTime?: number;
    audioDuration?: number;
    onToggleLinkedAudio?: () => void;
    onAudioSeekBy?: (deltaSeconds: number) => void;
    onOpenLinkedAudio?: () => void;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

interface TocItem {
    id: string;
    level: number;
    text: string;
    pageIndex: number;
    localIndex: number;
}

interface TocNode extends TocItem {
    index: number;
    children: TocNode[];
}

/** Turns the flat heading list into a tree so deeper headings can be folded
    under their parent chapter. */
function buildTocTree(items: TocItem[]): TocNode[] {
    const roots: TocNode[] = [];
    const stack: TocNode[] = [];
    items.forEach((item, index) => {
        const node: TocNode = { ...item, index, children: [] };
        while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
        if (stack.length) stack[stack.length - 1].children.push(node);
        else roots.push(node);
        stack.push(node);
    });
    return roots;
}

function collapseDeeperLevels(nodes: TocNode[], collapsed = new Set<string>()): Set<string> {
    for (const node of nodes) {
        if (node.level >= 3 && node.children.length) collapsed.add(node.id);
        collapseDeeperLevels(node.children, collapsed);
    }
    return collapsed;
}

interface TocBranchProps {
    nodes: TocNode[];
    activeIndex: number;
    collapsed: Set<string>;
    onToggle: (id: string) => void;
    onGo: (index: number) => void;
}

function TocBranch({ nodes, activeIndex, collapsed, onToggle, onGo }: TocBranchProps) {
    return (
        <>
            {nodes.map((node) => {
                const open = !collapsed.has(node.id);
                const hasChildren = node.children.length > 0;
                return (
                    <div className="toc-node" key={node.id}>
                        <div
                            className={cn(
                                'toc-row',
                                `toc-row--${Math.min(node.level, 4)}`,
                                activeIndex === node.index && 'is-active'
                            )}
                        >
                            {hasChildren ? (
                                <button
                                    type="button"
                                    className={cn('toc-toggle', open && 'is-open')}
                                    aria-expanded={open}
                                    aria-label={open ? `بستن زیربخش‌های ${node.text}` : `باز کردن زیربخش‌های ${node.text}`}
                                    title={open ? 'بستن زیربخش‌ها' : 'باز کردن زیربخش‌ها'}
                                    onClick={() => onToggle(node.id)}
                                >
                                    <Icon name="chevron" size={13} />
                                </button>
                            ) : (
                                <span className="toc-toggle toc-toggle--blank" aria-hidden="true" />
                            )}
                            <button
                                type="button"
                                className="toc-label"
                                onClick={() => onGo(node.index)}
                                title={node.text}
                            >
                                {node.text}
                            </button>
                        </div>
                        {hasChildren && open ? (
                            <div className="toc-children">
                                <TocBranch
                                    nodes={node.children}
                                    activeIndex={activeIndex}
                                    collapsed={collapsed}
                                    onToggle={onToggle}
                                    onGo={onGo}
                                />
                            </div>
                        ) : null}
                    </div>
                );
            })}
        </>
    );
}

const FONT_KEY = 'md-library:reader-font';

const EXPORT_FORMATS: { format: ExportFormat; label: string; hint: string }[] = [
    { format: 'md', label: 'MD', hint: 'خروجی Markdown' },
    { format: 'docx', label: 'DOCX', hint: 'خروجی Word' },
    { format: 'html', label: 'HTML', hint: 'خروجی HTML' },
    { format: 'pdf', label: 'PDF', hint: 'خروجی PDF' }
];

const READER_BILINGUAL_MODES: { value: BilingualDisplayMode; label: string; hint: string }[] = [
    { value: 'both', label: 'دوزبانه', hint: 'نمایش هم‌زمان متن اصلی و ترجمه' },
    { value: 'translated', label: 'ترجمه', hint: 'نمایش فقط متن ترجمه‌شده' },
    { value: 'original', label: 'اصلی', hint: 'نمایش فقط متن زبان اصلی' }
];

const LARGE_BOOK_PAGE_THRESHOLD = 80;
const VIRTUAL_WINDOW_THRESHOLD = 40;
const VIRTUAL_WINDOW_BUFFER = 10;
const VIRTUAL_WINDOW_SHIFT = 5;

function prefersReducedMotion(): boolean {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isTypingTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return el.isContentEditable;
}

/** Returns the last index whose offset is <= target, or -1 if none. */
function findActiveOffsetIndex(offsets: number[], target: number): number {
    let low = 0;
    let high = offsets.length - 1;
    let answer = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (offsets[mid] <= target) {
            answer = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return answer;
}

function getRelativeTop(element: HTMLElement, container: HTMLElement): number {
    const containerRect = container.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    return container.scrollTop + (elementRect.top - containerRect.top);
}

const TYPO_KEY = 'md-library:reader-typo';
const READING_MODE_KEY = 'md-library:reader-mode';
const READING_WPM = 180;
const MAX_SEARCH_SNIPPETS = 200;

interface ReaderTypography {
    width: number;
    lineHeight: number;
    margin: number;
}

const DEFAULT_TYPO: ReaderTypography = {
    width: 880,
    lineHeight: 2.2,
    margin: 44
};

type ReadingMode = 'scroll' | 'paged';

interface ReaderSearchHit {
    index: number;
    pageIndex: number;
    pageLabel: string;
    before: string;
    match: string;
    after: string;
}

function loadReaderTypo(): ReaderTypography {
    try {
        const raw = localStorage.getItem(TYPO_KEY);
        if (!raw) return DEFAULT_TYPO;
        const parsed = JSON.parse(raw) as Partial<ReaderTypography>;
        return {
            width: Math.min(1240, Math.max(600, Number(parsed.width) || DEFAULT_TYPO.width)),
            lineHeight: Math.min(2.8, Math.max(1.5, Number(parsed.lineHeight) || DEFAULT_TYPO.lineHeight)),
            margin: Math.min(84, Math.max(16, Number(parsed.margin) || DEFAULT_TYPO.margin))
        };
    } catch {
        return DEFAULT_TYPO;
    }
}

function loadReadingMode(): ReadingMode {
    try {
        return localStorage.getItem(READING_MODE_KEY) === 'paged' ? 'paged' : 'scroll';
    } catch {
        return 'scroll';
    }
}

function stripInlineMarkdownForToc(raw: string, bilingualDisplay: BilingualDisplayMode): string {
    const origMatch = raw.match(/<span[^>]*class=["'][^"']*\bbi-orig\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const transMatch = raw.match(/<span[^>]*class=["'][^"']*\bbi-trans\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const clean = (value: string) =>
        value
            .replace(/<[^>]+>/g, '')
            .replace(/[*_`~]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    if (origMatch || transMatch) {
        const orig = origMatch ? clean(origMatch[1]) : '';
        const trans = transMatch ? clean(transMatch[1]) : '';
        if (bilingualDisplay === 'translated') return trans || orig;
        if (bilingualDisplay === 'original') return orig || trans;
        return [orig, trans].filter(Boolean).join(' — ');
    }
    return clean(raw);
}

function extractTocFromRawPages(
    pages: RawBookPage[],
    bilingualDisplay: BilingualDisplayMode
): TocItem[] {
    const items: TocItem[] = [];
    for (let p = 0; p < pages.length; p += 1) {
        const page = pages[p];
        const lines = page.body.split('\n');
        let localIndex = 0;
        let inCodeFence = false;
        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i].trimStart();
            if (line.startsWith('```') || line.startsWith('~~~')) {
                inCodeFence = !inCodeFence;
                continue;
            }
            if (inCodeFence || line.charCodeAt(0) !== 35) continue;
            const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
            if (!match) continue;
            const index = items.length;
            const text = stripInlineMarkdownForToc(match[2], bilingualDisplay);
            items.push({
                id: `reader-sec-${index}`,
                level: match[1].length,
                text: text || `بخش ${index + 1}`,
                pageIndex: page.index,
                localIndex
            });
            localIndex += 1;
        }
    }
    return items;
}

function readSavedPageIndex(positionKey: string, serverPageIndex?: number): number {
    if (typeof serverPageIndex === 'number' && serverPageIndex > 0) return serverPageIndex;
    try {
        const raw = localStorage.getItem(positionKey);
        if (!raw || !raw.trim().startsWith('{')) return 0;
        const parsed = JSON.parse(raw) as { pageIndex?: number };
        return typeof parsed.pageIndex === 'number' && parsed.pageIndex > 0 ? parsed.pageIndex : 0;
    } catch {
        return 0;
    }
}

function formatRemainingMinutes(words: number): string {
    if (words <= 0) return 'پایان';
    const minutes = Math.ceil(words / READING_WPM);
    if (minutes <= 1) return 'حدود ۱ دقیقه';
    if (minutes < 60) return `حدود ${faNumber(minutes)} دقیقه`;
    const hrs = Math.floor(minutes / 60);
    const mins = minutes % 60;
    if (mins === 0) return `حدود ${faNumber(hrs)} ساعت`;
    return `${faNumber(hrs)} ساعت و ${faNumber(mins)} د`;
}

function normalizeHighlightChar(ch: string, ignoreZwnj: boolean): string {
    if (ignoreZwnj && (ch === '\u200c' || ch === '\u200d' || ch === '\u200e' || ch === '\u200f')) return '';
    if (/\s/.test(ch) || ch === '\u00a0') return ' ';
    const folded = foldChar(ch);
    if (!folded) return '';
    return folded.toLocaleLowerCase('fa');
}

function normalizeQuoteForHighlight(raw: string, ignoreZwnj: boolean): string {
    let out = '';
    let lastSpace = true;
    for (const ch of raw) {
        const mapped = normalizeHighlightChar(ch, ignoreZwnj);
        if (!mapped) continue;
        if (mapped === ' ') {
            if (!lastSpace) {
                out += ' ';
                lastSpace = true;
            }
        } else {
            out += mapped;
            lastSpace = false;
        }
    }
    return out.trim();
}

interface TextMapEntry {
    node: Text;
    offset: number;
}

function buildNormalizedTextMap(scope: HTMLElement, bilingualDisplay: BilingualDisplayMode, ignoreZwnj: boolean) {
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const parent = (node as Text).parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (parent.closest('mark.reader-hl, script, style')) {
                return NodeFilter.FILTER_REJECT;
            }
            if (bilingualDisplay === 'translated' && parent.closest('.bi-orig')) {
                return NodeFilter.FILTER_REJECT;
            }
            if (bilingualDisplay === 'original' && parent.closest('.bi-trans')) {
                return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
        }
    });

    let text = '';
    const map: TextMapEntry[] = [];
    let lastSpace = true;

    while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const val = node.textContent || '';
        for (let i = 0; i < val.length; i += 1) {
            const mapped = normalizeHighlightChar(val[i], ignoreZwnj);
            if (!mapped) continue;
            if (mapped === ' ') {
                if (!lastSpace) {
                    text += ' ';
                    map.push({ node, offset: i });
                    lastSpace = true;
                }
            } else {
                for (let k = 0; k < mapped.length; k += 1) {
                    text += mapped[k];
                    map.push({ node, offset: i });
                }
                lastSpace = false;
            }
        }
    }
    return { text, map };
}

function findQuoteRangeInMap(
    haystack: string,
    rawQuote: string,
    ignoreZwnj: boolean
): { start: number; end: number } | null {
    const needle = normalizeQuoteForHighlight(rawQuote, ignoreZwnj);
    if (needle.length < 2) return null;

    const exactAt = haystack.indexOf(needle);
    if (exactAt >= 0) {
        return { start: exactAt, end: exactAt + needle.length };
    }

    // Tier 3 anchor fallback when middle of a quote was lightly edited
    if (needle.length >= 44) {
        const head = needle.slice(0, 22);
        const tail = needle.slice(-22);
        const headAt = haystack.indexOf(head);
        if (headAt >= 0) {
            const searchFrom = headAt + head.length;
            const maxSpan = Math.min(haystack.length, headAt + Math.round(needle.length * 1.45) + 40);
            const tailAt = haystack.indexOf(tail, searchFrom);
            if (tailAt >= 0 && tailAt + tail.length <= maxSpan) {
                return { start: headAt, end: tailAt + tail.length };
            }
        }
    }

    return null;
}

function applyHighlightToMap(
    map: TextMapEntry[],
    range: { start: number; end: number },
    hl: BookHighlight
): boolean {
    if (range.start < 0 || range.end <= range.start || range.end > map.length) return false;
    const startEntry = map[range.start];
    const endEntry = map[range.end - 1];
    if (!startEntry?.node.isConnected || !endEntry?.node.isConnected) return false;

    const slices: { node: Text; start: number; end: number }[] = [];
    if (startEntry.node === endEntry.node) {
        slices.push({
            node: startEntry.node,
            start: startEntry.offset,
            end: endEntry.offset + 1
        });
    } else {
        const seen = new Map<Text, { start: number; end: number }>();
        for (let i = range.start; i < range.end; i += 1) {
            const entry = map[i];
            const prev = seen.get(entry.node);
            if (!prev) {
                seen.set(entry.node, { start: entry.offset, end: entry.offset + 1 });
            } else {
                prev.end = Math.max(prev.end, entry.offset + 1);
            }
        }
        seen.forEach((bounds, node) => {
            if (node.isConnected && bounds.end > bounds.start) {
                slices.push({ node, start: bounds.start, end: bounds.end });
            }
        });
    }

    // Wrap from last to first so earlier text offsets never shift
    for (let i = slices.length - 1; i >= 0; i -= 1) {
        const { node, start, end } = slices[i];
        const value = node.textContent || '';
        const clampedStart = Math.max(0, Math.min(value.length, start));
        const clampedEnd = Math.max(clampedStart, Math.min(value.length, end));
        if (clampedEnd <= clampedStart) continue;

        const before = value.slice(0, clampedStart);
        const middle = value.slice(clampedStart, clampedEnd);
        const after = value.slice(clampedEnd);

        const frag = document.createDocumentFragment();
        if (before) frag.appendChild(document.createTextNode(before));
        const mark = document.createElement('mark');
        mark.className = `reader-hl reader-hl--${hl.color || 'amber'}`;
        mark.dataset.hlId = hl.id;
        if (hl.note.trim()) {
            mark.dataset.hasNote = 'true';
            mark.title = hl.note.trim();
        }
        mark.textContent = middle;
        frag.appendChild(mark);
        if (after) frag.appendChild(document.createTextNode(after));
        node.parentNode?.replaceChild(frag, node);
    }
    return slices.length > 0;
}

interface RenderedBookPageProps {
    page: RawBookPage;
    title: string;
}

const RenderedBookPage = memo(function RenderedBookPage({ page, title }: RenderedBookPageProps) {
    const html = useMemo(() => renderRawPageHtml(page), [page]);
    const label = page.marker || `صفحهٔ ${faNumber(page.index + 1)}`;
    return (
        <section
            className="book-page"
            data-index={page.index}
            data-label={label}
        >
            <header className="book-page__head">
                <span>{title}</span>
                <em>{label}</em>
            </header>
            <div className="book-page__body" dangerouslySetInnerHTML={{ __html: html }} />
            {page.marker ? (
                <footer className="book-page__foot">
                    <Icon name="book" size={13} /> {page.marker}
                </footer>
            ) : null}
        </section>
    );
});

interface BookPagesListProps {
    pages: RawBookPage[];
    title: string;
    largeBook: boolean;
    readingMode: ReadingMode;
    pagedIndex: number;
    windowRange: [number, number] | null;
}

const BookPagesList = memo(function BookPagesList({
    pages,
    title,
    largeBook,
    readingMode,
    pagedIndex,
    windowRange
}: BookPagesListProps) {
    const renderedPages =
        readingMode === 'paged' && pages.length
            ? [pages[Math.min(pages.length - 1, Math.max(0, pagedIndex))]]
            : pages;

    return (
        <div
            className={cn(
                'reader__pages',
                largeBook && readingMode === 'scroll' && 'is-large-book',
                readingMode === 'paged' && 'is-paged'
            )}
        >
            {renderedPages.map((page) => {
                const inWindow =
                    readingMode === 'paged' ||
                    !windowRange ||
                    (page.index >= windowRange[0] && page.index <= windowRange[1]);
                if (!inWindow) {
                    const label = page.marker || `صفحهٔ ${faNumber(page.index + 1)}`;
                    return (
                        <section
                            className="book-page is-placeholder"
                            key={page.index}
                            data-index={page.index}
                            data-label={label}
                            style={{ minHeight: page.estimatedHeight }}
                            aria-hidden="true"
                        />
                    );
                }
                return <RenderedBookPage key={page.index} page={page} title={title} />;
            })}
        </div>
    );
});

export function Reader({
    book,
    content,
    initialQuery,
    initialTarget,
    initialHeadingIndex,
    readerFontSize,
    onReaderFontSizeChange,
    studyRecord,
    onSavePosition,
    onAddBookmark,
    onDeleteBookmark,
    onAddHighlight,
    onUpdateHighlight,
    onDeleteHighlight,
    onOpenNotesView,
    bilingualDisplay = 'both',
    onBilingualDisplay,
    onClose,
    onSaveMeta,
    onSaveContent,
    onEdit,
    onTranslate,
    onAssistant,
    libraryBooks = [],
    initialCompanionBook = null,
    hasLinkedAudio,
    linkedAudio,
    isAudioPlaying,
    audioTrackIndex = 0,
    audioCurrentTime = 0,
    audioDuration = 0,
    onToggleLinkedAudio,
    onAudioSeekBy,
    onOpenLinkedAudio,
    notify
}: ReaderProps) {
    const pages = useMemo(() => splitRawBookPages(content), [content]);
    const isLargeBook = pages.length > LARGE_BOOK_PAGE_THRESHOLD;
    const hasBilingual = useMemo(() => content.includes('bi-orig'), [content]);
    const title = book.frontmatter['نام کتاب'] || book.filename;
    const meta = book.frontmatter;
    const read = meta['خوانده شده'] === true;

    const pageWordStats = useMemo(() => {
        const counts = pages.map((page) => page.wordCount);
        const cumulative: number[] = [];
        let total = 0;
        for (let i = 0; i < counts.length; i += 1) {
            cumulative.push(total);
            total += counts[i];
        }
        return { counts, cumulative, total };
    }, [pages]);

    const markdownHeadings = useMemo(() => extractHeadingsFromMarkdown(content), [content]);
    const toc = useMemo(
        () => extractTocFromRawPages(pages, bilingualDisplay),
        [pages, bilingualDisplay]
    );

    const overlayRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const pagesWrapRef = useRef<HTMLDivElement>(null);
    const tocListRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const progressBarRef = useRef<HTMLSpanElement>(null);
    const navRef = useRef<HTMLDivElement>(null);
    const navPctRef = useRef<HTMLSpanElement>(null);
    const navPageRef = useRef<HTMLSpanElement>(null);
    const navEtaRef = useRef<HTMLSpanElement>(null);
    const navTopBtnRef = useRef<HTMLButtonElement>(null);
    const navBottomBtnRef = useRef<HTMLButtonElement>(null);
    const scrubberInputRef = useRef<HTMLInputElement>(null);
    const scrubberLabelRef = useRef<HTMLSpanElement>(null);

    const marksRef = useRef<HTMLElement[]>([]);
    const pageElsRef = useRef<HTMLElement[]>([]);
    const pageOffsetsRef = useRef<number[]>([]);
    const headingElsRef = useRef<HTMLElement[]>([]);
    const headingOffsetsRef = useRef<number[]>([]);
    const offsetsDirtyRef = useRef(true);
    const scrollAnimRafRef = useRef(0);
    const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const navIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const isScrubbingRef = useRef(false);
    const restoringScrollRef = useRef(false);
    const selPopoverOpenRef = useRef(false);
    const swipeStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
    const pendingJumpRef = useRef<{ pageIndex: number; headingIndex?: number; searchQuery?: string } | null>(null);

    const scrollRef = useRef(0);
    const pageIndexRef = useRef(0);
    const progressRef = useRef(0);
    const activeSectionRef = useRef(-1);
    const positionRestoredRef = useRef(false);
    const onSavePositionRef = useRef(onSavePosition);
    onSavePositionRef.current = onSavePosition;

    const positionKey = `md-library:position:${book.filename}`;
    const bookmarkKey = `md-library:bookmark:${book.filename}`;

    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
    const [activeSection, setActiveSection] = useState(-1);
    const [sidebarTab, setSidebarTab] = useState<'toc' | 'bookmarks' | 'notes'>('toc');
    const [tocOpen, setTocOpen] = useState(() => window.innerWidth > 1100);
    const [fontSize, setFontSize] = useState(() => {
        if (typeof readerFontSize === 'number' && readerFontSize >= 70) return readerFontSize;
        const saved = Number(localStorage.getItem(FONT_KEY));
        return Number.isFinite(saved) && saved >= 70 ? saved : 100;
    });
    const [typo, setTypo] = useState<ReaderTypography>(loadReaderTypo);
    const [typoOpen, setTypoOpen] = useState(false);
    const [readingMode, setReadingMode] = useState<ReadingMode>(loadReadingMode);
    const [pagedIndex, setPagedIndex] = useState(() =>
        typeof initialTarget?.pageIndex === 'number'
            ? initialTarget.pageIndex
            : readSavedPageIndex(positionKey, studyRecord?.position?.pageIndex)
    );
    const [windowCenter, setWindowCenter] = useState(() =>
        typeof initialTarget?.pageIndex === 'number'
            ? initialTarget.pageIndex
            : readSavedPageIndex(positionKey, studyRecord?.position?.pageIndex)
    );
    const windowCenterRef = useRef(windowCenter);
    windowCenterRef.current = windowCenter;
    const isWindowed = readingMode === 'scroll' && pages.length > VIRTUAL_WINDOW_THRESHOLD;
    const windowRange = useMemo<[number, number] | null>(() => {
        if (!isWindowed) return null;
        const clamped = Math.min(Math.max(0, pages.length - 1), Math.max(0, windowCenter));
        return [
            Math.max(0, clamped - VIRTUAL_WINDOW_BUFFER),
            Math.min(pages.length - 1, clamped + VIRTUAL_WINDOW_BUFFER)
        ];
    }, [isWindowed, pages.length, windowCenter]);
    const [audioBarOpen, setAudioBarOpen] = useState(() => Boolean(isAudioPlaying));
    const [focusMode, setFocusMode] = useState(false);
    const [fullscreen, setFullscreen] = useState(false);
    const [searchInput, setSearchInput] = useState(initialQuery || '');
    const [searchState, setSearchState] = useState({ index: -1, total: 0 });
    const [searchHits, setSearchHits] = useState<ReaderSearchHit[]>([]);
    const [searchHitsOpen, setSearchHitsOpen] = useState(false);
    const [scrubberOpen, setScrubberOpen] = useState(false);
    const [bookmark, setBookmark] = useState<number | null>(() => {
        const saved = localStorage.getItem(bookmarkKey);
        return saved === null ? null : Number(saved);
    });
    const [bookmarkLabel, setBookmarkLabel] = useState('');
    const [exporting, setExporting] = useState(false);
    const [editorOpen, setEditorOpen] = useState(false);
    const [inlineEditOpen, setInlineEditOpen] = useState(false);
    const [splitOpen, setSplitOpen] = useState(() => Boolean(initialCompanionBook));
    const [splitMode, setSplitMode] = useState<CompanionMode>(() => (initialCompanionBook ? 'book' : 'notes'));
    const [draft, setDraft] = useState('');
    const [savingContent, setSavingContent] = useState(false);
    const [biEditMode, setBiEditMode] = useState(false);
    const [biModal, setBiModal] = useState<{
        start: number;
        end: number;
        origRaw: string;
        origText: string;
        transDraft: string;
    } | null>(null);
    const [biRetranslating, setBiRetranslating] = useState(false);
    const [biSaving, setBiSaving] = useState(false);

    // Highlights & selection popover state
    const [selPopover, setSelPopover] = useState<{
        quote: string;
        pageIndex: number;
        pageLabel: string;
        top: number;
        left: number;
    } | null>(null);
    const [hlDraft, setHlDraft] = useState<{
        id?: string;
        quote: string;
        note: string;
        color: HighlightColor;
        pageIndex: number;
        pageLabel: string;
    } | null>(null);
    const [hlBusy, setHlBusy] = useState(false);

    // Offline TTS (Web Speech API) state
    const [ttsOpen, setTtsOpen] = useState(false);
    const [ttsPlaying, setTtsPlaying] = useState(false);
    const [ttsPaused, setTtsPaused] = useState(false);
    const [ttsRate, setTtsRate] = useState(1);
    const [ttsVoices, setTtsVoices] = useState<SpeechSynthesisVoice[]>([]);
    const [ttsVoiceURI, setTtsVoiceURI] = useState('');
    const [ttsStatus, setTtsStatus] = useState({ index: 0, total: 0 });
    const ttsQueueRef = useRef<HTMLElement[]>([]);
    const ttsIndexRef = useRef(0);
    const ttsActiveRef = useRef(false);
    const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

    const bookHighlights = studyRecord?.highlights ?? [];
    const bookBookmarks = studyRecord?.bookmarks ?? [];

    useEffect(() => {
        if (typeof readerFontSize === 'number' && readerFontSize >= 70 && readerFontSize !== fontSize) {
            setFontSize(readerFontSize);
        }
    }, [readerFontSize]);

    selPopoverOpenRef.current = Boolean(selPopover);
    activeSectionRef.current = activeSection;

    const cancelScrollAnimation = useCallback(() => {
        if (scrollAnimRafRef.current) {
            cancelAnimationFrame(scrollAnimRafRef.current);
            scrollAnimRafRef.current = 0;
        }
        if (scrollSettleTimerRef.current) {
            clearTimeout(scrollSettleTimerRef.current);
            scrollSettleTimerRef.current = null;
        }
    }, []);

    const rebuildOffsetCache = useCallback(() => {
        const container = contentRef.current;
        if (!container) return;
        const cTop = container.getBoundingClientRect().top;
        const sTop = container.scrollTop;
        pageOffsetsRef.current = pageElsRef.current.map(
            (el) => sTop + (el.getBoundingClientRect().top - cTop)
        );
        headingOffsetsRef.current = headingElsRef.current.map(
            (el) => sTop + (el.getBoundingClientRect().top - cTop)
        );
        offsetsDirtyRef.current = false;
    }, []);

    const updateTypo = useCallback((patch: Partial<ReaderTypography>) => {
        setTypo((current) => {
            const next: ReaderTypography = {
                width: Math.min(1240, Math.max(600, patch.width ?? current.width)),
                lineHeight: Math.min(2.8, Math.max(1.5, patch.lineHeight ?? current.lineHeight)),
                margin: Math.min(84, Math.max(16, patch.margin ?? current.margin))
            };
            try {
                localStorage.setItem(TYPO_KEY, JSON.stringify(next));
            } catch {
                // ignore
            }
            return next;
        });
        offsetsDirtyRef.current = true;
    }, []);

    const resetTypo = useCallback(() => {
        setTypo(DEFAULT_TYPO);
        try {
            localStorage.setItem(TYPO_KEY, JSON.stringify(DEFAULT_TYPO));
        } catch {
            // ignore
        }
        offsetsDirtyRef.current = true;
    }, []);

    const switchReadingMode = useCallback(
        (nextMode: ReadingMode) => {
            if (nextMode === readingMode) return;
            const currentIdx = Math.min(Math.max(0, pages.length - 1), Math.max(0, pageIndexRef.current));
            setReadingMode(nextMode);
            try {
                localStorage.setItem(READING_MODE_KEY, nextMode);
            } catch {
                // ignore
            }
            if (nextMode === 'paged') {
                setPagedIndex(currentIdx);
                if (contentRef.current) contentRef.current.scrollTop = 0;
            } else {
                pendingJumpRef.current = { pageIndex: pagedIndex };
            }
            offsetsDirtyRef.current = true;
        },
        [readingMode, pages.length, pagedIndex]
    );

    const remainingWordsFor = useCallback(
        (pageIdx: number, ratio: number) => {
            if (!pageWordStats.total) return 0;
            if (readingMode === 'paged') {
                const alreadyRead = pageWordStats.cumulative[pageIdx] ?? 0;
                return Math.max(0, pageWordStats.total - alreadyRead);
            }
            return Math.max(0, Math.round(pageWordStats.total * (1 - ratio)));
        },
        [pageWordStats, readingMode]
    );

    const syncScrollVisuals = useCallback(
        (scrollTop: number, max: number, pageIdx: number) => {
            const totalPages = pages.length || 1;
            const activePageIdx = readingMode === 'paged' ? pagedIndex : pageIdx;
            const clampedPage = Math.min(totalPages, Math.max(1, activePageIdx + 1));
            const ratio =
                readingMode === 'paged'
                    ? totalPages > 1
                        ? activePageIdx / (totalPages - 1)
                        : 1
                    : max > 0
                      ? Math.min(1, Math.max(0, scrollTop / max))
                      : 0;
            const pct = ratio * 100;
            progressRef.current = pct;

            if (progressBarRef.current) {
                progressBarRef.current.style.transform = `scaleX(${ratio.toFixed(5)})`;
            }
            const roundedPct = Math.round(pct);
            if (navPctRef.current) {
                navPctRef.current.textContent = `${faNumber(roundedPct)}٪`;
            }
            if (navPageRef.current) {
                navPageRef.current.textContent = `${faNumber(clampedPage)} / ${faNumber(totalPages)}`;
            }
            const etaText = formatRemainingMinutes(remainingWordsFor(activePageIdx, ratio));
            if (navEtaRef.current) {
                navEtaRef.current.textContent = etaText;
            }
            if (navTopBtnRef.current) {
                navTopBtnRef.current.disabled =
                    readingMode === 'paged' ? activePageIdx <= 0 : scrollTop <= 4;
            }
            if (navBottomBtnRef.current) {
                navBottomBtnRef.current.disabled =
                    readingMode === 'paged'
                        ? activePageIdx >= totalPages - 1
                        : max <= 4 || scrollTop >= max - 4;
            }
            if (scrubberInputRef.current && !isScrubbingRef.current) {
                scrubberInputRef.current.value = String(Math.round(ratio * 1000));
            }
            if (scrubberLabelRef.current && !isScrubbingRef.current) {
                scrubberLabelRef.current.textContent = `صفحهٔ ${faNumber(clampedPage)} از ${faNumber(totalPages)} · ${faNumber(roundedPct)}٪ · ${etaText}`;
            }
        },
        [pages.length, readingMode, pagedIndex, remainingWordsFor]
    );

    const smoothScrollTo = useCallback(
        (rawTargetTop: number, options?: { instant?: boolean; duration?: number; onDone?: () => void }) => {
            const container = contentRef.current;
            if (!container) return;
            cancelScrollAnimation();

            const max = Math.max(0, container.scrollHeight - container.clientHeight);
            const targetTop = Math.min(max, Math.max(0, rawTargetTop));
            const startTop = container.scrollTop;
            const distance = targetTop - startTop;

            if (
                options?.instant ||
                prefersReducedMotion() ||
                Math.abs(distance) < 4
            ) {
                container.scrollTop = targetTop;
                options?.onDone?.();
                return;
            }

            const absDist = Math.abs(distance);
            const duration =
                options?.duration ??
                Math.min(460, Math.max(180, Math.round(160 + Math.sqrt(absDist) * 5.2)));
            const startTime = performance.now();

            const tick = (now: number) => {
                const elapsed = now - startTime;
                const t = Math.min(1, elapsed / duration);
                // Smooth cubic ease-out for crisp, responsive feel
                const eased = 1 - Math.pow(1 - t, 3);
                container.scrollTop = startTop + distance * eased;
                if (t < 1) {
                    scrollAnimRafRef.current = requestAnimationFrame(tick);
                } else {
                    scrollAnimRafRef.current = 0;
                    options?.onDone?.();
                }
            };
            scrollAnimRafRef.current = requestAnimationFrame(tick);
        },
        [cancelScrollAnimation]
    );

    const scrollToElement = useCallback(
        (target: HTMLElement | null, options?: { offset?: number; center?: boolean; instant?: boolean }) => {
            const container = contentRef.current;
            if (!target || !container) return;
            const computeTop = () => {
                const relTop = getRelativeTop(target, container);
                if (options?.center) {
                    const elHeight = target.getBoundingClientRect().height;
                    return Math.max(0, relTop - (container.clientHeight - elHeight) / 2);
                }
                return Math.max(0, relTop - (options?.offset ?? 24));
            };

            const firstTarget = computeTop();
            smoothScrollTo(firstTarget, {
                instant: options?.instant,
                onDone: () => {
                    if (!isLargeBook) return;
                    // For very large books using content-visibility: auto, re-check once after render settles.
                    scrollSettleTimerRef.current = setTimeout(() => {
                        scrollSettleTimerRef.current = null;
                        if (!contentRef.current || !target.isConnected) return;
                        const corrected = computeTop();
                        if (Math.abs(contentRef.current.scrollTop - corrected) > 28) {
                            contentRef.current.scrollTop = corrected;
                            offsetsDirtyRef.current = true;
                        }
                    }, 90);
                }
            });
        },
        [isLargeBook, smoothScrollTo]
    );

    const flushCurrentPosition = useCallback(() => {
        try {
            localStorage.setItem(
                positionKey,
                JSON.stringify({
                    scrollTop: Math.max(0, Math.round(scrollRef.current)),
                    pageIndex: pageIndexRef.current,
                    progress: Math.min(100, Math.max(0, Math.round(progressRef.current)))
                })
            );
        } catch {
            // ignore storage errors
        }
        onSavePositionRef.current?.(
            {
                scrollTop: scrollRef.current,
                pageIndex: pageIndexRef.current,
                progress: progressRef.current
            },
            true
        );
    }, [positionKey]);

    useEffect(() => {
        const previousTitle = document.title;
        document.title = `${title} — مطالعه`;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        // Focus the reading viewport so keyboard scrolling works right away.
        const focusFrame = requestAnimationFrame(() => {
            if (!document.activeElement || document.activeElement === document.body) {
                contentRef.current?.focus({ preventScroll: true });
            }
        });

        const handleVisibility = () => {
            if (document.visibilityState === 'hidden') flushCurrentPosition();
        };
        window.addEventListener('pagehide', flushCurrentPosition);
        document.addEventListener('visibilitychange', handleVisibility);

        return () => {
            cancelAnimationFrame(focusFrame);
            window.removeEventListener('pagehide', flushCurrentPosition);
            document.removeEventListener('visibilitychange', handleVisibility);
            cancelScrollAnimation();
            if (navIdleTimerRef.current) clearTimeout(navIdleTimerRef.current);
            document.title = previousTitle;
            document.body.style.overflow = previousOverflow;
            flushCurrentPosition();
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
                ttsActiveRef.current = false;
                window.speechSynthesis.cancel();
            }
        };
    }, [title, flushCurrentPosition, cancelScrollAnimation]);

    useEffect(() => {
        if (isAudioPlaying) setAudioBarOpen(true);
    }, [isAudioPlaying]);

    useEffect(() => {
        if (readingMode === 'paged') {
            pageIndexRef.current = pagedIndex;
            const container = contentRef.current;
            if (container) {
                container.scrollTop = 0;
                scrollRef.current = 0;
            }
            syncScrollVisuals(0, 0, pagedIndex);
            onSavePositionRef.current?.({
                scrollTop: 0,
                pageIndex: pagedIndex,
                progress: progressRef.current
            });
        } else if (pendingJumpRef.current) {
            const target = pendingJumpRef.current;
            pendingJumpRef.current = null;
            if (isWindowed && Math.abs(target.pageIndex - windowCenterRef.current) >= VIRTUAL_WINDOW_SHIFT) {
                windowCenterRef.current = target.pageIndex;
                setWindowCenter(target.pageIndex);
            }
            requestAnimationFrame(() => {
                rebuildOffsetCache();
                const pageEl = pageElsRef.current[target.pageIndex];
                if (pageEl) {
                    scrollToElement(pageEl, { offset: 16, instant: true });
                }
            });
        }
    }, [readingMode, pagedIndex, isWindowed, syncScrollVisuals, rebuildOffsetCache, scrollToElement]);

    useEffect(() => {
        setCollapsed(collapseDeeperLevels(buildTocTree(toc)));
        setActiveSection(-1);
    }, [toc]);

    useLayoutEffect(() => {
        const container = contentRef.current;
        if (!container) return;
        const pageEls = Array.from(container.querySelectorAll<HTMLElement>('.book-page'));
        const headings = Array.from(
            container.querySelectorAll<HTMLElement>(
                '.book-page:not(.is-placeholder) .book-page__body h1, .book-page:not(.is-placeholder) .book-page__body h2, .book-page:not(.is-placeholder) .book-page__body h3, .book-page:not(.is-placeholder) .book-page__body h4, .book-page:not(.is-placeholder) .book-page__body h5, .book-page:not(.is-placeholder) .book-page__body h6'
            )
        );
        // Map visible headings to their exact TOC ids so active-section tracking works inside the window
        if (toc.length && headings.length) {
            const tocByPage = new Map<number, TocItem[]>();
            for (const item of toc) {
                const list = tocByPage.get(item.pageIndex);
                if (list) list.push(item);
                else tocByPage.set(item.pageIndex, [item]);
            }
            const pageSeen = new Map<number, number>();
            for (const heading of headings) {
                const pageEl = heading.closest('.book-page') as HTMLElement | null;
                const pageIdx = Number(pageEl?.dataset.index ?? -1);
                const localIdx = pageSeen.get(pageIdx) ?? 0;
                pageSeen.set(pageIdx, localIdx + 1);
                const entry = tocByPage.get(pageIdx)?.[localIdx];
                if (entry && heading.id !== entry.id) {
                    heading.id = entry.id;
                }
            }
        }
        pageElsRef.current = pageEls;
        headingElsRef.current = headings;
        offsetsDirtyRef.current = true;
        rebuildOffsetCache();
        syncScrollVisuals(
            container.scrollTop,
            Math.max(0, container.scrollHeight - container.clientHeight),
            pageIndexRef.current
        );
    }, [pages, toc, windowRange, readingMode, pagedIndex, rebuildOffsetCache, syncScrollVisuals]);

    // Invalidate cached layout offsets when text reflows (resize, zoom, split-pane, sidebar).
    useEffect(() => {
        const wrap = pagesWrapRef.current;
        if (!wrap || typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(() => {
            offsetsDirtyRef.current = true;
            const container = contentRef.current;
            if (!container) return;
            syncScrollVisuals(
                container.scrollTop,
                Math.max(0, container.scrollHeight - container.clientHeight),
                pageIndexRef.current
            );
        });
        ro.observe(wrap);
        return () => ro.disconnect();
    }, [syncScrollVisuals]);

    useEffect(() => {
        offsetsDirtyRef.current = true;
    }, [fontSize, tocOpen, splitOpen, inlineEditOpen]);

    useLayoutEffect(() => {
        const container = contentRef.current;
        if (!container || positionRestoredRef.current) return;
        if (initialTarget || typeof initialHeadingIndex === 'number') {
            positionRestoredRef.current = true;
            return;
        }
        const frame = requestAnimationFrame(() => {
            positionRestoredRef.current = true;
            const serverTop = studyRecord?.position?.scrollTop ?? 0;
            const localRaw = localStorage.getItem(positionKey) || '0';
            let localTop = 0;
            if (localRaw.trim().startsWith('{')) {
                try {
                    localTop = Number((JSON.parse(localRaw) as { scrollTop?: number }).scrollTop || 0);
                } catch {
                    localTop = 0;
                }
            } else {
                localTop = Number(localRaw) || 0;
            }
            const saved = serverTop > 0 ? serverTop : localTop;
            if (container && saved > 0) {
                restoringScrollRef.current = true;
                const max = Math.max(0, container.scrollHeight - container.clientHeight);
                container.scrollTop = Math.min(max, Math.max(0, saved));
                scrollRef.current = container.scrollTop;
                rebuildOffsetCache();
                const pageIdx = Math.max(0, findActiveOffsetIndex(pageOffsetsRef.current, container.scrollTop + 140));
                pageIndexRef.current = pageIdx;
                const nextActive = findActiveOffsetIndex(headingOffsetsRef.current, container.scrollTop + 100);
                if (nextActive >= 0) setActiveSection(nextActive);
                syncScrollVisuals(container.scrollTop, max, pageIdx);
                requestAnimationFrame(() => {
                    restoringScrollRef.current = false;
                });
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [pages, positionKey, initialTarget, initialHeadingIndex, studyRecord?.position?.scrollTop, rebuildOffsetCache, syncScrollVisuals]);

    const updateScroll = useCallback(() => {
        const container = contentRef.current;
        if (!container) return;

        const scrollTop = container.scrollTop;
        scrollRef.current = scrollTop;
        const max = Math.max(0, container.scrollHeight - container.clientHeight);

        if (offsetsDirtyRef.current) {
            rebuildOffsetCache();
        }

        const pageIdx =
            readingMode === 'paged'
                ? pagedIndex
                : Math.max(0, findActiveOffsetIndex(pageOffsetsRef.current, scrollTop + 140));
        pageIndexRef.current = pageIdx;

        if (isWindowed && Math.abs(pageIdx - windowCenterRef.current) >= VIRTUAL_WINDOW_SHIFT) {
            windowCenterRef.current = pageIdx;
            setWindowCenter(pageIdx);
        }

        syncScrollVisuals(scrollTop, max, pageIdx);

        if (headingOffsetsRef.current.length) {
            const current = findActiveOffsetIndex(headingOffsetsRef.current, scrollTop + 100);
            if (current >= 0 && headingElsRef.current[current]) {
                const headingId = headingElsRef.current[current].id;
                const matchedIdx = headingId.startsWith('reader-sec-')
                    ? Number(headingId.slice(11))
                    : current;
                if (Number.isFinite(matchedIdx) && matchedIdx >= 0 && matchedIdx !== activeSectionRef.current) {
                    activeSectionRef.current = matchedIdx;
                    setActiveSection(matchedIdx);
                }
            }
        }

        if (selPopoverOpenRef.current) {
            selPopoverOpenRef.current = false;
            setSelPopover(null);
        }

        // Briefly highlight the floating scroll navigator while actively scrolling
        if (navRef.current) {
            navRef.current.classList.add('is-scrolling');
            if (navIdleTimerRef.current) clearTimeout(navIdleTimerRef.current);
            navIdleTimerRef.current = setTimeout(() => {
                navRef.current?.classList.remove('is-scrolling');
            }, 1400);
        }

        if (!restoringScrollRef.current && scrollTop > 10) {
            onSavePositionRef.current?.({
                scrollTop,
                pageIndex: pageIdx,
                progress: progressRef.current
            });
        }
    }, [rebuildOffsetCache, syncScrollVisuals, readingMode, pagedIndex, isWindowed]);

    useEffect(() => {
        const container = contentRef.current;
        if (!container) return;
        let frame = 0;
        const handler = () => {
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                updateScroll();
            });
        };
        const stopAnim = () => {
            cancelScrollAnimation();
        };
        container.addEventListener('scroll', handler, { passive: true });
        container.addEventListener('wheel', stopAnim, { passive: true });
        container.addEventListener('touchstart', stopAnim, { passive: true });
        container.addEventListener('pointerdown', stopAnim, { passive: true });
        return () => {
            container.removeEventListener('scroll', handler);
            container.removeEventListener('wheel', stopAnim);
            container.removeEventListener('touchstart', stopAnim);
            container.removeEventListener('pointerdown', stopAnim);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [updateScroll, cancelScrollAnimation]);

    // Gently keep the active TOC row visible inside the TOC sidebar without moving the book.
    useEffect(() => {
        if (!tocOpen || sidebarTab !== 'toc' || activeSection < 0) return;
        const list = tocListRef.current;
        if (!list) return;
        const activeRow = list.querySelector<HTMLElement>('.toc-row.is-active');
        if (!activeRow) return;
        const listRect = list.getBoundingClientRect();
        const rowRect = activeRow.getBoundingClientRect();
        if (rowRect.top < listRect.top + 8) {
            list.scrollTop -= listRect.top + 8 - rowRect.top;
        } else if (rowRect.bottom > listRect.bottom - 8) {
            list.scrollTop += rowRect.bottom - (listRect.bottom - 8);
        }
    }, [activeSection, tocOpen, sidebarTab]);

    useEffect(() => {
        if (!scrubberOpen) {
            isScrubbingRef.current = false;
            return;
        }
        const container = contentRef.current;
        if (container) {
            const max = Math.max(0, container.scrollHeight - container.clientHeight);
            syncScrollVisuals(container.scrollTop, max, pageIndexRef.current);
        }
        const release = () => {
            isScrubbingRef.current = false;
        };
        window.addEventListener('pointerup', release);
        window.addEventListener('pointercancel', release);
        return () => {
            window.removeEventListener('pointerup', release);
            window.removeEventListener('pointercancel', release);
        };
    }, [scrubberOpen, syncScrollVisuals]);

    useEffect(() => {
        const handler = () => setFullscreen(document.fullscreenElement === overlayRef.current);
        document.addEventListener('fullscreenchange', handler);
        return () => document.removeEventListener('fullscreenchange', handler);
    }, []);

    const clearSearchMarks = useCallback(() => {
        const container = contentRef.current;
        if (container) {
            container.querySelectorAll('mark.reader-hit').forEach((mark) => {
                const parent = mark.parentNode;
                if (!parent) return;
                while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
                parent.removeChild(mark);
                parent.normalize();
            });
        }
        marksRef.current = [];
        setSearchState({ index: -1, total: 0 });
        setSearchHits([]);
    }, []);

    const goToMark = useCallback(
        (index: number, marks = marksRef.current) => {
            if (!marks.length) return;
            const normalized = ((index % marks.length) + marks.length) % marks.length;
            marks.forEach((mark, position) => mark.classList.toggle('is-active', position === normalized));
            scrollToElement(marks[normalized], { center: true });
            setSearchState({ index: normalized, total: marks.length });
        },
        [scrollToElement]
    );

    const runSearch = useCallback(
        (raw: string) => {
            const container = contentRef.current;
            if (!container) return;
            clearSearchMarks();
            const pattern = buildHighlightPattern(raw);
            if (!pattern) return;

            const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    const parent = (node as Text).parentElement;
                    if (!parent) return NodeFilter.FILTER_REJECT;
                    if (parent.closest('mark.reader-hit') || parent.closest('script')) return NodeFilter.FILTER_REJECT;
                    if (bilingualDisplay === 'translated' && parent.closest('.bi-orig')) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    if (bilingualDisplay === 'original' && parent.closest('.bi-trans')) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    return NodeFilter.FILTER_ACCEPT;
                }
            });
            const textNodes: Text[] = [];
            while (walker.nextNode()) textNodes.push(walker.currentNode as Text);

            const marks: HTMLElement[] = [];
            const snippets: ReaderSearchHit[] = [];
            for (const node of textNodes) {
                const text = node.textContent || '';
                if (!text.trim()) continue;
                pattern.lastIndex = 0;
                const fragment = document.createDocumentFragment();
                let lastIndex = 0;
                let matched = false;
                let match: RegExpExecArray | null;
                const pageEl = node.parentElement?.closest('.book-page') as HTMLElement | null;
                const pageIdx = Number(pageEl?.dataset.index || 0);
                const pageLabel = pageEl?.dataset.label || `صفحهٔ ${faNumber(pageIdx + 1)}`;

                while ((match = pattern.exec(text))) {
                    if (!match[0].length) {
                        pattern.lastIndex += 1;
                        continue;
                    }
                    matched = true;
                    if (match.index > lastIndex) {
                        fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
                    }
                    const mark = document.createElement('mark');
                    mark.className = 'reader-hit';
                    mark.textContent = match[0];
                    fragment.appendChild(mark);
                    const hitIndex = marks.length;
                    marks.push(mark);

                    if (snippets.length < MAX_SEARCH_SNIPPETS) {
                        const bStart = Math.max(0, match.index - 28);
                        const aEnd = Math.min(text.length, match.index + match[0].length + 34);
                        snippets.push({
                            index: hitIndex,
                            pageIndex: pageIdx,
                            pageLabel,
                            before: (bStart > 0 ? '…' : '') + text.slice(bStart, match.index).replace(/\s+/g, ' '),
                            match: match[0],
                            after: text.slice(match.index + match[0].length, aEnd).replace(/\s+/g, ' ') + (aEnd < text.length ? '…' : '')
                        });
                    }
                    lastIndex = match.index + match[0].length;
                }
                if (!matched) continue;
                if (lastIndex < text.length) fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
                node.parentNode?.replaceChild(fragment, node);
            }

            marksRef.current = marks;
            setSearchHits(snippets);
            if (!marks.length) {
                setSearchState({ index: -1, total: 0 });
                return;
            }
            if (initialTarget) {
                setSearchState({ index: 0, total: marks.length });
            } else {
                goToMark(0, marks);
            }
        },
        [clearSearchMarks, goToMark, initialTarget, bilingualDisplay]
    );

    useEffect(() => {
        const timer = setTimeout(() => {
            if (searchInput.trim()) runSearch(searchInput);
            else {
                clearSearchMarks();
                setSearchHitsOpen(false);
            }
        }, 200);
        return () => clearTimeout(timer);
    }, [searchInput, runSearch, clearSearchMarks, readingMode, pagedIndex]);

    const goToPagedIndex = useCallback(
        (next: number) => {
            if (!pages.length) return;
            const clamped = Math.min(pages.length - 1, Math.max(0, next));
            setPagedIndex(clamped);
            pageIndexRef.current = clamped;
            if (contentRef.current) contentRef.current.scrollTop = 0;
        },
        [pages.length]
    );

    const initialTargetAppliedRef = useRef<string | null>(null);
    useEffect(() => {
        if (!initialTarget) {
            initialTargetAppliedRef.current = null;
            return;
        }
        const key = `${initialTarget.pageIndex}:${initialTarget.matchIndex}:${initialTarget.text || ''}:${initialTarget.context || ''}`;
        if (readingMode === 'paged' && pagedIndex !== initialTarget.pageIndex && initialTargetAppliedRef.current !== key) {
            initialTargetAppliedRef.current = key;
            goToPagedIndex(initialTarget.pageIndex);
            return;
        }
        if (isWindowed && windowRange && (initialTarget.pageIndex < windowRange[0] || initialTarget.pageIndex > windowRange[1])) {
            windowCenterRef.current = initialTarget.pageIndex;
            setWindowCenter(initialTarget.pageIndex);
            return;
        }
        const timer = setTimeout(() => {
            const container = contentRef.current;
            if (!container) return;
            const pageEl = container.querySelector<HTMLElement>(`.book-page[data-index="${initialTarget.pageIndex}"]`);
            const pageMarks = marksRef.current.filter(
                (mark) => Number(mark.closest('.book-page')?.getAttribute('data-index')) === initialTarget.pageIndex
            );

            let chosen: HTMLElement | undefined;
            const context = normalizeTerm((initialTarget.context || '').replace(/…/g, ' '));
            if (pageEl && context) {
                const at = normalizeTerm(pageEl.textContent || '').indexOf(context);
                if (at >= 0) {
                    let bestDistance = Number.POSITIVE_INFINITY;
                    for (const mark of pageMarks) {
                        const range = document.createRange();
                        range.setStart(pageEl, 0);
                        range.setEndBefore(mark);
                        const distance = Math.abs(normalizeTerm(range.toString()).length - at);
                        if (distance < bestDistance) {
                            bestDistance = distance;
                            chosen = mark;
                        }
                    }
                }
            }

            const hint = (initialTarget.text || '').trim();
            if (!chosen && hint && normalizeTerm(hint)) {
                chosen = pageMarks.find((mark) => matchesFolded(mark.textContent || '', hint));
            }
            if (!chosen && pageMarks.length) {
                chosen = pageMarks[Math.min(Math.max(0, initialTarget.matchIndex), pageMarks.length - 1)];
            }

            if (chosen) {
                goToMark(marksRef.current.indexOf(chosen));
                const flashTarget = chosen;
                flashTarget.classList.add('is-flash');
                setTimeout(() => flashTarget.classList.remove('is-flash'), 2400);
                return;
            }

            if (!pageEl) return;
            scrollToElement(pageEl, { offset: 16 });
            pageEl.classList.add('flash');
            setTimeout(() => pageEl.classList.remove('flash'), 2400);
        }, 420);
        return () => clearTimeout(timer);
    }, [initialTarget, goToMark, scrollToElement, readingMode, pagedIndex, goToPagedIndex, isWindowed, windowRange]);

    const tocTree = useMemo(() => buildTocTree(toc), [toc]);

    const collapsibleIds = useMemo(() => {
        const ids: string[] = [];
        const walk = (nodes: TocNode[]) => {
            nodes.forEach((node) => {
                if (node.children.length) ids.push(node.id);
                walk(node.children);
            });
        };
        walk(tocTree);
        return ids;
    }, [tocTree]);

    const allCollapsed =
        collapsibleIds.length > 0 && collapsibleIds.every((id) => collapsed.has(id));

    const toggleTocNode = useCallback((id: string) => {
        setCollapsed((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    const toggleAllToc = useCallback(() => {
        setCollapsed(allCollapsed ? new Set() : new Set(collapsibleIds));
    }, [allCollapsed, collapsibleIds]);

    const scrollToSection = useCallback(
        (index: number) => {
            const item = toc[index];
            if (!item) return;
            if (readingMode === 'paged') {
                goToPagedIndex(item.pageIndex);
                activeSectionRef.current = index;
                setActiveSection(index);
                requestAnimationFrame(() => {
                    const target = document.getElementById(item.id);
                    if (target) scrollToElement(target, { offset: 24 });
                });
                return;
            }
            if (isWindowed && windowRange && (item.pageIndex < windowRange[0] || item.pageIndex > windowRange[1])) {
                windowCenterRef.current = item.pageIndex;
                setWindowCenter(item.pageIndex);
                activeSectionRef.current = index;
                setActiveSection(index);
                setTimeout(() => {
                    const pageEl = contentRef.current?.querySelector<HTMLElement>(
                        `.book-page[data-index="${item.pageIndex}"]`
                    );
                    const target =
                        document.getElementById(item.id) ||
                        pageEl?.querySelectorAll<HTMLElement>('.book-page__body h1, .book-page__body h2, .book-page__body h3, .book-page__body h4, .book-page__body h5, .book-page__body h6')[item.localIndex] ||
                        pageEl ||
                        null;
                    if (target) scrollToElement(target, { offset: 24, instant: true });
                }, 40);
                return;
            }
            const pageEl = contentRef.current?.querySelector<HTMLElement>(
                `.book-page[data-index="${item.pageIndex}"]`
            );
            const target =
                document.getElementById(item.id) ||
                pageEl?.querySelectorAll<HTMLElement>('.book-page__body h1, .book-page__body h2, .book-page__body h3, .book-page__body h4, .book-page__body h5, .book-page__body h6')[item.localIndex] ||
                pageEl ||
                null;
            if (!target) return;
            scrollToElement(target, { offset: 24 });
            activeSectionRef.current = index;
            setActiveSection(index);
        },
        [toc, scrollToElement, readingMode, goToPagedIndex, isWindowed, windowRange]
    );

    const scrollToTop = useCallback(() => {
        if (readingMode === 'paged') {
            goToPagedIndex(0);
            return;
        }
        if (isWindowed && windowCenterRef.current > VIRTUAL_WINDOW_BUFFER) {
            windowCenterRef.current = 0;
            setWindowCenter(0);
        }
        smoothScrollTo(0);
    }, [smoothScrollTo, readingMode, goToPagedIndex, isWindowed]);

    const scrollToBottom = useCallback(() => {
        if (readingMode === 'paged') {
            goToPagedIndex(pages.length - 1);
            return;
        }
        if (isWindowed && windowCenterRef.current < pages.length - 1 - VIRTUAL_WINDOW_BUFFER) {
            const last = Math.max(0, pages.length - 1);
            windowCenterRef.current = last;
            setWindowCenter(last);
        }
        const container = contentRef.current;
        if (!container) return;
        smoothScrollTo(Math.max(0, container.scrollHeight - container.clientHeight));
    }, [smoothScrollTo, readingMode, goToPagedIndex, pages.length, isWindowed]);

    const syncAudioChapterToReader = useCallback(() => {
        if (!linkedAudio) return;
        const track = linkedAudio.tracks[audioTrackIndex] || linkedAudio.tracks[0];
        if (!track) return;
        const matched = matchChapterToHeading(track.title, audioTrackIndex, markdownHeadings);
        if (matched) {
            scrollToSection(matched.index);
            notify(`متن به «${matched.text}» هماهنگ شد.`, 'info');
        } else {
            notify('فصل متناظر با این بخش صوتی در فهرست کتاب پیدا نشد.', 'info');
        }
    }, [linkedAudio, audioTrackIndex, markdownHeadings, scrollToSection, notify]);

    // Jump to synced heading index (e.g. from Audiobook chapter sync)
    useEffect(() => {
        if (typeof initialHeadingIndex !== 'number' || initialHeadingIndex < 0 || !toc.length) return;
        const targetIdx = Math.min(toc.length - 1, initialHeadingIndex);
        const timer = setTimeout(() => {
            scrollToSection(targetIdx);
            const headingEl = document.getElementById(toc[targetIdx].id);
            if (headingEl) {
                headingEl.classList.add('flash');
                setTimeout(() => headingEl.classList.remove('flash'), 2200);
            }
        }, 280);
        return () => clearTimeout(timer);
    }, [initialHeadingIndex, toc, scrollToSection]);

    // Paint saved highlights using normalized multi-node matching (survives inline markup & light edits).
    useEffect(() => {
        const container = contentRef.current;
        if (!container) return;

        // Clear existing highlight marks first
        container.querySelectorAll('mark.reader-hl').forEach((mark) => {
            const parent = mark.parentNode;
            if (!parent) return;
            while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
            parent.removeChild(mark);
            parent.normalize();
        });

        if (!bookHighlights.length) return;

        for (const hl of bookHighlights) {
            const rawQuote = (hl.quote || '').trim();
            if (rawQuote.length < 2) continue;

            const candidateScopes: HTMLElement[] = [];
            const exactPage = container.querySelector<HTMLElement>(
                `.book-page[data-index="${hl.pageIndex}"] .book-page__body`
            );
            if (exactPage) candidateScopes.push(exactPage);

            if (readingMode === 'scroll') {
                const prevPage = container.querySelector<HTMLElement>(
                    `.book-page[data-index="${hl.pageIndex - 1}"] .book-page__body`
                );
                const nextPage = container.querySelector<HTMLElement>(
                    `.book-page[data-index="${hl.pageIndex + 1}"] .book-page__body`
                );
                if (prevPage) candidateScopes.push(prevPage);
                if (nextPage) candidateScopes.push(nextPage);
                if (!isLargeBook && !isWindowed) {
                    candidateScopes.push(container);
                }
            }

            let painted = false;
            for (const scope of candidateScopes) {
                for (const ignoreZwnj of [false, true]) {
                    const { text, map } = buildNormalizedTextMap(scope, bilingualDisplay, ignoreZwnj);
                    const matchRange = findQuoteRangeInMap(text, rawQuote, ignoreZwnj);
                    if (matchRange && applyHighlightToMap(map, matchRange, hl)) {
                        painted = true;
                        break;
                    }
                }
                if (painted) break;
            }
        }
    }, [bookHighlights, pages, bilingualDisplay, readingMode, pagedIndex, isLargeBook, isWindowed, windowRange]);

    // Load available speechSynthesis voices for offline TTS
    useEffect(() => {
        if (!ttsSupported) return;
        const loadVoices = () => {
            const list = window.speechSynthesis.getVoices();
            setTtsVoices(list);
            setTtsVoiceURI((prev) => {
                if (prev && list.some((v) => v.voiceURI === prev)) return prev;
                const fa = list.find((v) => /^fa\b/i.test(v.lang));
                const ar = list.find((v) => /^ar\b/i.test(v.lang));
                return (fa || ar || list[0])?.voiceURI || '';
            });
        };
        loadVoices();
        window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
        return () => {
            window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
        };
    }, [ttsSupported]);

    const clearTtsHighlight = useCallback(() => {
        const container = contentRef.current;
        if (!container) return;
        container.querySelectorAll('.is-tts-active').forEach((el) => el.classList.remove('is-tts-active'));
    }, []);

    const stopTts = useCallback(() => {
        ttsActiveRef.current = false;
        if (ttsSupported) window.speechSynthesis.cancel();
        clearTtsHighlight();
        setTtsPlaying(false);
        setTtsPaused(false);
    }, [clearTtsHighlight, ttsSupported]);

    const collectTtsBlocks = useCallback((): HTMLElement[] => {
        const container = contentRef.current;
        if (!container) return [];
        const raw = Array.from(
            container.querySelectorAll<HTMLElement>(
                '.book-page__body h1, .book-page__body h2, .book-page__body h3, .book-page__body h4, .book-page__body p, .book-page__body li, .book-page__body blockquote'
            )
        );
        return raw.filter((el) => {
            if (el.closest('blockquote') && el.tagName !== 'BLOCKQUOTE') return false;
            const txt = (el.textContent || '').trim();
            return txt.length > 1;
        });
    }, []);

    const speakBlockAt = useCallback(
        (idx: number) => {
            if (!ttsSupported) return;
            const queue = ttsQueueRef.current;
            if (idx < 0 || idx >= queue.length) {
                stopTts();
                notify('خواندن صوتی متن به پایان رسید.', 'success');
                return;
            }
            const el = queue[idx];
            ttsIndexRef.current = idx;
            setTtsStatus({ index: idx, total: queue.length });
            clearTtsHighlight();
            el.classList.add('is-tts-active');
            scrollToElement(el, { center: true });

            let spokenText = '';
            if (bilingualDisplay === 'translated') {
                const trans = el.querySelectorAll('.bi-trans');
                spokenText = trans.length
                    ? Array.from(trans).map((n) => n.textContent?.trim() || '').join(' ')
                    : el.textContent || '';
            } else if (bilingualDisplay === 'original') {
                const orig = el.querySelectorAll('.bi-orig');
                spokenText = orig.length
                    ? Array.from(orig).map((n) => n.textContent?.trim() || '').join(' ')
                    : el.textContent || '';
            } else {
                spokenText = el.textContent || '';
            }
            spokenText = spokenText.replace(/\s+/g, ' ').trim();
            if (!spokenText) {
                speakBlockAt(idx + 1);
                return;
            }

            window.speechSynthesis.cancel();
            const utter = new SpeechSynthesisUtterance(spokenText);
            utter.rate = ttsRate;
            const chosenVoice = ttsVoices.find((v) => v.voiceURI === ttsVoiceURI);
            if (chosenVoice) {
                utter.voice = chosenVoice;
                utter.lang = chosenVoice.lang;
            } else {
                utter.lang = 'fa-IR';
            }
            utter.onend = () => {
                if (!ttsActiveRef.current) return;
                speakBlockAt(idx + 1);
            };
            utter.onerror = (ev) => {
                if (ev.error === 'interrupted' || ev.error === 'canceled') return;
                ttsActiveRef.current = false;
                setTtsPlaying(false);
                setTtsPaused(false);
            };
            window.speechSynthesis.speak(utter);
            setTtsPlaying(true);
            setTtsPaused(false);
        },
        [bilingualDisplay, clearTtsHighlight, notify, scrollToElement, stopTts, ttsRate, ttsSupported, ttsVoiceURI, ttsVoices]
    );

    const startOrToggleTts = () => {
        if (!ttsSupported) {
            notify('مرورگر شما از خواندن صوتی آفلاین (TTS) پشتیبانی نمی‌کند.', 'info');
            return;
        }
        setTtsOpen(true);
        if (ttsPlaying && !ttsPaused) {
            window.speechSynthesis.pause();
            setTtsPaused(true);
            return;
        }
        if (ttsPlaying && ttsPaused) {
            window.speechSynthesis.resume();
            setTtsPaused(false);
            return;
        }
        const queue = collectTtsBlocks();
        if (!queue.length) {
            notify('متنی برای خواندن صوتی پیدا نشد.', 'info');
            return;
        }
        ttsQueueRef.current = queue;
        const container = contentRef.current;
        let startIdx = 0;
        if (container) {
            const top = container.getBoundingClientRect().top;
            const visibleIdx = queue.findIndex((el) => el.getBoundingClientRect().bottom > top + 40);
            if (visibleIdx >= 0) startIdx = visibleIdx;
        }
        ttsActiveRef.current = true;
        speakBlockAt(startIdx);
    };

    const handleTextSelection = () => {
        const selection = window.getSelection();
        const container = contentRef.current;
        if (!selection || !container || selection.rangeCount === 0 || selection.isCollapsed) {
            setSelPopover(null);
            return;
        }
        const range = selection.getRangeAt(0);
        if (!container.contains(range.commonAncestorContainer)) {
            setSelPopover(null);
            return;
        }
        const text = selection.toString().replace(/\s+/g, ' ').trim();
        if (text.length < 3 || text.length > 1800) {
            setSelPopover(null);
            return;
        }
        const startEl =
            range.startContainer.nodeType === Node.ELEMENT_NODE
                ? (range.startContainer as Element)
                : range.startContainer.parentElement;
        if (!startEl?.closest('.book-page__body')) {
            setSelPopover(null);
            return;
        }
        const pageEl = startEl.closest('.book-page') as HTMLElement | null;
        const rect = range.getBoundingClientRect();
        const top = Math.max(66, Math.min(window.innerHeight - 90, rect.top - 52));
        const left = Math.max(150, Math.min(window.innerWidth - 150, rect.left + rect.width / 2));
        setSelPopover({
            quote: text,
            pageIndex: Number(pageEl?.dataset.index || pageIndexRef.current || 0),
            pageLabel: pageEl?.dataset.label || `صفحهٔ ${faNumber(pageIndexRef.current + 1)}`,
            top,
            left
        });
    };

    const quickAddHighlight = async (color: HighlightColor) => {
        if (!selPopover || !onAddHighlight) {
            notify('ذخیرهٔ هایلایت در دسترس نیست.', 'info');
            return;
        }
        try {
            await onAddHighlight({
                quote: selPopover.quote,
                note: '',
                color,
                pageIndex: selPopover.pageIndex,
                pageLabel: selPopover.pageLabel
            });
            window.getSelection()?.removeAllRanges();
            setSelPopover(null);
            notify('هایلایت ذخیره شد.', 'success');
        } catch (err) {
            notify(err instanceof Error ? err.message : 'ذخیرهٔ هایلایت انجام نشد.', 'error');
        }
    };

    const openNoteDraftFromSelection = () => {
        if (!selPopover) return;
        setHlDraft({
            quote: selPopover.quote,
            note: '',
            color: 'amber',
            pageIndex: selPopover.pageIndex,
            pageLabel: selPopover.pageLabel
        });
        window.getSelection()?.removeAllRanges();
        setSelPopover(null);
    };

    const saveHighlightDraft = async () => {
        if (!hlDraft || hlBusy) return;
        setHlBusy(true);
        try {
            if (hlDraft.id && onUpdateHighlight) {
                await onUpdateHighlight(hlDraft.id, { note: hlDraft.note.trim(), color: hlDraft.color });
                notify('یادداشت به‌روزرسانی شد.', 'success');
            } else if (onAddHighlight) {
                await onAddHighlight({
                    quote: hlDraft.quote,
                    note: hlDraft.note.trim(),
                    color: hlDraft.color,
                    pageIndex: hlDraft.pageIndex,
                    pageLabel: hlDraft.pageLabel
                });
                notify('هایلایت و یادداشت ذخیره شد.', 'success');
            }
            setHlDraft(null);
        } catch (err) {
            notify(err instanceof Error ? err.message : 'ذخیره انجام نشد.', 'error');
        } finally {
            setHlBusy(false);
        }
    };

    const deleteHighlightDraft = async () => {
        if (!hlDraft?.id || !onDeleteHighlight || hlBusy) return;
        setHlBusy(true);
        try {
            await onDeleteHighlight(hlDraft.id);
            notify('هایلایت حذف شد.', 'info');
            setHlDraft(null);
        } catch (err) {
            notify(err instanceof Error ? err.message : 'حذف انجام نشد.', 'error');
        } finally {
            setHlBusy(false);
        }
    };

    const jumpToPage = (pageIndex: number, scrollTop?: number) => {
        if (readingMode === 'paged') {
            goToPagedIndex(pageIndex);
            return;
        }
        const container = contentRef.current;
        if (!container) return;
        if (isWindowed && windowRange && (pageIndex < windowRange[0] || pageIndex > windowRange[1])) {
            windowCenterRef.current = pageIndex;
            setWindowCenter(pageIndex);
        }
        if (typeof scrollTop === 'number' && scrollTop > 0) {
            smoothScrollTo(scrollTop);
            return;
        }
        const pageEl =
            pageElsRef.current[pageIndex] ||
            container.querySelector<HTMLElement>(`.book-page[data-index="${pageIndex}"]`);
        if (pageEl) {
            scrollToElement(pageEl, { offset: 16 });
            pageEl.classList.add('flash');
            setTimeout(() => pageEl.classList.remove('flash'), 2000);
        }
    };

    const changeFont = (delta: number) => {
        const next = Math.min(180, Math.max(70, fontSize + delta));
        setFontSize(next);
        localStorage.setItem(FONT_KEY, String(next));
        onReaderFontSizeChange?.(next);
    };

    const saveBookmark = async (customLabel?: string) => {
        const position = contentRef.current?.scrollTop || 0;
        localStorage.setItem(bookmarkKey, String(position));
        setBookmark(position);
        const currentPageEl = contentRef.current?.querySelector<HTMLElement>(
            `.book-page[data-index="${pageIndexRef.current}"]`
        );
        const pageLabel =
            currentPageEl?.dataset.label || `صفحهٔ ${faNumber(pageIndexRef.current + 1)}`;
        if (onAddBookmark) {
            try {
                await onAddBookmark({
                    label: customLabel?.trim() || `${pageLabel}`,
                    pageIndex: pageIndexRef.current,
                    pageLabel,
                    scrollTop: position
                });
                setBookmarkLabel('');
                notify('نشانک جدید در سرور ذخیره شد.', 'success');
                return;
            } catch (err) {
                notify(err instanceof Error ? err.message : 'ذخیرهٔ نشانک انجام نشد.', 'error');
            }
        }
        notify('جای مطالعه ذخیره شد.');
    };

    const goToBookmark = () => {
        const latest = bookBookmarks[0];
        if (readingMode === 'paged' && typeof latest?.pageIndex === 'number') {
            goToPagedIndex(latest.pageIndex);
            return;
        }
        const target = latest?.scrollTop ?? bookmark;
        if (target === null) return;
        smoothScrollTo(target);
    };

    const toggleRead = async () => {
        try {
            await onSaveMeta(book, { ...book.frontmatter, 'خوانده شده': !read });
            notify(read ? 'کتاب به خوانده‌نشده برگشت.' : 'کتاب خوانده‌شده علامت‌گذاری شد.');
        } catch (error) {
            notify(error instanceof Error ? error.message : 'ذخیرهٔ وضعیت انجام نشد.', 'error');
        }
    };

    const copyCitation = async () => {
        const selection = window.getSelection();
        const container = contentRef.current;
        let selectedText = '';
        let pageLabel = '';

        if (selection && container && selection.rangeCount > 0 && !selection.isCollapsed) {
            const range = selection.getRangeAt(0);
            if (container.contains(range.commonAncestorContainer)) {
                selectedText = selection.toString().replace(/\s+$/, '');
                const node =
                    range.startContainer.nodeType === Node.ELEMENT_NODE
                        ? (range.startContainer as Element)
                        : range.startContainer.parentElement;
                const page = node?.closest('.book-page') as HTMLElement | null;
                pageLabel = page?.dataset.label || '';
            }
        }

        const lines = ['──────────────', `📚 نام کتاب: ${title}`];
        if (pageLabel) lines.push(`📄 صفحه: ${pageLabel}`);
        if (meta['نویسنده']) lines.push(`✍ نویسنده: ${meta['نویسنده']}`);
        if (meta['مترجم']) lines.push(`🔁 مترجم: ${meta['مترجم']}`);
        lines.push(`📍 آدرس فایل: ${book.filename}`);
        const payload = `${selectedText ? `${selectedText}\n\n` : ''}${lines.join('\n')}\n`;

        try {
            await navigator.clipboard.writeText(payload);
            notify(selectedText ? 'متن همراه با آدرس کتاب کپی شد.' : 'آدرس کتاب کپی شد.');
        } catch {
            notify('کپی انجام نشد؛ دسترسی حافظهٔ موقت را بررسی کنید.', 'error');
        }
    };

    const openContentEditor = () => {
        setDraft(content);
        setEditorOpen(true);
    };

    const saveContentEdit = async () => {
        if (savingContent) return;
        if (draft === content) {
            setEditorOpen(false);
            return;
        }
        setSavingContent(true);
        try {
            await onSaveContent(draft);
            notify('متن کتاب ذخیره شد.', 'success');
            setEditorOpen(false);
        } catch (error) {
            notify(error instanceof Error ? error.message : 'ذخیرهٔ متن کتاب انجام نشد.', 'error');
        } finally {
            setSavingContent(false);
        }
    };

    const toggleFullscreen = async () => {
        try {
            if (document.fullscreenElement === overlayRef.current) await document.exitFullscreen();
            else await overlayRef.current?.requestFullscreen();
        } catch {
            notify('نمایش تمام‌صفحه در این مرورگر در دسترس نیست.', 'info');
        }
    };

    const findBilingualMatches = useCallback((source: string) => {
        const list: { innerStart: number; innerEnd: number; inner: string; origInner: string }[] = [];
        const spanRe = /<span\b[^>]*\bclass=["'][^"']*\bbi-(orig|trans)\b[^"']*["'][^>]*>/gi;
        const closeTag = '</span>';
        let lastOrigInner = '';
        let match: RegExpExecArray | null;

        while ((match = spanRe.exec(source))) {
            const kind = match[1].toLowerCase();
            const openEnd = match.index + match[0].length;
            let cursor = openEnd;
            let depth = 1;
            while (cursor < source.length && depth > 0) {
                const nextOpen = source.indexOf('<span', cursor);
                const nextClose = source.indexOf(closeTag, cursor);
                if (nextClose < 0) break;
                if (nextOpen >= 0 && nextOpen < nextClose) {
                    depth += 1;
                    cursor = nextOpen + 5;
                } else {
                    depth -= 1;
                    cursor = nextClose + closeTag.length;
                }
            }
            if (depth !== 0) continue;
            const innerStart = openEnd;
            const innerEnd = cursor - closeTag.length;
            const inner = source.slice(innerStart, innerEnd);
            if (kind === 'orig') {
                lastOrigInner = inner;
            } else {
                list.push({ innerStart, innerEnd, inner, origInner: lastOrigInner });
                lastOrigInner = '';
            }
            spanRe.lastIndex = cursor;
        }
        return list;
    }, []);

    const normalizeLoose = (text: string) =>
        text
            .replace(/<[^>]+>/g, '')
            .replace(/[*_`~]/g, '')
            .replace(/\s+/g, ' ')
            .trim();

    const openBilingualEditorForElement = (transEl: HTMLElement) => {
        const container = contentRef.current;
        if (!container) return;
        const allDom = Array.from(container.querySelectorAll<HTMLElement>('.book-page .bi-trans'));
        const domIndex = allDom.indexOf(transEl);
        const clickedText = normalizeLoose(transEl.textContent || '');
        const occurrences = findBilingualMatches(content);
        if (!occurrences.length) return;

        let chosen = domIndex >= 0 && domIndex < occurrences.length ? occurrences[domIndex] : null;
        if (chosen && normalizeLoose(chosen.inner) !== clickedText) {
            chosen = null;
        }
        if (!chosen) {
            let bestDist = Infinity;
            occurrences.forEach((occ, idx) => {
                if (normalizeLoose(occ.inner) === clickedText) {
                    const dist = domIndex >= 0 ? Math.abs(idx - domIndex) : idx;
                    if (dist < bestDist) {
                        bestDist = dist;
                        chosen = occ;
                    }
                }
            });
        }
        if (!chosen) {
            notify('مکان دقیق این بند در متن کتاب پیدا نشد.', 'info');
            return;
        }
        const origText = normalizeLoose(chosen.origInner) ||
            (transEl.previousElementSibling?.classList.contains('bi-orig')
                ? transEl.previousElementSibling.textContent || ''
                : '');
        setBiModal({
            start: chosen.innerStart,
            end: chosen.innerEnd,
            origRaw: chosen.origInner,
            origText,
            transDraft: chosen.inner
        });
    };

    const handleContentClick = (event: React.MouseEvent) => {
        const targetEl = event.target as HTMLElement;
        const hlMark = targetEl.closest('mark.reader-hl') as HTMLElement | null;
        if (hlMark && hlMark.dataset.hlId) {
            const matched = bookHighlights.find((h) => h.id === hlMark.dataset.hlId);
            if (matched) {
                event.preventDefault();
                event.stopPropagation();
                setHlDraft({
                    id: matched.id,
                    quote: matched.quote,
                    note: matched.note,
                    color: matched.color,
                    pageIndex: matched.pageIndex,
                    pageLabel: matched.pageLabel
                });
                return;
            }
        }
        if (biEditMode || event.altKey) {
            const biTrans = targetEl.closest('.bi-trans') as HTMLElement | null;
            if (biTrans) {
                event.preventDefault();
                openBilingualEditorForElement(biTrans);
                return;
            }
        }
        const link = targetEl.closest('a[href^="#"]') as HTMLAnchorElement | null;
        if (!link) return;
        const href = link.getAttribute('href') || '';
        if (!href.startsWith('#')) return;
        const target = document.getElementById(href.slice(1));
        const container = contentRef.current;
        if (!target || !container) return;
        event.preventDefault();
        scrollToElement(target, { offset: Math.round(container.clientHeight / 3) });
        target.classList.add('flash');
        setTimeout(() => target.classList.remove('flash'), 2200);
    };

    const runBiRetranslate = async () => {
        if (!biModal || biRetranslating) return;
        const sourceForEngine = (biModal.origRaw || biModal.origText).trim();
        if (!sourceForEngine) return;
        setBiRetranslating(true);
        try {
            const res = await api.translateSegment(sourceForEngine, 'fa');
            if (res.translated) {
                setBiModal((cur) => (cur ? { ...cur, transDraft: res.translated } : cur));
            }
        } catch (err) {
            notify(err instanceof Error ? err.message : 'بازترجمهٔ بند انجام نشد.', 'error');
        } finally {
            setBiRetranslating(false);
        }
    };

    const saveBiSegment = async () => {
        if (!biModal || biSaving) return;
        const nextText = biModal.transDraft.trim();
        if (!nextText) return;
        setBiSaving(true);
        try {
            const updatedContent =
                content.slice(0, biModal.start) + nextText + content.slice(biModal.end);
            await onSaveContent(updatedContent);
            const src = (biModal.origRaw || biModal.origText).trim();
            if (src) {
                void api.translateTmUpdate(src, nextText, 'fa').catch(() => {});
            }
            notify('بند ترجمه‌شده در کتاب و حافظهٔ ترجمه ذخیره شد.', 'success');
            setBiModal(null);
        } catch (err) {
            notify(err instanceof Error ? err.message : 'ذخیرهٔ بند انجام نشد.', 'error');
        } finally {
            setBiSaving(false);
        }
    };

    useEffect(() => {
        const handler = (event: KeyboardEvent) => {
            if (document.querySelector('.modal-layer')) return;
            const typing = isTypingTarget(document.activeElement);
            const container = contentRef.current;

            if (event.key === 'Escape') {
                if (searchHitsOpen) {
                    setSearchHitsOpen(false);
                    return;
                }
                if (typoOpen) {
                    setTypoOpen(false);
                    return;
                }
                if (scrubberOpen) {
                    setScrubberOpen(false);
                    return;
                }
                onClose();
                return;
            }
            if (typing || event.ctrlKey || event.metaKey) return;

            if (readingMode === 'paged') {
                if (event.key === 'ArrowLeft') {
                    event.preventDefault();
                    goToPagedIndex(pagedIndex + 1);
                    return;
                }
                if (event.key === 'ArrowRight') {
                    event.preventDefault();
                    goToPagedIndex(pagedIndex - 1);
                    return;
                }
            }

            if (event.altKey && event.key === 'ArrowDown') {
                event.preventDefault();
                if (toc.length) {
                    const next = activeSectionRef.current < 0 ? 0 : Math.min(toc.length - 1, activeSectionRef.current + 1);
                    scrollToSection(next);
                }
            } else if (event.altKey && event.key === 'ArrowUp') {
                event.preventDefault();
                if (activeSectionRef.current > 0) scrollToSection(activeSectionRef.current - 1);
                else scrollToTop();
            } else if (event.key === 'ArrowDown' && container) {
                event.preventDefault();
                smoothScrollTo(container.scrollTop + 110, { duration: 180 });
            } else if (event.key === 'ArrowUp' && container) {
                event.preventDefault();
                smoothScrollTo(container.scrollTop - 110, { duration: 180 });
            } else if (event.key === 'PageDown' && container) {
                event.preventDefault();
                if (readingMode === 'paged') goToPagedIndex(pagedIndex + 1);
                else smoothScrollTo(container.scrollTop + container.clientHeight * 0.84, { duration: 240 });
            } else if (event.key === 'PageUp' && container) {
                event.preventDefault();
                if (readingMode === 'paged') goToPagedIndex(pagedIndex - 1);
                else smoothScrollTo(container.scrollTop - container.clientHeight * 0.84, { duration: 240 });
            } else if (event.key === ' ' && container && document.activeElement?.tagName !== 'BUTTON') {
                event.preventDefault();
                const dir = event.shiftKey ? -1 : 1;
                if (readingMode === 'paged') goToPagedIndex(pagedIndex + dir);
                else smoothScrollTo(container.scrollTop + dir * container.clientHeight * 0.84, { duration: 240 });
            } else if (event.key === 'Home' && container) {
                event.preventDefault();
                scrollToTop();
            } else if (event.key === 'End' && container) {
                event.preventDefault();
                scrollToBottom();
            } else if (event.key === '/') {
                event.preventDefault();
                searchInputRef.current?.focus();
            } else if (event.key.toLowerCase() === 'f') {
                event.preventDefault();
                void toggleFullscreen();
            } else if (event.key.toLowerCase() === 'b') {
                event.preventDefault();
                void saveBookmark();
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [
        toc.length,
        scrubberOpen,
        typoOpen,
        searchHitsOpen,
        readingMode,
        pagedIndex,
        goToPagedIndex,
        onClose,
        scrollToSection,
        scrollToTop,
        scrollToBottom,
        smoothScrollTo
    ]);

    const exportBook = async (format: ExportFormat) => {
        if (exporting) return;
        setExporting(true);
        const activeDisplay: BilingualDisplayMode = hasBilingual ? bilingualDisplay : 'both';
        const url = api.exportUrl(book.filename, format, activeDisplay);
        try {
            const response = await fetch(url, { cache: 'no-store' });
            const type = response.headers.get('content-type') || '';
            if (!response.ok) {
                const payload = await response.json().catch(() => null);
                throw new Error(
                    payload && typeof payload.error === 'string'
                        ? payload.error
                        : 'خروجی گرفتن انجام نشد.'
                );
            }
            if (format === 'pdf' && type.includes('text/html')) {
                window.open(url, '_blank', 'noopener');
                notify('پنجرهٔ چاپ باز شد؛ برای ذخیرهٔ PDF گزینهٔ «Save as PDF» را انتخاب کنید.', 'info');
                return;
            }

            const blob = await response.blob();
            const objectUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = objectUrl;
            const modeSuffix =
                activeDisplay === 'translated'
                    ? ' - ترجمه'
                    : activeDisplay === 'original'
                      ? ' - اصلی'
                      : '';
            link.download = `${(book.frontmatter['نام کتاب'] || 'book').replace(/[\\/:*?"<>|]+/g, '-')}${modeSuffix}.${format}`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
            const modeNote =
                activeDisplay === 'translated'
                    ? ' (فقط ترجمه)'
                    : activeDisplay === 'original'
                      ? ' (فقط زبان اصلی)'
                      : '';
            notify(`خروجی ${format.toUpperCase()}${modeNote} ذخیره شد.`, 'success');
        } catch (error) {
            notify(error instanceof Error ? error.message : 'خروجی گرفتن انجام نشد.', 'error');
        } finally {
            setExporting(false);
        }
    };

    return (
        <div
            className={cn(
                'reader',
                focusMode && 'is-focus',
                fullscreen && 'is-fullscreen',
                biEditMode && 'is-bi-editing'
            )}
            ref={overlayRef}
            role="document"
            aria-label={`مطالعهٔ ${title}`}
        >
            <div className="reader__progress" aria-hidden="true">
                <span ref={progressBarRef} />
            </div>

            <header className="reader__bar">
                <div className="reader__identity">
                    <IconButton icon="close" label="بستن کتاب (Esc)" onClick={onClose} />
                    <div className="reader__titles">
                        <span>اکنون می‌خوانید</span>
                        <h1>{title}</h1>
                        {meta['نویسنده'] ? <small>{meta['نویسنده']}</small> : null}
                    </div>
                </div>

                <div className="reader__controls">
                    <div className="reader__group">
                        <IconButton
                            icon="list"
                            label={tocOpen ? 'بستن فهرست مطالب' : 'فهرست مطالب'}
                            active={tocOpen}
                            onClick={() => setTocOpen((value) => !value)}
                        />
                        <IconButton
                            icon="check"
                            label={read ? 'خوانده‌نشده' : 'خوانده‌شده'}
                            active={read}
                            onClick={() => void toggleRead()}
                        />
                        <IconButton icon="edit" label="ویرایش مشخصات" onClick={onEdit} />
                        <IconButton icon="type" label="ویرایش متن کتاب" onClick={openContentEditor} />
                        <IconButton icon="copy" label="کپی متن با آدرس کتاب" onClick={() => void copyCitation()} />
                        {hasLinkedAudio && onToggleLinkedAudio ? (
                            <IconButton
                                icon="headphones"
                                label={audioBarOpen ? 'بستن نوار کتاب صوتی همراه' : 'نمایش کتاب صوتی همراه'}
                                active={audioBarOpen || isAudioPlaying}
                                onClick={() => {
                                    if (!audioBarOpen) {
                                        setAudioBarOpen(true);
                                        if (!isAudioPlaying) onToggleLinkedAudio();
                                    } else {
                                        setAudioBarOpen(false);
                                    }
                                }}
                            />
                        ) : null}
                        {ttsSupported ? (
                            <IconButton
                                icon={ttsPlaying && !ttsPaused ? 'pause' : 'volume'}
                                label="خواندن صوتی متن (آفلاین TTS)"
                                active={ttsOpen}
                                onClick={() => {
                                    if (!ttsOpen) startOrToggleTts();
                                    else {
                                        stopTts();
                                        setTtsOpen(false);
                                    }
                                }}
                            />
                        ) : null}
                        <IconButton icon="globe" label="ترجمهٔ خودکار کتاب" onClick={onTranslate} />
                        {onAssistant ? (
                            <IconButton icon="chat" label="دستیار هوش مصنوعی (گفت‌وگو و ترجمه)" onClick={onAssistant} />
                        ) : null}
                    </div>

                    <span className="reader__divider" />

                    <div className="reader__group reader__export" role="group" aria-label="خروجی گرفتن از کتاب">
                        {EXPORT_FORMATS.map((item) => {
                            const modeLabel =
                                hasBilingual && bilingualDisplay === 'translated'
                                    ? ' (فقط ترجمه)'
                                    : hasBilingual && bilingualDisplay === 'original'
                                      ? ' (فقط اصلی)'
                                      : hasBilingual
                                        ? ' (دوزبانه)'
                                        : '';
                            return (
                                <button
                                    key={item.format}
                                    type="button"
                                    className="reader__export-btn"
                                    title={`${item.hint}${modeLabel}`}
                                    disabled={exporting}
                                    onClick={() => void exportBook(item.format)}
                                >
                                    {item.label}
                                </button>
                            );
                        })}
                    </div>

                    {hasBilingual && onBilingualDisplay ? (
                        <>
                            <span className="reader__divider" />
                            <div className="reader__group reader__bilingual" role="group" aria-label="حالت نمایش دوزبانه">
                                {READER_BILINGUAL_MODES.map((item) => (
                                    <button
                                        key={item.value}
                                        type="button"
                                        className={cn(
                                            'reader__bilingual-btn',
                                            bilingualDisplay === item.value && 'is-active'
                                        )}
                                        title={item.hint}
                                        aria-pressed={bilingualDisplay === item.value}
                                        onClick={() => onBilingualDisplay(item.value)}
                                    >
                                        {item.label}
                                    </button>
                                ))}
                            </div>
                            <IconButton
                                icon="sparkles"
                                label={
                                    biEditMode
                                        ? 'خروج از حالت ویرایش بندهای ترجمه'
                                        : 'ویرایش سریع بندهای ترجمه (یا Alt+Click روی بند)'
                                }
                                active={biEditMode}
                                onClick={() => {
                                    setBiEditMode((v) => !v);
                                    if (!biEditMode) {
                                        notify('حالت ویرایش دوزبانه فعال شد؛ روی هر بند ترجمه کلیک کنید.', 'info');
                                    }
                                }}
                            />
                        </>
                    ) : null}

                    <span className="reader__divider" />

                    <div className="reader__group reader__group--type">
                        <button type="button" className="reader__type" onClick={() => changeFont(-10)} title="کوچک‌تر">
                            A−
                        </button>
                        <span className="reader__font">{faNumber(fontSize)}٪</span>
                        <button type="button" className="reader__type" onClick={() => changeFont(10)} title="بزرگ‌تر">
                            A+
                        </button>
                        <button
                            type="button"
                            className={cn('reader__type reader__type--tune', typoOpen && 'is-active')}
                            onClick={() => setTypoOpen((v) => !v)}
                            title="تنظیمات چیدمان و حالت ورق‌زدن"
                            aria-expanded={typoOpen}
                        >
                            <Icon name="settings" size={14} />
                        </button>
                        <button
                            type="button"
                            className={cn('reader__type reader__type--mode', readingMode === 'paged' && 'is-active')}
                            onClick={() => switchReadingMode(readingMode === 'paged' ? 'scroll' : 'paged')}
                            title={readingMode === 'paged' ? 'تغییر به اسکرول پیوسته' : 'تغییر به حالت صفحه‌ای (ورق‌زدن افقی)'}
                            aria-pressed={readingMode === 'paged'}
                        >
                            <Icon name={readingMode === 'paged' ? 'layers' : 'book'} size={14} />
                        </button>
                    </div>

                    <span className="reader__divider" />

                    <div className="reader__group">
                        <IconButton
                            icon="arrowUp"
                            label="بخش قبلی (Alt+↑)"
                            disabled={!toc.length && activeSection <= 0}
                            onClick={() => {
                                if (activeSection > 0) scrollToSection(activeSection - 1);
                                else scrollToTop();
                            }}
                        />
                        <IconButton
                            icon="arrowDown"
                            label="بخش بعدی (Alt+↓)"
                            disabled={!toc.length || activeSection >= toc.length - 1}
                            onClick={() => {
                                const next = activeSection < 0 ? 0 : Math.min(toc.length - 1, activeSection + 1);
                                scrollToSection(next);
                            }}
                        />
                    </div>

                    <div className="reader__search">
                        <Icon name="search" size={16} />
                        <input
                            ref={searchInputRef}
                            value={searchInput}
                            onChange={(event) => setSearchInput(event.target.value)}
                            onFocus={() => {
                                if (searchHits.length) setSearchHitsOpen(true);
                            }}
                            placeholder="جست‌وجو در کتاب"
                            aria-label="جست‌وجو در متن کتاب"
                        />
                        {searchState.total > 0 ? (
                            <button
                                type="button"
                                className={cn('reader__search-count-btn', searchHitsOpen && 'is-open')}
                                onClick={() => setSearchHitsOpen((v) => !v)}
                                title="نمایش فهرست نتایج جست‌وجو"
                                aria-expanded={searchHitsOpen}
                            >
                                {faNumber(searchState.index + 1)} / {faNumber(searchState.total)}
                            </button>
                        ) : (
                            <span className="reader__search-count">
                                {searchInput ? 'یافت نشد' : ''}
                            </span>
                        )}
                        <IconButton
                            icon="arrowUp"
                            label="نتیجهٔ قبلی"
                            size={15}
                            onClick={() => goToMark(searchState.index - 1)}
                            disabled={!searchState.total}
                        />
                        <IconButton
                            icon="arrowDown"
                            label="نتیجهٔ بعدی"
                            size={15}
                            onClick={() => goToMark(searchState.index + 1)}
                            disabled={!searchState.total}
                        />

                        {searchHitsOpen && searchHits.length > 0 ? (
                            <div className="reader-search-hits" role="listbox" aria-label="نتایج جست‌وجو در کتاب">
                                <div className="reader-search-hits__head">
                                    <span>
                                        {faNumber(searchState.total)} نتیجه
                                        {searchState.total > MAX_SEARCH_SNIPPETS
                                            ? ` (نمایش ${faNumber(MAX_SEARCH_SNIPPETS)} مورد اول)`
                                            : ''}
                                        {readingMode === 'paged' ? ' · صفحهٔ فعلی' : ''}
                                    </span>
                                    <button type="button" onClick={() => setSearchHitsOpen(false)} aria-label="بستن فهرست نتایج">
                                        <Icon name="close" size={13} />
                                    </button>
                                </div>
                                <div className="reader-search-hits__list">
                                    {searchHits.map((hit) => (
                                        <button
                                            key={hit.index}
                                            type="button"
                                            role="option"
                                            aria-selected={hit.index === searchState.index}
                                            className={cn(
                                                'reader-search-hit',
                                                hit.index === searchState.index && 'is-active'
                                            )}
                                            onClick={() => {
                                                goToMark(hit.index);
                                                if (window.innerWidth <= 720) setSearchHitsOpen(false);
                                            }}
                                        >
                                            <span className="reader-search-hit__page">{hit.pageLabel}</span>
                                            <span className="reader-search-hit__text">
                                                {hit.before}
                                                <mark>{hit.match}</mark>
                                                {hit.after}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ) : null}
                    </div>

                    <span className="reader__divider" />

                    <div className="reader__group">
                        <IconButton
                            icon="bookmark"
                            label="افزودن نشانک (کلید B)"
                            active={bookBookmarks.length > 0 || bookmark !== null}
                            onClick={() => void saveBookmark()}
                        />
                        <IconButton
                            icon="quote"
                            label={`یادداشت‌ها و هایلایت‌ها (${faNumber(bookHighlights.length)})`}
                            active={tocOpen && sidebarTab === 'notes'}
                            onClick={() => {
                                setTocOpen(true);
                                setSidebarTab('notes');
                            }}
                        />
                        <IconButton
                            icon="restore"
                            label="رفتن به آخرین نشانک"
                            disabled={bookBookmarks.length === 0 && bookmark === null}
                            onClick={goToBookmark}
                        />
                        <IconButton
                            icon="edit"
                            label="ویرایش سریع متن (درون کتاب‌خوان)"
                            active={inlineEditOpen}
                            onClick={() => setInlineEditOpen((value) => !value)}
                        />
                        <IconButton
                            icon="layers"
                            label="نمای دوتایی (یادداشت یا کتاب دیگر کنار متن)"
                            active={splitOpen}
                            onClick={() => setSplitOpen((value) => !value)}
                        />
                        <IconButton
                            icon="eye"
                            label="حالت تمرکز"
                            active={focusMode}
                            onClick={() => setFocusMode((value) => !value)}
                        />
                        <IconButton
                            icon="expand"
                            label="تمام‌صفحه"
                            active={fullscreen}
                            onClick={() => void toggleFullscreen()}
                        />
                    </div>
                </div>
            </header>

            {focusMode ? (
                <button type="button" className="reader__focus-exit" onClick={() => setFocusMode(false)} title="نمایش نوار ابزار">
                    <Icon name="menu" size={18} />
                </button>
            ) : null}

            {typoOpen ? (
                <div className="reader-typo-popover" role="dialog" aria-label="تنظیمات خوانش و صفحه‌بندی">
                    <div className="reader-typo-popover__head">
                        <strong>تنظیمات خوانش</strong>
                        <div className="reader-typo-popover__head-acts">
                            <button type="button" className="reader-typo-reset" onClick={resetTypo}>
                                بازنشانی
                            </button>
                            <IconButton icon="close" size={14} label="بستن" onClick={() => setTypoOpen(false)} />
                        </div>
                    </div>
                    <div className="reader-typo-mode">
                        <button
                            type="button"
                            className={cn(readingMode === 'scroll' && 'is-active')}
                            onClick={() => switchReadingMode('scroll')}
                        >
                            اسکرول پیوسته
                        </button>
                        <button
                            type="button"
                            className={cn(readingMode === 'paged' && 'is-active')}
                            onClick={() => switchReadingMode('paged')}
                        >
                            ورق‌زدن صفحه‌ای
                        </button>
                    </div>
                    <label className="reader-typo-row">
                        <span>عرض متن</span>
                        <em>{faNumber(typo.width)}px</em>
                        <input
                            type="range"
                            min={600}
                            max={1240}
                            step={20}
                            value={typo.width}
                            onChange={(e) => updateTypo({ width: Number(e.target.value) })}
                        />
                    </label>
                    <label className="reader-typo-row">
                        <span>فاصلهٔ خطوط</span>
                        <em>{faNumber(Number(typo.lineHeight.toFixed(1)))}</em>
                        <input
                            type="range"
                            min={1.5}
                            max={2.8}
                            step={0.1}
                            value={typo.lineHeight}
                            onChange={(e) => updateTypo({ lineHeight: Number(e.target.value) })}
                        />
                    </label>
                    <label className="reader-typo-row">
                        <span>حاشیهٔ صفحه</span>
                        <em>{faNumber(typo.margin)}px</em>
                        <input
                            type="range"
                            min={16}
                            max={84}
                            step={4}
                            value={typo.margin}
                            onChange={(e) => updateTypo({ margin: Number(e.target.value) })}
                        />
                    </label>
                </div>
            ) : null}

            {audioBarOpen && linkedAudio ? (
                <div className="reader-audio-bar" role="region" aria-label="همگام‌سازی کتاب صوتی همراه">
                    <div className="reader-audio-bar__main">
                        <button
                            type="button"
                            className="reader-audio-bar__play"
                            onClick={onToggleLinkedAudio}
                            title={isAudioPlaying ? 'توقف' : 'پخش'}
                        >
                            <Icon name={isAudioPlaying ? 'pause' : 'play'} size={13} />
                        </button>
                        {onAudioSeekBy ? (
                            <>
                                <button
                                    type="button"
                                    className="reader-audio-bar__skip"
                                    onClick={() => onAudioSeekBy(-15)}
                                    title="۱۵ ثانیه عقب"
                                >
                                    −۱۵
                                </button>
                                <button
                                    type="button"
                                    className="reader-audio-bar__skip"
                                    onClick={() => onAudioSeekBy(15)}
                                    title="۱۵ ثانیه جلو"
                                >
                                    +۱۵
                                </button>
                            </>
                        ) : null}
                        <div className="reader-audio-bar__info">
                            <strong>{linkedAudio.tracks[audioTrackIndex]?.title || linkedAudio.title}</strong>
                            <small dir="ltr">
                                {formatClockTime(audioCurrentTime)}
                                {audioDuration > 0 ? ` / ${formatClockTime(audioDuration)}` : ''}
                            </small>
                        </div>
                    </div>
                    <div className="reader-audio-bar__acts">
                        <button
                            type="button"
                            className="reader-audio-bar__sync"
                            onClick={syncAudioChapterToReader}
                            title="پرش متن به فصل متناظر صوتی"
                        >
                            <Icon name="link" size={13} />
                            <span>هماهنگی متن</span>
                        </button>
                        {onOpenLinkedAudio ? (
                            <button
                                type="button"
                                className="reader-audio-bar__sync"
                                onClick={onOpenLinkedAudio}
                                title="باز کردن پخش‌کنندهٔ کامل کتاب صوتی"
                            >
                                <Icon name="headphones" size={13} />
                                <span>پخش‌کننده</span>
                            </button>
                        ) : null}
                        <IconButton icon="close" size={14} label="بستن نوار صوتی" onClick={() => setAudioBarOpen(false)} />
                    </div>
                </div>
            ) : null}

            {ttsOpen && ttsSupported ? (
                <div className="reader-tts-bar" role="region" aria-label="پخش صوتی آفلاین متن">
                    <div className="reader-tts-bar__main">
                        <IconButton
                            icon="skipBack"
                            size={15}
                            label="پاراگراف قبلی"
                            onClick={() => {
                                if (!ttsQueueRef.current.length) return;
                                ttsActiveRef.current = true;
                                speakBlockAt(Math.max(0, ttsIndexRef.current - 1));
                            }}
                        />
                        <button
                            type="button"
                            className="reader-tts-bar__play"
                            onClick={startOrToggleTts}
                            title={ttsPlaying && !ttsPaused ? 'مکث' : 'پخش صوتی'}
                        >
                            <Icon name={ttsPlaying && !ttsPaused ? 'pause' : 'play'} size={14} />
                        </button>
                        <IconButton
                            icon="skipForward"
                            size={15}
                            label="پاراگراف بعدی"
                            onClick={() => {
                                if (!ttsQueueRef.current.length) return;
                                ttsActiveRef.current = true;
                                speakBlockAt(Math.min(ttsQueueRef.current.length - 1, ttsIndexRef.current + 1));
                            }}
                        />
                        <span className="reader-tts-bar__status">
                            {ttsStatus.total > 0
                                ? `بند ${faNumber(ttsStatus.index + 1)} از ${faNumber(ttsStatus.total)}`
                                : 'آمادهٔ خواندن آفلاین متن'}
                        </span>
                    </div>
                    <div className="reader-tts-bar__opts">
                        <select
                            className="reader-tts-bar__select"
                            value={ttsRate}
                            aria-label="سرعت خواندن"
                            onChange={(e) => {
                                const next = Number(e.target.value);
                                setTtsRate(next);
                                if (ttsPlaying) {
                                    ttsActiveRef.current = true;
                                    speakBlockAt(ttsIndexRef.current);
                                }
                            }}
                        >
                            {TTS_RATES.map((r) => (
                                <option key={r} value={r}>
                                    {faNumber(r)}×
                                </option>
                            ))}
                        </select>
                        {ttsVoices.length > 0 ? (
                            <select
                                className="reader-tts-bar__select reader-tts-bar__select--voice"
                                value={ttsVoiceURI}
                                aria-label="انتخاب صدا"
                                onChange={(e) => {
                                    setTtsVoiceURI(e.target.value);
                                }}
                            >
                                {ttsVoices.map((v) => (
                                    <option key={v.voiceURI} value={v.voiceURI}>
                                        {v.name} ({v.lang})
                                    </option>
                                ))}
                            </select>
                        ) : null}
                        <IconButton
                            icon="close"
                            size={14}
                            label="بستن پخش صوتی"
                            onClick={() => {
                                stopTts();
                                setTtsOpen(false);
                            }}
                        />
                    </div>
                </div>
            ) : null}

            <div
                className={cn(
                    'reader__body',
                    inlineEditOpen && 'is-inline-editing',
                    splitOpen && !inlineEditOpen && 'is-split'
                )}
            >
                <aside className={cn('reader__toc', !tocOpen && 'is-collapsed')} aria-label="پنل کناری کتاب">
                    <div className="reader__sidebar-tabs" role="tablist">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={sidebarTab === 'toc'}
                            className={cn(sidebarTab === 'toc' && 'is-active')}
                            onClick={() => setSidebarTab('toc')}
                        >
                            <Icon name="list" size={14} /> فهرست
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={sidebarTab === 'bookmarks'}
                            className={cn(sidebarTab === 'bookmarks' && 'is-active')}
                            onClick={() => setSidebarTab('bookmarks')}
                        >
                            <Icon name="bookmark" size={14} /> نشانک‌ها
                            {bookBookmarks.length ? <em>{faNumber(bookBookmarks.length)}</em> : null}
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={sidebarTab === 'notes'}
                            className={cn(sidebarTab === 'notes' && 'is-active')}
                            onClick={() => setSidebarTab('notes')}
                        >
                            <Icon name="quote" size={14} /> یادداشت
                            {bookHighlights.length ? <em>{faNumber(bookHighlights.length)}</em> : null}
                        </button>
                    </div>

                    {sidebarTab === 'toc' ? (
                        <>
                            <div className="reader__toc-head">
                                <span>فهرست مطالب</span>
                                <div className="reader__toc-actions">
                                    {collapsibleIds.length ? (
                                        <button
                                            type="button"
                                            className="reader__toc-toggle-all"
                                            onClick={toggleAllToc}
                                        >
                                            {allCollapsed ? 'باز کردن همه' : 'بستن همه'}
                                        </button>
                                    ) : null}
                                    <IconButton icon="close" label="بستن پنل" size={15} onClick={() => setTocOpen(false)} />
                                </div>
                            </div>
                            <div className="reader__toc-list" ref={tocListRef}>
                                {toc.length ? (
                                    <TocBranch
                                        nodes={tocTree}
                                        activeIndex={activeSection}
                                        collapsed={collapsed}
                                        onToggle={toggleTocNode}
                                        onGo={scrollToSection}
                                    />
                                ) : (
                                    <p className="reader__toc-empty">فهرستی برای این کتاب پیدا نشد.</p>
                                )}
                            </div>
                        </>
                    ) : sidebarTab === 'bookmarks' ? (
                        <div className="reader-side-pane">
                            <div className="reader-side-pane__add">
                                <input
                                    className="input"
                                    value={bookmarkLabel}
                                    onChange={(e) => setBookmarkLabel(e.target.value)}
                                    placeholder="نام نشانک (مثلاً: بحث اصلی)…"
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') void saveBookmark(bookmarkLabel);
                                    }}
                                />
                                <Button variant="primary" size="sm" icon="plus" onClick={() => void saveBookmark(bookmarkLabel)}>
                                    ثبت
                                </Button>
                            </div>
                            <div className="reader-side-pane__list">
                                {bookBookmarks.length === 0 ? (
                                    <p className="reader__toc-empty">هنوز نشانکی ثبت نکرده‌اید. روی «ثبت» بزنید یا کلید B را فشار دهید.</p>
                                ) : (
                                    bookBookmarks.map((bm) => (
                                        <div key={bm.id} className="reader-bm-item">
                                            <button
                                                type="button"
                                                className="reader-bm-item__go"
                                                onClick={() => jumpToPage(bm.pageIndex, bm.scrollTop)}
                                            >
                                                <Icon name="bookmark" size={14} />
                                                <div>
                                                    <strong>{bm.label}</strong>
                                                    <small>{bm.pageLabel}</small>
                                                </div>
                                            </button>
                                            {onDeleteBookmark ? (
                                                <button
                                                    type="button"
                                                    className="reader-bm-item__del"
                                                    title="حذف نشانک"
                                                    onClick={() => void onDeleteBookmark(bm.id)}
                                                >
                                                    <Icon name="trash" size={14} />
                                                </button>
                                            ) : null}
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="reader-side-pane">
                            <div className="reader-side-pane__head-actions">
                                <a
                                    className="btn btn--soft btn--sm"
                                    href={api.studyExportUrl(book.filename)}
                                    download
                                >
                                    <Icon name="download" size={14} /> خروجی MD
                                </a>
                                {onOpenNotesView ? (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => {
                                            onClose();
                                            onOpenNotesView();
                                        }}
                                    >
                                        همهٔ یادداشت‌ها
                                    </Button>
                                ) : null}
                            </div>
                            <div className="reader-side-pane__list">
                                {bookHighlights.length === 0 ? (
                                    <p className="reader__toc-empty">
                                        بخشی از متن کتاب را انتخاب کنید تا آن را هایلایت کنید یا یادداشت حاشیه بنویسید.
                                    </p>
                                ) : (
                                    bookHighlights.map((hl) => (
                                        <div key={hl.id} className={`reader-hl-item reader-hl-item--${hl.color}`}>
                                            <button
                                                type="button"
                                                className="reader-hl-item__go"
                                                onClick={() => jumpToPage(hl.pageIndex)}
                                            >
                                                <blockquote>«{hl.quote}»</blockquote>
                                                {hl.note ? <p>{hl.note}</p> : null}
                                                <small>{hl.pageLabel}</small>
                                            </button>
                                            <div className="reader-hl-item__actions">
                                                <button
                                                    type="button"
                                                    title="ویرایش یادداشت و رنگ"
                                                    onClick={() =>
                                                        setHlDraft({
                                                            id: hl.id,
                                                            quote: hl.quote,
                                                            note: hl.note,
                                                            color: hl.color,
                                                            pageIndex: hl.pageIndex,
                                                            pageLabel: hl.pageLabel
                                                        })
                                                    }
                                                >
                                                    <Icon name="edit" size={13} />
                                                </button>
                                                {onDeleteHighlight ? (
                                                    <button
                                                        type="button"
                                                        title="حذف هایلایت"
                                                        onClick={() => void onDeleteHighlight(hl.id)}
                                                    >
                                                        <Icon name="trash" size={13} />
                                                    </button>
                                                ) : null}
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    )}
                </aside>

                <div className="reader__stage">
                    <div
                        className={cn('reader__scroll', readingMode === 'paged' && 'is-paged')}
                        ref={contentRef}
                        tabIndex={-1}
                        onMouseUp={handleTextSelection}
                        onKeyUp={handleTextSelection}
                        onClick={handleContentClick}
                        onTouchStart={(e) => {
                            if (readingMode !== 'paged' || e.touches.length !== 1) return;
                            const t = e.touches[0];
                            swipeStartRef.current = { x: t.clientX, y: t.clientY, time: Date.now() };
                        }}
                        onTouchEnd={(e) => {
                            if (readingMode !== 'paged' || !swipeStartRef.current || e.changedTouches.length !== 1) return;
                            const start = swipeStartRef.current;
                            swipeStartRef.current = null;
                            const t = e.changedTouches[0];
                            const dx = t.clientX - start.x;
                            const dy = t.clientY - start.y;
                            if (Date.now() - start.time > 600) return;
                            if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
                            // RTL swipe: swiping right goes to the next page, swiping left returns to the previous page
                            if (dx > 0) goToPagedIndex(pagedIndex + 1);
                            else goToPagedIndex(pagedIndex - 1);
                        }}
                        style={{
                            ['--reader-font' as string]: `${fontSize}%`,
                            ['--reader-width' as string]: `${typo.width}px`,
                            ['--reader-line-height' as string]: `${typo.lineHeight}`,
                            ['--reader-margin' as string]: `${typo.margin}px`
                        }}
                    >
                        <div ref={pagesWrapRef}>
                            <BookPagesList
                                pages={pages}
                                title={title}
                                largeBook={isLargeBook}
                                readingMode={readingMode}
                                pagedIndex={pagedIndex}
                                windowRange={windowRange}
                            />
                        </div>
                        {readingMode === 'paged' && pages.length > 1 ? (
                            <div className="reader-paged-controls" aria-label="ورق‌زدن صفحات کتاب">
                                <button
                                    type="button"
                                    className="reader-paged-btn"
                                    disabled={pagedIndex <= 0}
                                    onClick={() => goToPagedIndex(pagedIndex - 1)}
                                >
                                    <Icon name="arrowUp" size={14} /> صفحهٔ قبلی
                                </button>
                                <span>
                                    صفحهٔ {faNumber(pagedIndex + 1)} از {faNumber(pages.length)}
                                </span>
                                <button
                                    type="button"
                                    className="reader-paged-btn"
                                    disabled={pagedIndex >= pages.length - 1}
                                    onClick={() => goToPagedIndex(pagedIndex + 1)}
                                >
                                    صفحهٔ بعدی <Icon name="arrowDown" size={14} />
                                </button>
                            </div>
                        ) : null}
                        {readingMode === 'scroll' || pagedIndex >= pages.length - 1 ? (
                            <div className="reader__end">
                                <span className="reader__end-mark">
                                    <Icon name="books" size={20} />
                                </span>
                                <strong>پایان کتاب</strong>
                                <p>امید است این مطالعه برایتان سودمند بوده باشد.</p>
                                <div className="reader__end-actions">
                                    <button type="button" onClick={scrollToTop}>
                                        بازگشت به ابتدای کتاب
                                    </button>
                                    <button type="button" onClick={onClose}>
                                        بازگشت به کتابخانه
                                    </button>
                                </div>
                            </div>
                        ) : null}
                    </div>

                    {!inlineEditOpen ? (
                        <div className={cn('reader-scroll-nav', scrubberOpen && 'is-open')} ref={navRef} aria-label="ناوبری سریع در کتاب">
                            {scrubberOpen ? (
                                <div className="reader-scroll-nav__scrubber">
                                    <div className="reader-scroll-nav__scrubber-meta">
                                        <span ref={scrubberLabelRef}>
                                            صفحهٔ {faNumber(1)} از {faNumber(pages.length || 1)} · ۰٪
                                        </span>
                                        <button
                                            type="button"
                                            className="reader-scroll-nav__close"
                                            onClick={() => setScrubberOpen(false)}
                                            aria-label="بستن نوار پرش سریع"
                                        >
                                            <Icon name="close" size={13} />
                                        </button>
                                    </div>
                                    {activeSection >= 0 && toc[activeSection] ? (
                                        <div className="reader-scroll-nav__chapter" title={toc[activeSection].text}>
                                            <Icon name="list" size={12} />
                                            <span>{toc[activeSection].text}</span>
                                        </div>
                                    ) : null}
                                    <input
                                        ref={scrubberInputRef}
                                        type="range"
                                        min={0}
                                        max={1000}
                                        defaultValue={0}
                                        aria-label="جابه‌جایی سریع در کتاب"
                                        onPointerDown={() => {
                                            isScrubbingRef.current = true;
                                            cancelScrollAnimation();
                                        }}
                                        onPointerUp={() => {
                                            isScrubbingRef.current = false;
                                        }}
                                        onPointerCancel={() => {
                                            isScrubbingRef.current = false;
                                        }}
                                        onChange={(e) => {
                                            const ratio = Number(e.target.value) / 1000;
                                            if (readingMode === 'paged') {
                                                const nextIdx = Math.min(
                                                    Math.max(0, pages.length - 1),
                                                    Math.round(ratio * Math.max(0, pages.length - 1))
                                                );
                                                goToPagedIndex(nextIdx);
                                                if (scrubberLabelRef.current) {
                                                    const eta = formatRemainingMinutes(remainingWordsFor(nextIdx, ratio));
                                                    scrubberLabelRef.current.textContent = `صفحهٔ ${faNumber(nextIdx + 1)} از ${faNumber(pages.length || 1)} · ${faNumber(Math.round(ratio * 100))}٪ · ${eta}`;
                                                }
                                                return;
                                            }
                                            const container = contentRef.current;
                                            if (!container) return;
                                            const max = Math.max(0, container.scrollHeight - container.clientHeight);
                                            container.scrollTop = max * ratio;
                                            if (scrubberLabelRef.current) {
                                                const totalPages = pages.length || 1;
                                                const approxIdx = Math.max(
                                                    0,
                                                    findActiveOffsetIndex(pageOffsetsRef.current, container.scrollTop + 140)
                                                );
                                                const eta = formatRemainingMinutes(remainingWordsFor(approxIdx, ratio));
                                                scrubberLabelRef.current.textContent = `صفحهٔ ${faNumber(Math.min(totalPages, approxIdx + 1))} از ${faNumber(totalPages)} · ${faNumber(Math.round(ratio * 100))}٪ · ${eta}`;
                                            }
                                        }}
                                    />
                                </div>
                            ) : null}

                            <div className="reader-scroll-nav__bar">
                                <button
                                    ref={navTopBtnRef}
                                    type="button"
                                    className="reader-scroll-nav__btn"
                                    title={readingMode === 'paged' ? 'صفحهٔ قبلی (→)' : 'رفتن به ابتدای کتاب (Home)'}
                                    aria-label={readingMode === 'paged' ? 'صفحهٔ قبلی' : 'رفتن به ابتدای کتاب'}
                                    onClick={() => (readingMode === 'paged' ? goToPagedIndex(pagedIndex - 1) : scrollToTop())}
                                >
                                    <Icon name="arrowUp" size={15} />
                                </button>
                                <button
                                    type="button"
                                    className="reader-scroll-nav__status"
                                    title="پرش سریع، فصل فعلی و زمان باقی‌مانده"
                                    aria-expanded={scrubberOpen}
                                    onClick={() => setScrubberOpen((v) => !v)}
                                >
                                    <span ref={navPageRef}>۱ / {faNumber(pages.length || 1)}</span>
                                    <span className="reader-scroll-nav__dot" aria-hidden="true">·</span>
                                    <span ref={navPctRef}>۰٪</span>
                                    <span className="reader-scroll-nav__dot reader-scroll-nav__eta-wrap" aria-hidden="true">·</span>
                                    <span ref={navEtaRef} className="reader-scroll-nav__eta-wrap">
                                        {formatRemainingMinutes(pageWordStats.total)}
                                    </span>
                                </button>
                                <button
                                    ref={navBottomBtnRef}
                                    type="button"
                                    className="reader-scroll-nav__btn"
                                    title={readingMode === 'paged' ? 'صفحهٔ بعدی (←)' : 'رفتن به پایان کتاب (End)'}
                                    aria-label={readingMode === 'paged' ? 'صفحهٔ بعدی' : 'رفتن به پایان کتاب'}
                                    onClick={() => (readingMode === 'paged' ? goToPagedIndex(pagedIndex + 1) : scrollToBottom())}
                                >
                                    <Icon name="arrowDown" size={15} />
                                </button>
                            </div>
                        </div>
                    ) : null}
                </div>
                {inlineEditOpen ? (
                    <ReaderInlineEditor
                        initialContent={content}
                        saving={savingContent}
                        onSave={async (nextContent) => {
                            setSavingContent(true);
                            try {
                                await onSaveContent(nextContent);
                                notify('تغییرات متن ذخیره و به‌روزرسانی شد.', 'success');
                            } catch (error) {
                                notify(error instanceof Error ? error.message : 'ذخیرهٔ متن کتاب انجام نشد.', 'error');
                                throw error;
                            } finally {
                                setSavingContent(false);
                            }
                        }}
                        onClose={() => setInlineEditOpen(false)}
                    />
                ) : null}
                {splitOpen && !inlineEditOpen ? (
                    <ReaderSplitPane
                        mode={splitMode}
                        onModeChange={setSplitMode}
                        currentBook={book}
                        currentPages={pages}
                        libraryBooks={libraryBooks}
                        initialCompanionBook={initialCompanionBook}
                        highlights={bookHighlights}
                        onJumpToPage={(idx) => jumpToPage(idx)}
                        onAddQuickNote={
                            onAddHighlight
                                ? async (noteText) => {
                                      const pageEl = contentRef.current?.querySelector<HTMLElement>(
                                          `.book-page[data-index="${pageIndexRef.current}"]`
                                      );
                                      const pageLabel =
                                          pageEl?.dataset.label || `صفحهٔ ${faNumber(pageIndexRef.current + 1)}`;
                                      await onAddHighlight({
                                          quote: `یادداشت صفحه (${pageLabel})`,
                                          note: noteText,
                                          color: 'sky',
                                          pageIndex: pageIndexRef.current,
                                          pageLabel
                                      });
                                      notify('یادداشت سریع ثبت شد.', 'success');
                                  }
                                : undefined
                        }
                        onUpdateHighlight={onUpdateHighlight}
                        onDeleteHighlight={onDeleteHighlight}
                        onClose={() => setSplitOpen(false)}
                    />
                ) : null}
            </div>

            <Modal
                open={editorOpen}
                title="ویرایش متن کتاب"
                kicker={book.filename}
                icon="type"
                size="xl"
                onClose={() => !savingContent && setEditorOpen(false)}
                footer={
                    <>
                        <Button variant="soft" size="sm" disabled={savingContent} onClick={() => setEditorOpen(false)}>
                            انصراف
                        </Button>
                        <Button
                            variant="primary"
                            size="sm"
                            icon="save"
                            disabled={savingContent}
                            onClick={() => void saveContentEdit()}
                        >
                            {savingContent ? 'در حال ذخیره…' : 'ذخیرهٔ متن'}
                        </Button>
                    </>
                }
            >
                <div className="book-editor">
                    <textarea
                        className="input textarea book-editor__area"
                        value={draft}
                        spellCheck={false}
                        dir="auto"
                        aria-label="متن Markdown کتاب"
                        onChange={(event) => setDraft(event.target.value)}
                    />
                    <div className="book-editor__meta">
                        <span>{faNumber(draft.length)} نویسه</span>
                        <span>متادیتا در ابتدای فایل بین دو خط --- نوشته می‌شود.</span>
                    </div>
                </div>
            </Modal>

            <Modal
                open={Boolean(biModal)}
                title="ویرایش و بازترجمهٔ بند"
                kicker="اصلاح مستقیم در کتاب + آموزش حافظهٔ ترجمه"
                icon="sparkles"
                size="md"
                onClose={() => !biSaving && setBiModal(null)}
                footer={
                    <>
                        <Button
                            variant="soft"
                            size="sm"
                            icon="refresh"
                            disabled={biRetranslating || biSaving}
                            onClick={() => void runBiRetranslate()}
                        >
                            {biRetranslating ? 'در حال بازترجمه…' : 'بازترجمه با موتور فعال'}
                        </Button>
                        <Button variant="soft" size="sm" disabled={biSaving} onClick={() => setBiModal(null)}>
                            انصراف
                        </Button>
                        <Button
                            variant="primary"
                            size="sm"
                            icon="save"
                            disabled={biSaving || biRetranslating}
                            onClick={() => void saveBiSegment()}
                        >
                            {biSaving ? 'در حال ذخیره…' : 'ذخیره در کتاب و حافظه'}
                        </Button>
                    </>
                }
            >
                {biModal ? (
                    <div className="bi-segment-editor">
                        {biModal.origText ? (
                            <div className="bi-segment-editor__orig">
                                <span>متن مبدأ</span>
                                <p dir="auto">{biModal.origText}</p>
                            </div>
                        ) : null}
                        <label className="bi-segment-editor__label">
                            <span>ترجمه (Markdown)</span>
                            <textarea
                                className="input textarea"
                                rows={5}
                                dir="auto"
                                value={biModal.transDraft}
                                onChange={(event) =>
                                    setBiModal((cur) => (cur ? { ...cur, transDraft: event.target.value } : cur))
                                }
                            />
                        </label>
                    </div>
                ) : null}
            </Modal>
            {selPopover && onAddHighlight ? (
                <div
                    className="reader-sel-popover"
                    style={{ top: `${selPopover.top}px`, left: `${selPopover.left}px` }}
                    role="toolbar"
                    aria-label="ابزار متن انتخاب‌شده"
                    onMouseDown={(e) => e.stopPropagation()}
                >
                    <div className="reader-sel-popover__colors">
                        {HIGHLIGHT_COLORS.map((c) => (
                            <button
                                key={c.value}
                                type="button"
                                className={`hl-swatch hl-swatch--${c.value}`}
                                title={`هایلایت ${c.label}`}
                                onClick={() => void quickAddHighlight(c.value)}
                            />
                        ))}
                    </div>
                    <span className="reader-sel-popover__sep" />
                    <button type="button" className="reader-sel-popover__btn" onClick={openNoteDraftFromSelection}>
                        <Icon name="quote" size={13} /> یادداشت
                    </button>
                    <button
                        type="button"
                        className="reader-sel-popover__btn"
                        onClick={() => {
                            void copyCitation();
                            setSelPopover(null);
                        }}
                    >
                        <Icon name="copy" size={13} /> کپی
                    </button>
                </div>
            ) : null}

            <Modal
                open={Boolean(hlDraft)}
                title={hlDraft?.id ? 'ویرایش هایلایت و یادداشت' : 'افزودن یادداشت حاشیه'}
                kicker={hlDraft?.pageLabel || ''}
                icon="quote"
                size="md"
                onClose={() => !hlBusy && setHlDraft(null)}
                footer={
                    <>
                        {hlDraft?.id && onDeleteHighlight ? (
                            <Button
                                variant="danger"
                                size="sm"
                                icon="trash"
                                disabled={hlBusy}
                                onClick={() => void deleteHighlightDraft()}
                            >
                                حذف
                            </Button>
                        ) : null}
                        <Button variant="soft" size="sm" disabled={hlBusy} onClick={() => setHlDraft(null)}>
                            انصراف
                        </Button>
                        <Button
                            variant="primary"
                            size="sm"
                            icon="save"
                            disabled={hlBusy}
                            onClick={() => void saveHighlightDraft()}
                        >
                            {hlBusy ? 'در حال ذخیره…' : 'ذخیره'}
                        </Button>
                    </>
                }
            >
                {hlDraft ? (
                    <div className="hl-modal">
                        <blockquote className={`hl-modal__quote hl-modal__quote--${hlDraft.color}`}>
                            «{hlDraft.quote}»
                        </blockquote>
                        <div className="hl-modal__colors">
                            <span>رنگ هایلایت:</span>
                            {HIGHLIGHT_COLORS.map((c) => (
                                <button
                                    key={c.value}
                                    type="button"
                                    className={cn(
                                        `hl-swatch hl-swatch--${c.value}`,
                                        hlDraft.color === c.value && 'is-active'
                                    )}
                                    title={c.label}
                                    onClick={() => setHlDraft((cur) => (cur ? { ...cur, color: c.value } : cur))}
                                />
                            ))}
                        </div>
                        <label className="hl-modal__field">
                            <span>یادداشت حاشیه</span>
                            <textarea
                                className="input textarea"
                                rows={4}
                                value={hlDraft.note}
                                placeholder="تحلیل، پرسش یا خلاصهٔ خودتان از این بخش…"
                                onChange={(e) => setHlDraft((cur) => (cur ? { ...cur, note: e.target.value } : cur))}
                            />
                        </label>
                    </div>
                ) : null}
            </Modal>
        </div>
    );
}
