import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { cn, faNumber } from '../../lib/format';
import { renderRawPageHtml, splitRawBookPages, type RawBookPage } from '../../lib/markdown';
import type { BookHighlight, BookSummary, HighlightColor } from '../../types';
import { Icon } from '../icons';
import { Button, IconButton } from '../ui/Controls';

export type CompanionMode = 'notes' | 'book';

const COLOR_LABELS: Record<HighlightColor, string> = {
    amber: 'کهربایی',
    emerald: 'سبز',
    sky: 'آبی',
    rose: 'رز'
};

interface ReaderSplitPaneProps {
    mode: CompanionMode;
    onModeChange: (mode: CompanionMode) => void;
    currentBook: BookSummary;
    currentPages: RawBookPage[];
    libraryBooks: BookSummary[];
    initialCompanionBook?: string | null;
    highlights: BookHighlight[];
    onJumpToPage: (pageIndex: number) => void;
    onAddQuickNote?: (noteText: string) => Promise<void>;
    onUpdateHighlight?: (id: string, patch: { note?: string; color?: HighlightColor }) => Promise<BookHighlight>;
    onDeleteHighlight?: (id: string) => Promise<BookHighlight[]>;
    onClose: () => void;
}

export function ReaderSplitPane({
    mode,
    onModeChange,
    currentBook,
    currentPages,
    libraryBooks,
    initialCompanionBook,
    highlights,
    onJumpToPage,
    onAddQuickNote,
    onUpdateHighlight,
    onDeleteHighlight,
    onClose
}: ReaderSplitPaneProps) {
    const [selectedBookName, setSelectedBookName] = useState<string>(
        initialCompanionBook || currentBook.filename
    );
    const [companionContent, setCompanionContent] = useState<string | null>(null);
    const [loadingBook, setLoadingBook] = useState(false);
    const [selectedPageIdx, setSelectedPageIdx] = useState(0);
    const [quickNote, setQuickNote] = useState('');
    const [noteFilter, setNoteFilter] = useState('');
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editDraft, setEditDraft] = useState('');
    const bookScrollRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (initialCompanionBook) {
            setSelectedBookName(initialCompanionBook);
        }
    }, [initialCompanionBook]);

    useEffect(() => {
        if (mode === 'book' && bookScrollRef.current) {
            bookScrollRef.current.scrollTop = 0;
        }
    }, [mode, selectedBookName, selectedPageIdx]);

    useEffect(() => {
        if (mode !== 'book') return;
        if (!selectedBookName || selectedBookName === currentBook.filename) {
            setCompanionContent(null);
            return;
        }
        let cancelled = false;
        setLoadingBook(true);
        api.content(selectedBookName)
            .then((payload) => {
                if (cancelled) return;
                setCompanionContent(payload.content);
                setSelectedPageIdx(0);
            })
            .catch(() => {
                if (!cancelled) setCompanionContent('');
            })
            .finally(() => {
                if (!cancelled) setLoadingBook(false);
            });
        return () => {
            cancelled = true;
        };
    }, [mode, selectedBookName, currentBook.filename]);

    const companionPages = useMemo(() => {
        if (selectedBookName === currentBook.filename) return currentPages;
        if (!companionContent) return [];
        return splitRawBookPages(companionContent);
    }, [selectedBookName, currentBook.filename, currentPages, companionContent]);

    const activeCompanionPage = companionPages[Math.min(selectedPageIdx, Math.max(0, companionPages.length - 1))];
    const activeCompanionHtml = useMemo(
        () => (activeCompanionPage ? renderRawPageHtml(activeCompanionPage) : ''),
        [activeCompanionPage]
    );

    const filteredHighlights = useMemo(() => {
        const q = noteFilter.trim().toLowerCase();
        const sorted = [...highlights].sort((a, b) => a.pageIndex - b.pageIndex);
        if (!q) return sorted;
        return sorted.filter(
            (h) => h.quote.toLowerCase().includes(q) || h.note.toLowerCase().includes(q)
        );
    }, [highlights, noteFilter]);

    const handleQuickNote = async () => {
        if (!quickNote.trim() || !onAddQuickNote) return;
        await onAddQuickNote(quickNote.trim());
        setQuickNote('');
    };

    const handleSaveEdit = async (id: string) => {
        if (!onUpdateHighlight) return;
        await onUpdateHighlight(id, { note: editDraft.trim() });
        setEditingId(null);
        setEditDraft('');
    };

    return (
        <aside className="reader-split-pane" aria-label="نمای دوتایی مطالعه">
            <div className="reader-split-pane__head">
                <div className="reader-split-pane__tabs" role="tablist">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'notes'}
                        className={cn(mode === 'notes' && 'is-active')}
                        onClick={() => onModeChange('notes')}
                    >
                        <Icon name="quote" size={14} /> یادداشت کنار متن
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'book'}
                        className={cn(mode === 'book' && 'is-active')}
                        onClick={() => onModeChange('book')}
                    >
                        <Icon name="layers" size={14} /> کتاب یا فصل دیگر
                    </button>
                </div>
                <IconButton icon="close" size={15} label="بستن نمای دوتایی" onClick={onClose} />
            </div>

            {mode === 'notes' ? (
                <div className="reader-split-pane__notes">
                    {onAddQuickNote ? (
                        <div className="reader-split-quick">
                            <textarea
                                className="input"
                                rows={2}
                                placeholder="ثبت یادداشت سریع برای صفحهٔ فعلی…"
                                value={quickNote}
                                onChange={(e) => setQuickNote(e.target.value)}
                            />
                            <Button
                                variant="primary"
                                size="sm"
                                icon="plus"
                                disabled={!quickNote.trim()}
                                onClick={() => void handleQuickNote()}
                            >
                                افزودن
                            </Button>
                        </div>
                    ) : null}

                    <input
                        type="search"
                        className="input input--compact"
                        placeholder="جست‌وجو در یادداشت‌های این کتاب…"
                        value={noteFilter}
                        onChange={(e) => setNoteFilter(e.target.value)}
                    />

                    <div className="reader-split-pane__scroll">
                        {filteredHighlights.length === 0 ? (
                            <p className="reader__toc-empty">
                                هنوز یادداشت یا هایلایتی ثبت نشده است. بخشی از متن را انتخاب کنید یا یادداشت سریع بنویسید.
                            </p>
                        ) : (
                            filteredHighlights.map((hl) => (
                                <article key={hl.id} className={cn('split-note-card', `split-note-card--${hl.color}`)}>
                                    <div className="split-note-card__top">
                                        <button
                                            type="button"
                                            className="split-note-card__loc"
                                            onClick={() => onJumpToPage(hl.pageIndex)}
                                        >
                                            {hl.pageLabel || `صفحهٔ ${faNumber(hl.pageIndex + 1)}`} · {COLOR_LABELS[hl.color]}
                                        </button>
                                        <div className="split-note-card__acts">
                                            {onUpdateHighlight ? (
                                                <button
                                                    type="button"
                                                    title="ویرایش یادداشت"
                                                    onClick={() => {
                                                        setEditingId(hl.id);
                                                        setEditDraft(hl.note || '');
                                                    }}
                                                >
                                                    <Icon name="edit" size={13} />
                                                </button>
                                            ) : null}
                                            {onDeleteHighlight ? (
                                                <button
                                                    type="button"
                                                    title="حذف"
                                                    onClick={() => void onDeleteHighlight(hl.id)}
                                                >
                                                    <Icon name="trash" size={13} />
                                                </button>
                                            ) : null}
                                        </div>
                                    </div>
                                    <blockquote>{hl.quote}</blockquote>
                                    {editingId === hl.id ? (
                                        <div className="split-note-card__edit">
                                            <textarea
                                                className="input"
                                                rows={3}
                                                value={editDraft}
                                                onChange={(e) => setEditDraft(e.target.value)}
                                                autoFocus
                                            />
                                            <div>
                                                <Button variant="primary" size="sm" onClick={() => void handleSaveEdit(hl.id)}>
                                                    ذخیره
                                                </Button>
                                                <Button variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                                                    انصراف
                                                </Button>
                                            </div>
                                        </div>
                                    ) : hl.note ? (
                                        <p className="split-note-card__note">{hl.note}</p>
                                    ) : null}
                                </article>
                            ))
                        )}
                    </div>
                </div>
            ) : (
                <div className="reader-split-pane__book">
                    <div className="reader-split-pane__controls">
                        <select
                            className="input select select--compact"
                            value={selectedBookName}
                            onChange={(e) => setSelectedBookName(e.target.value)}
                            aria-label="انتخاب کتاب برای مقایسه"
                        >
                            <option value={currentBook.filename}>
                                همین کتاب ({currentBook.frontmatter['نام کتاب'] || currentBook.filename})
                            </option>
                            {libraryBooks
                                .filter((b) => b.filename !== currentBook.filename)
                                .map((b) => (
                                    <option key={b.filename} value={b.filename}>
                                        {b.frontmatter['نام کتاب'] || b.filename}
                                    </option>
                                ))}
                        </select>
                        {companionPages.length > 1 ? (
                            <div className="reader-split-pane__pager">
                                <IconButton
                                    icon="arrowUp"
                                    size={14}
                                    label="صفحهٔ قبلی"
                                    disabled={selectedPageIdx <= 0}
                                    onClick={() => setSelectedPageIdx((p) => Math.max(0, p - 1))}
                                />
                                <span>
                                    {faNumber(selectedPageIdx + 1)} / {faNumber(companionPages.length)}
                                </span>
                                <IconButton
                                    icon="arrowDown"
                                    size={14}
                                    label="صفحهٔ بعدی"
                                    disabled={selectedPageIdx >= companionPages.length - 1}
                                    onClick={() => setSelectedPageIdx((p) => Math.min(companionPages.length - 1, p + 1))}
                                />
                            </div>
                        ) : null}
                    </div>

                    <div className="reader-split-pane__scroll reader-split-pane__content" ref={bookScrollRef}>
                        {loadingBook ? (
                            <p className="reader__toc-empty">در حال بارگذاری کتاب…</p>
                        ) : activeCompanionPage ? (
                            <article className="book-page reader-split-pane__page">
                                {activeCompanionPage.marker ? (
                                    <header className="book-page__head">
                                        <span>{selectedBookName === currentBook.filename ? 'بخش دیگر' : selectedBookName}</span>
                                        <em>{activeCompanionPage.marker}</em>
                                    </header>
                                ) : null}
                                <div
                                    className="book-page__body"
                                    dangerouslySetInnerHTML={{ __html: activeCompanionHtml }}
                                />
                            </article>
                        ) : (
                            <p className="reader__toc-empty">متنی برای نمایش پیدا نشد.</p>
                        )}
                    </div>
                </div>
            )}
        </aside>
    );
}
