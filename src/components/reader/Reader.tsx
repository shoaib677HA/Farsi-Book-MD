import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { cn, faNumber } from '../../lib/format';
import { buildHighlightPattern, normalizeTerm } from '../../lib/search';
import { parseBookPages } from '../../lib/markdown';
import type {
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
    hasLinkedAudio?: boolean;
    isAudioPlaying?: boolean;
    onToggleLinkedAudio?: () => void;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

interface TocItem {
    id: string;
    level: number;
    text: string;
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
    hasLinkedAudio,
    isAudioPlaying,
    onToggleLinkedAudio,
    notify
}: ReaderProps) {
    const pages = useMemo(() => parseBookPages(content), [content]);
    const hasBilingual = useMemo(() => content.includes('bi-orig'), [content]);
    const title = book.frontmatter['نام کتاب'] || book.filename;
    const meta = book.frontmatter;
    const read = meta['خوانده شده'] === true;

    const overlayRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const marksRef = useRef<HTMLElement[]>([]);
    const scrollRef = useRef(0);
    const pageIndexRef = useRef(0);
    const progressRef = useRef(0);
    const positionRestoredRef = useRef(false);
    const onSavePositionRef = useRef(onSavePosition);
    onSavePositionRef.current = onSavePosition;

    const positionKey = `md-library:position:${book.filename}`;
    const bookmarkKey = `md-library:bookmark:${book.filename}`;

    const [toc, setToc] = useState<TocItem[]>([]);
    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
    const [activeSection, setActiveSection] = useState(-1);
    const [sidebarTab, setSidebarTab] = useState<'toc' | 'bookmarks' | 'notes'>('toc');
    const [tocOpen, setTocOpen] = useState(() => window.innerWidth > 1100);
    const [fontSize, setFontSize] = useState(() => {
        if (typeof readerFontSize === 'number' && readerFontSize >= 70) return readerFontSize;
        const saved = Number(localStorage.getItem(FONT_KEY));
        return Number.isFinite(saved) && saved >= 70 ? saved : 100;
    });
    const [focusMode, setFocusMode] = useState(false);
    const [fullscreen, setFullscreen] = useState(false);
    const [searchInput, setSearchInput] = useState(initialQuery || '');
    const [searchState, setSearchState] = useState({ index: -1, total: 0 });
    const [progress, setProgress] = useState(0);
    const [bookmark, setBookmark] = useState<number | null>(() => {
        const saved = localStorage.getItem(bookmarkKey);
        return saved === null ? null : Number(saved);
    });
    const [bookmarkLabel, setBookmarkLabel] = useState('');
    const [exporting, setExporting] = useState(false);
    const [editorOpen, setEditorOpen] = useState(false);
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

    useEffect(() => {
        const previousTitle = document.title;
        document.title = `${title} — مطالعه`;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.title = previousTitle;
            document.body.style.overflow = previousOverflow;
            localStorage.setItem(positionKey, String(scrollRef.current));
            onSavePositionRef.current?.(
                {
                    scrollTop: scrollRef.current,
                    pageIndex: pageIndexRef.current,
                    progress: progressRef.current
                },
                true
            );
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
                ttsActiveRef.current = false;
                window.speechSynthesis.cancel();
            }
        };
    }, [title, positionKey]);

    useLayoutEffect(() => {
        const container = contentRef.current;
        if (!container) return;
        const headings = Array.from(
            container.querySelectorAll<HTMLElement>('.book-page__body h1, .book-page__body h2, .book-page__body h3, .book-page__body h4, .book-page__body h5, .book-page__body h6')
        );
        const items: TocItem[] = headings.map((heading, index) => {
            const id = `reader-sec-${index}`;
            heading.id = id;
            const orig = heading.querySelector('.bi-orig')?.textContent?.trim() || '';
            const trans = heading.querySelector('.bi-trans')?.textContent?.trim() || '';
            let text = '';
            if (orig || trans) {
                if (bilingualDisplay === 'translated') text = trans || orig;
                else if (bilingualDisplay === 'original') text = orig || trans;
                else text = [orig, trans].filter(Boolean).join(' — ');
            } else {
                text = (heading.textContent || '').trim();
            }
            return {
                id,
                level: Number(heading.tagName[1]) || 2,
                text: text || `بخش ${index + 1}`
            };
        });
        setToc(items);
        setCollapsed(collapseDeeperLevels(buildTocTree(items)));
        setActiveSection(-1);
    }, [pages, bilingualDisplay]);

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
            if (container && saved > 0) container.scrollTop = saved;
            scrollRef.current = container?.scrollTop || 0;
        });
        return () => cancelAnimationFrame(frame);
    }, [pages, positionKey, initialTarget, initialHeadingIndex, studyRecord?.position?.scrollTop]);

    const updateScroll = useCallback(() => {
        const container = contentRef.current;
        if (!container) return;
        scrollRef.current = container.scrollTop;
        const max = container.scrollHeight - container.clientHeight;
        const nextProgress = max > 0 ? Math.min(100, Math.max(0, (container.scrollTop / max) * 100)) : 0;
        setProgress(nextProgress);
        progressRef.current = nextProgress;
        const containerTop = container.getBoundingClientRect().top;

        let currentPageIdx = 0;
        const pageEls = container.querySelectorAll<HTMLElement>('.book-page');
        for (const el of pageEls) {
            if (el.getBoundingClientRect().top - containerTop <= 140) {
                currentPageIdx = Number(el.dataset.index || 0);
            }
        }
        pageIndexRef.current = currentPageIdx;

        let current = -1;
        toc.forEach((item, index) => {
            const element = document.getElementById(item.id);
            if (element && element.getBoundingClientRect().top - containerTop <= 100) current = index;
        });
        setActiveSection((previous) => (current === -1 ? previous : current));

        if (container.scrollTop > 10) {
            onSavePositionRef.current?.({
                scrollTop: container.scrollTop,
                pageIndex: currentPageIdx,
                progress: nextProgress
            });
        }
    }, [toc]);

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
        container.addEventListener('scroll', handler, { passive: true });
        return () => {
            container.removeEventListener('scroll', handler);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [updateScroll]);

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
    }, []);

    const goToMark = useCallback((index: number, marks = marksRef.current) => {
        if (!marks.length) return;
        const normalized = ((index % marks.length) + marks.length) % marks.length;
        marks.forEach((mark, position) => mark.classList.toggle('is-active', position === normalized));
        marks[normalized].scrollIntoView({ block: 'center', behavior: 'smooth' });
        setSearchState({ index: normalized, total: marks.length });
    }, []);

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
            for (const node of textNodes) {
                const text = node.textContent || '';
                if (!text.trim()) continue;
                pattern.lastIndex = 0;
                const fragment = document.createDocumentFragment();
                let lastIndex = 0;
                let matched = false;
                let match: RegExpExecArray | null;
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
                    marks.push(mark);
                    lastIndex = match.index + match[0].length;
                }
                if (!matched) continue;
                if (lastIndex < text.length) fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
                node.parentNode?.replaceChild(fragment, node);
            }

            marksRef.current = marks;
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
            else clearSearchMarks();
        }, 200);
        return () => clearTimeout(timer);
    }, [searchInput, runSearch, clearSearchMarks]);

    useEffect(() => {
        if (!initialTarget) return;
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

            const hint = (initialTarget.text || '').replace(/[\u064B-\u0652\u0640]/g, '').trim();
            if (!chosen && hint) {
                chosen = pageMarks.find((mark) =>
                    (mark.textContent || '').replace(/[\u064B-\u0652\u0640]/g, '').includes(hint)
                );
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
            const containerRect = container.getBoundingClientRect();
            const pageRect = pageEl.getBoundingClientRect();
            container.scrollTo({
                top: Math.max(0, container.scrollTop + pageRect.top - containerRect.top - 16),
                behavior: 'smooth'
            });
            pageEl.classList.add('flash');
            setTimeout(() => pageEl.classList.remove('flash'), 2400);
        }, 420);
        return () => clearTimeout(timer);
    }, [initialTarget, goToMark]);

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
            const container = contentRef.current;
            if (!item || !container) return;
            const target = document.getElementById(item.id);
            if (!target) return;
            const containerRect = container.getBoundingClientRect();
            const targetRect = target.getBoundingClientRect();
            container.scrollTo({
                top: Math.max(0, container.scrollTop + targetRect.top - containerRect.top - 24),
                behavior: 'smooth'
            });
            setActiveSection(index);
        },
        [toc]
    );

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

    // Paint saved highlights inside .book-page__body using TreeWalker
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
            const probe = rawQuote.slice(0, 120);
            const pageScope =
                container.querySelector<HTMLElement>(`.book-page[data-index="${hl.pageIndex}"] .book-page__body`) ||
                container;

            const walker = document.createTreeWalker(pageScope, NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    const parent = (node as Text).parentElement;
                    if (!parent) return NodeFilter.FILTER_REJECT;
                    if (parent.closest('mark.reader-hl, mark.reader-hit, script, style')) {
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

            const candidates: Text[] = [];
            while (walker.nextNode()) candidates.push(walker.currentNode as Text);

            const needle = probe.length > 60 ? probe.slice(0, 60) : probe;
            for (const textNode of candidates) {
                const value = textNode.textContent || '';
                const at = value.indexOf(needle);
                if (at < 0) continue;
                const matchLen = Math.min(rawQuote.length, value.length - at);
                if (matchLen <= 0) continue;

                const before = value.slice(0, at);
                const middle = value.slice(at, at + matchLen);
                const after = value.slice(at + matchLen);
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
                textNode.parentNode?.replaceChild(frag, textNode);
                break;
            }
        }
    }, [bookHighlights, pages, bilingualDisplay, searchState.total]);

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
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });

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
        [bilingualDisplay, clearTtsHighlight, notify, stopTts, ttsRate, ttsSupported, ttsVoiceURI, ttsVoices]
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
        const container = contentRef.current;
        if (!container) return;
        if (typeof scrollTop === 'number' && scrollTop > 0) {
            container.scrollTo({ top: scrollTop, behavior: 'smooth' });
            return;
        }
        const pageEl = container.querySelector<HTMLElement>(`.book-page[data-index="${pageIndex}"]`);
        if (pageEl) {
            const cRect = container.getBoundingClientRect();
            const pRect = pageEl.getBoundingClientRect();
            container.scrollTo({
                top: Math.max(0, container.scrollTop + pRect.top - cRect.top - 16),
                behavior: 'smooth'
            });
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
        const target = bookBookmarks[0]?.scrollTop ?? bookmark;
        if (target === null) return;
        contentRef.current?.scrollTo({ top: target, behavior: 'smooth' });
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
        const containerRect = container.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        container.scrollTo({
            top: Math.max(0, container.scrollTop + targetRect.top - containerRect.top - container.clientHeight / 3),
            behavior: 'smooth'
        });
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
            const active = document.activeElement as HTMLElement | null;
            const typing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
            if (event.key === 'Escape') {
                onClose();
            } else if (event.key === 'ArrowDown' && !typing) {
                event.preventDefault();
                if (activeSection < toc.length - 1) scrollToSection(activeSection + 1);
            } else if (event.key === 'ArrowUp' && !typing) {
                event.preventDefault();
                if (activeSection > 0) scrollToSection(activeSection - 1);
            } else if (event.key === '/' && !typing) {
                event.preventDefault();
                searchInputRef.current?.focus();
            } else if (event.key.toLowerCase() === 'f' && !typing) {
                event.preventDefault();
                void toggleFullscreen();
            } else if (event.key.toLowerCase() === 'b' && !typing) {
                event.preventDefault();
                saveBookmark();
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [activeSection, toc.length, onClose, scrollToSection, fontSize]);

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
            <div className="reader__progress">
                <span style={{ width: `${progress}%` }} />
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
                                label={isAudioPlaying ? 'توقف کتاب صوتی همراه' : 'پخش کتاب صوتی همراه'}
                                active={isAudioPlaying}
                                onClick={onToggleLinkedAudio}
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
                    </div>

                    <span className="reader__divider" />

                    <div className="reader__group">
                        <IconButton
                            icon="arrowUp"
                            label="بخش قبلی"
                            onClick={() => scrollToSection(Math.max(0, activeSection - 1))}
                        />
                        <IconButton
                            icon="arrowDown"
                            label="بخش بعدی"
                            onClick={() => scrollToSection(Math.min(toc.length - 1, activeSection + 1))}
                        />
                    </div>

                    <div className="reader__search">
                        <Icon name="search" size={16} />
                        <input
                            ref={searchInputRef}
                            value={searchInput}
                            onChange={(event) => setSearchInput(event.target.value)}
                            placeholder="جست‌وجو در کتاب"
                            aria-label="جست‌وجو در متن کتاب"
                        />
                        <span className="reader__search-count">
                            {searchState.total
                                ? `${faNumber(searchState.index + 1)} / ${faNumber(searchState.total)}`
                                : searchInput
                                    ? 'یافت نشد'
                                    : ''}
                        </span>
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

            <div className="reader__body">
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
                            <div className="reader__toc-list">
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

                <div
                    className="reader__scroll"
                    ref={contentRef}
                    onScroll={() => updateScroll()}
                    onMouseUp={handleTextSelection}
                    onKeyUp={handleTextSelection}
                    onClick={handleContentClick}
                    style={{ ['--reader-font' as string]: `${fontSize}%` }}
                >
                    <div className="reader__pages">
                        {pages.map((page) => {
                            const label = page.marker || `صفحهٔ ${faNumber(page.index + 1)}`;
                            return (
                                <section
                                    className="book-page"
                                    key={page.index}
                                    data-index={page.index}
                                    data-label={label}
                                >
                                    <header className="book-page__head">
                                        <span>{title}</span>
                                        <em>{label}</em>
                                    </header>
                                    <div className="book-page__body" dangerouslySetInnerHTML={{ __html: page.html }} />
                                    {page.marker ? (
                                        <footer className="book-page__foot">
                                            <Icon name="book" size={13} /> {page.marker}
                                        </footer>
                                    ) : null}
                                </section>
                            );
                        })}
                    </div>
                    <div className="reader__end">
                        <span className="reader__end-mark">
                            <Icon name="books" size={20} />
                        </span>
                        <strong>پایان کتاب</strong>
                        <p>امید است این مطالعه برایتان سودمند بوده باشد.</p>
                        <button type="button" onClick={onClose}>
                            بازگشت به کتابخانه
                        </button>
                    </div>
                </div>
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
