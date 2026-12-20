import { useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { cn, faNumber } from '../../lib/format';
import type {
    BookHighlight,
    BookStudyRecord,
    BookSummary,
    HighlightColor
} from '../../types';
import { Icon } from '../icons';
import { Button } from '../ui/Controls';
import type { StudyTotals } from '../../hooks/useStudyState';

interface NotesLibraryViewProps {
    records: Record<string, BookStudyRecord>;
    books: BookSummary[];
    totals: StudyTotals;
    loading: boolean;
    onOpenBook: (filename: string, pageIndex?: number, quote?: string) => void;
    onUpdateHighlight: (
        filename: string,
        id: string,
        patch: { note?: string; color?: HighlightColor }
    ) => Promise<BookHighlight>;
    onDeleteHighlight: (filename: string, id: string) => Promise<BookHighlight[]>;
    onDeleteBookmark: (filename: string, id: string) => Promise<unknown>;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

const COLORS: { value: HighlightColor | 'all'; label: string }[] = [
    { value: 'all', label: 'همهٔ رنگ‌ها' },
    { value: 'amber', label: 'کهربایی' },
    { value: 'emerald', label: 'زمردی' },
    { value: 'sky', label: 'آسمانی' },
    { value: 'rose', label: 'سرخابی' }
];

export function NotesLibraryView({
    records,
    books,
    totals,
    loading,
    onOpenBook,
    onUpdateHighlight,
    onDeleteHighlight,
    onDeleteBookmark,
    notify
}: NotesLibraryViewProps) {
    const [query, setQuery] = useState('');
    const [bookFilter, setBookFilter] = useState('all');
    const [colorFilter, setColorFilter] = useState<HighlightColor | 'all'>('all');
    const [notesOnly, setNotesOnly] = useState(false);
    const [viewMode, setViewMode] = useState<'highlights' | 'bookmarks'>('highlights');
    const [editingId, setEditingId] = useState<string | null>(null);
    const [noteDraft, setNoteDraft] = useState('');
    const [colorDraft, setColorDraft] = useState<HighlightColor>('amber');
    const [savingId, setSavingId] = useState<string | null>(null);

    const bookMetaMap = useMemo(() => {
        const map = new Map<string, BookSummary>();
        for (const book of books) map.set(book.filename, book);
        return map;
    }, [books]);

    const booksWithStudy = useMemo(() => {
        return Object.values(records)
            .filter((rec) => (rec.highlights?.length || 0) > 0 || (rec.bookmarks?.length || 0) > 0)
            .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    }, [records]);

    const filteredGroups = useMemo(() => {
        const q = query.trim().toLocaleLowerCase('fa');
        return booksWithStudy
            .filter((rec) => bookFilter === 'all' || rec.filename === bookFilter)
            .map((rec) => {
                const book = bookMetaMap.get(rec.filename);
                const title = String(book?.frontmatter['نام کتاب'] || rec.filename.replace(/\.md$/i, ''));
                const author = String(book?.frontmatter['نویسنده'] || '');

                const highlights = (rec.highlights || []).filter((hl) => {
                    if (colorFilter !== 'all' && hl.color !== colorFilter) return false;
                    if (notesOnly && !hl.note.trim()) return false;
                    if (!q) return true;
                    return (
                        hl.quote.toLocaleLowerCase('fa').includes(q) ||
                        hl.note.toLocaleLowerCase('fa').includes(q) ||
                        title.toLocaleLowerCase('fa').includes(q) ||
                        author.toLocaleLowerCase('fa').includes(q)
                    );
                });

                const bookmarks = (rec.bookmarks || []).filter((bm) => {
                    if (!q) return true;
                    return (
                        bm.label.toLocaleLowerCase('fa').includes(q) ||
                        bm.pageLabel.toLocaleLowerCase('fa').includes(q) ||
                        title.toLocaleLowerCase('fa').includes(q)
                    );
                });

                return { rec, title, author, highlights, bookmarks };
            })
            .filter((group) =>
                viewMode === 'highlights' ? group.highlights.length > 0 : group.bookmarks.length > 0
            );
    }, [booksWithStudy, bookFilter, bookMetaMap, colorFilter, notesOnly, query, viewMode]);

    const copyQuote = async (title: string, author: string, hl: BookHighlight) => {
        const parts = [`«${hl.quote}»`];
        if (hl.note.trim()) parts.push(`یادداشت: ${hl.note.trim()}`);
        const cite = [title, author, hl.pageLabel].filter(Boolean).join(' — ');
        parts.push(`(${cite})`);
        try {
            await navigator.clipboard.writeText(parts.join('\n\n'));
            notify('نقل‌قول با منبع کپی شد.', 'success');
        } catch {
            notify('کپی انجام نشد.', 'error');
        }
    };

    const startEdit = (hl: BookHighlight) => {
        setEditingId(hl.id);
        setNoteDraft(hl.note);
        setColorDraft(hl.color);
    };

    const saveEdit = async (filename: string, hl: BookHighlight) => {
        setSavingId(hl.id);
        try {
            await onUpdateHighlight(filename, hl.id, { note: noteDraft.trim(), color: colorDraft });
            setEditingId(null);
            notify('یادداشت ذخیره شد.', 'success');
        } catch (err) {
            notify(err instanceof Error ? err.message : 'ذخیرهٔ یادداشت انجام نشد.', 'error');
        } finally {
            setSavingId(null);
        }
    };

    const exportUrl =
        bookFilter !== 'all' ? api.studyExportUrl(bookFilter) : api.studyExportUrl();

    return (
        <section className="notes-view" aria-label="یادداشت‌ها و نقل‌قول‌های من">
            <div className="notes-hero">
                <div className="notes-hero__copy">
                    <span className="notes-hero__kicker">دفترچهٔ مطالعهٔ آفلاین</span>
                    <h1>یادداشت‌ها و نقل‌قول‌های من</h1>
                    <p>
                        همهٔ هایلایت‌ها، یادداشت‌های حاشیه و نشانک‌های شما روی سرور ذخیره می‌شوند و در مرورگرها یا دستگاه‌های مختلف در دسترس می‌مانند.
                    </p>
                </div>
                <div className="notes-hero__actions">
                    <a className="btn btn--primary btn--sm" href={exportUrl} download>
                        <Icon name="download" size={16} />
                        {bookFilter !== 'all' ? 'خروجی Markdown این کتاب' : 'خروجی Markdown همهٔ یادداشت‌ها'}
                    </a>
                </div>
            </div>

            <div className="notes-stats">
                <div className="notes-stat">
                    <strong>{faNumber(totals.highlights)}</strong>
                    <span>هایلایت و نقل‌قول</span>
                </div>
                <div className="notes-stat">
                    <strong>{faNumber(totals.notes)}</strong>
                    <span>یادداشت حاشیه</span>
                </div>
                <div className="notes-stat">
                    <strong>{faNumber(totals.bookmarks)}</strong>
                    <span>نشانک ثبت‌شده</span>
                </div>
                <div className="notes-stat">
                    <strong>{faNumber(totals.booksWithNotes)}</strong>
                    <span>کتاب دارای یادداشت</span>
                </div>
            </div>

            <div className="notes-toolbar">
                <div className="notes-toolbar__tabs" role="tablist">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'highlights'}
                        className={cn(viewMode === 'highlights' && 'is-active')}
                        onClick={() => setViewMode('highlights')}
                    >
                        <Icon name="quote" size={15} /> نقل‌قول‌ها و یادداشت‌ها ({faNumber(totals.highlights)})
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={viewMode === 'bookmarks'}
                        className={cn(viewMode === 'bookmarks' && 'is-active')}
                        onClick={() => setViewMode('bookmarks')}
                    >
                        <Icon name="bookmark" size={15} /> نشانک‌ها ({faNumber(totals.bookmarks)})
                    </button>
                </div>

                <div className="notes-toolbar__controls">
                    <div className="notes-search">
                        <Icon name="search" size={15} />
                        <input
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="جست‌وجو در نقل‌قول یا یادداشت…"
                            aria-label="جست‌وجو در یادداشت‌ها"
                        />
                    </div>
                    <select
                        className="input select notes-select"
                        value={bookFilter}
                        onChange={(e) => setBookFilter(e.target.value)}
                        aria-label="فیلتر بر اساس کتاب"
                    >
                        <option value="all">همهٔ کتاب‌ها</option>
                        {booksWithStudy.map((rec) => {
                            const b = bookMetaMap.get(rec.filename);
                            const label = String(b?.frontmatter['نام کتاب'] || rec.filename.replace(/\.md$/i, ''));
                            return (
                                <option key={rec.filename} value={rec.filename}>
                                    {label}
                                </option>
                            );
                        })}
                    </select>
                    {viewMode === 'highlights' ? (
                        <>
                            <div className="notes-color-filter" role="group" aria-label="فیلتر رنگ">
                                {COLORS.map((c) => (
                                    <button
                                        key={c.value}
                                        type="button"
                                        title={c.label}
                                        className={cn(
                                            'notes-color-btn',
                                            c.value !== 'all' && `hl-swatch hl-swatch--${c.value}`,
                                            colorFilter === c.value && 'is-active'
                                        )}
                                        onClick={() => setColorFilter(c.value)}
                                    >
                                        {c.value === 'all' ? 'همه' : null}
                                    </button>
                                ))}
                            </div>
                            <label className="notes-only-check">
                                <input
                                    type="checkbox"
                                    checked={notesOnly}
                                    onChange={(e) => setNotesOnly(e.target.checked)}
                                />
                                فقط یادداشت‌دارها
                            </label>
                        </>
                    ) : null}
                </div>
            </div>

            {loading && !booksWithStudy.length ? (
                <div className="notes-empty">
                    <Icon name="clock" size={26} />
                    <p>در حال بارگذاری یادداشت‌ها…</p>
                </div>
            ) : filteredGroups.length === 0 ? (
                <div className="notes-empty">
                    <Icon name={viewMode === 'highlights' ? 'quote' : 'bookmark'} size={28} />
                    <strong>
                        {booksWithStudy.length === 0
                            ? 'هنوز هیچ یادداشت یا نشانکی ثبت نشده است'
                            : 'موردی مطابق فیلتر انتخابی پیدا نشد'}
                    </strong>
                    <p>
                        {booksWithStudy.length === 0
                            ? 'هنگام مطالعهٔ هر کتاب، بخشی از متن را انتخاب کنید تا آن را هایلایت کنید یا یادداشت حاشیه بنویسید.'
                            : 'عبارت جست‌وجو یا فیلتر رنگ و کتاب را تغییر دهید.'}
                    </p>
                </div>
            ) : (
                <div className="notes-groups">
                    {filteredGroups.map((group) => (
                        <article key={group.rec.filename} className="notes-group">
                            <header className="notes-group__head">
                                <div className="notes-group__titles">
                                    <h2>{group.title}</h2>
                                    {group.author ? <small>{group.author}</small> : null}
                                </div>
                                <div className="notes-group__actions">
                                    <a
                                        className="btn btn--ghost btn--sm"
                                        href={api.studyExportUrl(group.rec.filename)}
                                        download
                                    >
                                        <Icon name="download" size={14} /> خروجی MD
                                    </a>
                                    <Button
                                        variant="soft"
                                        size="sm"
                                        icon="book"
                                        onClick={() => onOpenBook(group.rec.filename)}
                                    >
                                        باز کردن کتاب
                                    </Button>
                                </div>
                            </header>

                            {viewMode === 'highlights' ? (
                                <div className="notes-list">
                                    {group.highlights.map((hl) => {
                                        const isEditing = editingId === hl.id;
                                        return (
                                            <div key={hl.id} className={`notes-item notes-item--${hl.color}`}>
                                                <blockquote className="notes-item__quote">«{hl.quote}»</blockquote>
                                                {isEditing ? (
                                                    <div className="notes-item__edit">
                                                        <div className="hl-modal__colors">
                                                            {(['amber', 'emerald', 'sky', 'rose'] as HighlightColor[]).map((c) => (
                                                                <button
                                                                    key={c}
                                                                    type="button"
                                                                    className={cn(
                                                                        `hl-swatch hl-swatch--${c}`,
                                                                        colorDraft === c && 'is-active'
                                                                    )}
                                                                    onClick={() => setColorDraft(c)}
                                                                />
                                                            ))}
                                                        </div>
                                                        <textarea
                                                            className="input textarea"
                                                            rows={3}
                                                            value={noteDraft}
                                                            onChange={(e) => setNoteDraft(e.target.value)}
                                                            placeholder="یادداشت حاشیه…"
                                                        />
                                                        <div className="notes-item__edit-actions">
                                                            <Button
                                                                variant="primary"
                                                                size="sm"
                                                                disabled={savingId === hl.id}
                                                                onClick={() => void saveEdit(group.rec.filename, hl)}
                                                            >
                                                                ذخیره
                                                            </Button>
                                                            <Button
                                                                variant="soft"
                                                                size="sm"
                                                                onClick={() => setEditingId(null)}
                                                            >
                                                                انصراف
                                                            </Button>
                                                        </div>
                                                    </div>
                                                ) : hl.note.trim() ? (
                                                    <p className="notes-item__note">{hl.note}</p>
                                                ) : null}

                                                <footer className="notes-item__foot">
                                                    <span className="notes-item__meta">{hl.pageLabel}</span>
                                                    <div className="notes-item__btns">
                                                        <button
                                                            type="button"
                                                            onClick={() => onOpenBook(group.rec.filename, hl.pageIndex, hl.quote)}
                                                        >
                                                            <Icon name="external" size={13} /> رفتن به متن
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => void copyQuote(group.title, group.author, hl)}
                                                        >
                                                            <Icon name="copy" size={13} /> کپی نقل‌قول
                                                        </button>
                                                        <button type="button" onClick={() => startEdit(hl)}>
                                                            <Icon name="edit" size={13} /> ویرایش
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="is-danger"
                                                            onClick={() => {
                                                                void onDeleteHighlight(group.rec.filename, hl.id)
                                                                    .then(() => notify('هایلایت حذف شد.', 'info'))
                                                                    .catch(() => notify('حذف انجام نشد.', 'error'));
                                                            }}
                                                        >
                                                            <Icon name="trash" size={13} /> حذف
                                                        </button>
                                                    </div>
                                                </footer>
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div className="notes-list">
                                    {group.bookmarks.map((bm) => (
                                        <div key={bm.id} className="notes-bm-row">
                                            <button
                                                type="button"
                                                className="notes-bm-row__go"
                                                onClick={() => onOpenBook(group.rec.filename, bm.pageIndex)}
                                            >
                                                <Icon name="bookmark" size={15} />
                                                <div>
                                                    <strong>{bm.label}</strong>
                                                    <small>{bm.pageLabel}</small>
                                                </div>
                                            </button>
                                            <button
                                                type="button"
                                                className="notes-bm-row__del"
                                                title="حذف نشانک"
                                                onClick={() => {
                                                    void onDeleteBookmark(group.rec.filename, bm.id)
                                                        .then(() => notify('نشانک حذف شد.', 'info'))
                                                        .catch(() => notify('حذف نشانک انجام نشد.', 'error'));
                                                }}
                                            >
                                                <Icon name="trash" size={14} />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </article>
                    ))}
                </div>
            )}
        </section>
    );
}
