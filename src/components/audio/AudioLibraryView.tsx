import { useMemo, useState } from 'react';
import type { AudioPlayerControls } from '../../hooks/useAudioPlayer';
import { findSmartAudioLinks } from '../../lib/audioMatch';
import { cn, faBytes, faDuration, faNumber, formatClockTime, hashString, initials } from '../../lib/format';
import { normalizeText } from '../../lib/filters';
import type { AudiobookSummary, AudiobooksPayload, BookSummary } from '../../types';
import { Icon } from '../icons';
import { Button, EmptyState, Rating, Segmented } from '../ui/Controls';

const COVER_PAIRS: [string, string][] = [
    ['#6366f1', '#22d3ee'],
    ['#8b5cf6', '#ec4899'],
    ['#0ea5e9', '#6366f1'],
    ['#10b981', '#22d3ee'],
    ['#f59e0b', '#ef4444'],
    ['#14b8a6', '#8b5cf6'],
    ['#f43f5e', '#f59e0b'],
    ['#3b82f6', '#14b8a6']
];

type AudioStatusFilter = 'all' | 'in-progress' | 'finished' | 'favorites';
type AudioSortMode = 'recent' | 'title' | 'author' | 'duration' | 'rating';

interface AudioLibraryViewProps {
    audiobooks: AudiobookSummary[];
    textBooks?: BookSummary[];
    stats: AudiobooksPayload['stats'];
    audioDir: string;
    loading: boolean;
    error: string;
    player: AudioPlayerControls;
    onAddAudio: () => void;
    onRescan: () => void;
    onInspect: (book: AudiobookSummary) => void;
    onEdit: (book: AudiobookSummary) => void;
    onToggleFinished: (book: AudiobookSummary) => void;
    onOpenLinkedBook: (filename: string) => void;
    onLinkBook?: (audioId: string, filename: string) => Promise<void>;
}

function estimateBookProgressPercent(book: AudiobookSummary, player: AudioPlayerControls): number {
    if (book.finished) return 100;
    const isCurrent = player.activeBook?.id === book.id;
    const trackIdx = isCurrent ? player.trackIndex : book.progress.trackIndex;
    const currentTime = isCurrent ? player.currentTime : book.progress.currentTime;
    if (book.totalDuration <= 0) {
        if (book.trackCount <= 1) return 0;
        return Math.round((trackIdx / book.trackCount) * 100);
    }
    let listened = currentTime;
    for (let i = 0; i < trackIdx && i < book.tracks.length; i += 1) {
        listened += book.tracks[i].duration || 0;
    }
    return Math.min(100, Math.max(0, Math.round((listened / book.totalDuration) * 100)));
}

function AudiobookCard({
    book,
    view,
    isPlaying,
    isActive,
    isQueued,
    progressPct,
    onPlay,
    onToggleQueue,
    onInspect,
    onEdit,
    onToggleFinished,
    onOpenLinkedBook
}: {
    book: AudiobookSummary;
    view: 'grid' | 'list';
    isPlaying: boolean;
    isActive: boolean;
    isQueued: boolean;
    progressPct: number;
    onPlay: () => void;
    onToggleQueue: () => void;
    onInspect: () => void;
    onEdit: () => void;
    onToggleFinished: () => void;
    onOpenLinkedBook: () => void;
}) {
    const [coverFailed, setCoverFailed] = useState(false);
    const pair = COVER_PAIRS[hashString(book.title) % COVER_PAIRS.length];

    return (
        <article
            className={cn('book-card audio-card', `book-card--${view}`, isActive && 'is-audio-active')}
            style={{ ['--cover-a' as string]: pair[0], ['--cover-b' as string]: pair[1] }}
        >
            <div
                className="book-card__cover audio-card__cover"
                onClick={onInspect}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === 'Enter' && onInspect()}
            >
                {book.coverUrl && !coverFailed ? (
                    <img
                        src={book.coverUrl}
                        alt={book.title}
                        className="audio-card__cover-img"
                        referrerPolicy="no-referrer"
                        onError={() => setCoverFailed(true)}
                    />
                ) : (
                    <>
                        <span className="book-card__pattern" aria-hidden="true" />
                        <span className="book-card__initial">{initials(book.title)}</span>
                    </>
                )}

                <span className="audio-card__scrim" aria-hidden="true" />
                <span className="book-card__section">{book.section || book.formats.join(' / ')}</span>

                <button
                    type="button"
                    className={cn('audio-card__play-fab', isPlaying && 'is-playing')}
                    onClick={(e) => {
                        e.stopPropagation();
                        onPlay();
                    }}
                    title={isPlaying ? 'توقف پخش' : 'پخش کتاب صوتی'}
                    aria-label={isPlaying ? `توقف ${book.title}` : `پخش ${book.title}`}
                >
                    <Icon name={isPlaying ? 'pause' : 'play'} size={18} />
                </button>

                <span className="book-card__cover-bottom">
                    <span className="book-card__cover-title">{book.title}</span>
                    <span className="book-card__cover-mark">
                        <Icon name="headphones" size={15} />
                    </span>
                </span>

                {book.finished ? (
                    <span className="book-card__read">
                        <Icon name="check" size={12} /> شنیده‌شده
                    </span>
                ) : null}

                {progressPct > 0 ? (
                    <span className="audio-card__progress-track" aria-label={`پیشرفت ${faNumber(progressPct)} درصد`}>
                        <span className="audio-card__progress-fill" style={{ width: `${progressPct}%` }} />
                    </span>
                ) : null}
            </div>

            <div className="book-card__body">
                <div className="book-card__heading">
                    <h3 onClick={onInspect} title={book.title}>
                        {book.title}
                    </h3>
                    <Rating value={book.rating} readOnly size={13} />
                </div>

                <div className="book-card__meta">
                    <span>
                        <Icon name="user" size={13} />
                        {book.author || 'نویسندهٔ نامشخص'}
                    </span>
                    {book.narrator ? (
                        <span>
                            <Icon name="mic" size={13} />
                            راوی: {book.narrator}
                        </span>
                    ) : null}
                </div>

                <div className="audio-card__details">
                    <span>{book.trackCount > 1 ? `${faNumber(book.trackCount)} فصل` : 'تک‌فایل'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                        {book.totalDuration > 0 ? faDuration(book.totalDuration) : 'مدت نامشخص'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{book.formats.join('، ')}</span>
                    {progressPct > 0 && !book.finished ? (
                        <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{faNumber(progressPct)}٪</span>
                        </>
                    ) : null}
                </div>

                {book.tags.length > 0 ? (
                    <div className="book-card__tags">
                        {book.tags.slice(0, 3).map((tag) => (
                            <span key={tag} className="chip chip--tiny">
                                {tag}
                            </span>
                        ))}
                    </div>
                ) : null}

                <div className="book-card__footer">
                    <span className="book-card__folder" title={book.folder || 'قفسهٔ صوتی'}>
                        <Icon name="folder" size={13} />
                        {book.folder || (book.source === 'library' ? 'کتابخانهٔ متنی' : 'قفسهٔ صوتی')}
                    </span>
                    <span className="book-card__size">{faBytes(book.totalSize)}</span>
                </div>

                <div className="book-card__actions">
                    <button type="button" className="book-action book-action--primary" onClick={onPlay}>
                        <Icon name={isPlaying ? 'pause' : 'play'} size={14} />
                        {isPlaying ? 'توقف' : progressPct > 0 && !book.finished ? 'ادامه' : 'پخش'}
                    </button>
                    <button type="button" className="book-action" onClick={onInspect} title="فصل‌ها و نشانک‌ها">
                        <Icon name="list" size={14} />
                    </button>
                    <button
                        type="button"
                        className={cn('book-action', isQueued && 'is-on')}
                        onClick={onToggleQueue}
                        title={isQueued ? 'حذف از صف پخش' : 'افزودن به صف پخش'}
                    >
                        <Icon name={isQueued ? 'check' : 'plus'} size={14} />
                    </button>
                    {book.linkedBook ? (
                        <button type="button" className="book-action" onClick={onOpenLinkedBook} title="باز کردن کتاب متنی همراه">
                            <Icon name="book" size={14} />
                        </button>
                    ) : null}
                    <button type="button" className="book-action" onClick={onEdit} title="ویرایش مشخصات">
                        <Icon name="edit" size={14} />
                    </button>
                    <button
                        type="button"
                        className={cn('book-action', book.finished && 'is-on')}
                        onClick={onToggleFinished}
                        title={book.finished ? 'علامت‌گذاری به‌عنوان شنیده‌نشده' : 'علامت‌گذاری به‌عنوان شنیده‌شده'}
                    >
                        <Icon name="check" size={14} />
                    </button>
                </div>
            </div>
        </article>
    );
}

export function AudioLibraryView({
    audiobooks,
    textBooks = [],
    stats,
    audioDir,
    loading,
    error,
    player,
    onAddAudio,
    onRescan,
    onInspect,
    onEdit,
    onToggleFinished,
    onOpenLinkedBook,
    onLinkBook
}: AudioLibraryViewProps) {
    const [query, setQuery] = useState('');
    const [sectionFilter, setSectionFilter] = useState('');
    const [formatFilter, setFormatFilter] = useState('');
    const [statusFilter, setStatusFilter] = useState<AudioStatusFilter>('all');
    const [sort, setSort] = useState<AudioSortMode>('recent');
    const [view, setView] = useState<'grid' | 'list'>('grid');
    const [linkingAll, setLinkingAll] = useState(false);

    const smartSuggestions = useMemo(
        () => (onLinkBook && textBooks.length ? findSmartAudioLinks(audiobooks, textBooks, 52) : []),
        [audiobooks, textBooks, onLinkBook]
    );

    const sections = useMemo(() => {
        const set = new Set<string>();
        for (const b of audiobooks) {
            if (b.section) set.add(b.section);
        }
        return [...set].sort((a, b) => a.localeCompare(b, 'fa'));
    }, [audiobooks]);

    const formats = useMemo(() => {
        const set = new Set<string>();
        for (const b of audiobooks) {
            for (const f of b.formats) set.add(f);
        }
        return [...set].sort();
    }, [audiobooks]);

    const filtered = useMemo(() => {
        const q = normalizeText(query);
        const list = audiobooks.filter((book) => {
            if (sectionFilter && book.section !== sectionFilter) return false;
            if (formatFilter && !book.formats.includes(formatFilter)) return false;
            if (statusFilter === 'finished' && !book.finished) return false;
            if (statusFilter === 'favorites' && book.rating <= 0) return false;
            if (statusFilter === 'in-progress') {
                const started = book.progress.trackIndex > 0 || book.progress.currentTime > 10;
                if (!started || book.finished) return false;
            }
            if (q) {
                const hay = normalizeText(
                    [book.title, book.author, book.narrator, book.section, book.folder, ...book.tags].join(' ')
                );
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const sorted = [...list];
        sorted.sort((a, b) => {
            switch (sort) {
                case 'title':
                    return a.title.localeCompare(b.title, 'fa');
                case 'author':
                    return (a.author || '').localeCompare(b.author || '', 'fa');
                case 'duration':
                    return b.totalDuration - a.totalDuration;
                case 'rating':
                    return b.rating - a.rating;
                case 'recent':
                default:
                    return (Date.parse(b.modifiedAt) || 0) - (Date.parse(a.modifiedAt) || 0);
            }
        });
        return sorted;
    }, [audiobooks, formatFilter, query, sectionFilter, sort, statusFilter]);

    return (
        <section className="audio-library" id="audio-library">
            <div className="audio-hero">
                <div className="audio-hero__copy">
                    <span className="hero__badge">
                        <Icon name="headphones" size={14} />
                        کتابخانهٔ صوتی
                    </span>
                    <h1 className="audio-hero__title">شنیدن کتاب‌ها با آرامش و تمرکز</h1>
                    <p className="audio-hero__desc">
                        پشتیبانی از فایل‌های MP3، M4B، M4A، OGG، OPUS، FLAC، WAV و AAC — با دسته‌بندی خودکار فصل‌ها،
                        ذخیرهٔ لحظه‌ای زمان پخش، نشانک‌گذاری صوتی، تایمر خواب و اتصال به کتاب‌های متنی.
                    </p>
                    <div className="hero__stats">
                        <div className="hero-stat">
                            <span className="hero-stat__value tabular-nums">{loading ? '—' : faNumber(stats.totalBooks)}</span>
                            <span className="hero-stat__label">کتاب صوتی</span>
                        </div>
                        <div className="hero-stat">
                            <span className="hero-stat__value tabular-nums">{loading ? '—' : faNumber(stats.totalTracks)}</span>
                            <span className="hero-stat__label">فصل و فایل صوتی</span>
                        </div>
                        <div className="hero-stat">
                            <span className="hero-stat__value tabular-nums">
                                {loading ? '—' : stats.totalDuration > 0 ? formatClockTime(stats.totalDuration) : '۰:۰۰'}
                            </span>
                            <span className="hero-stat__label">مجموع زمان صوتی</span>
                        </div>
                        <div className="hero-stat">
                            <span className="hero-stat__value tabular-nums">{loading ? '—' : faNumber(stats.finishedCount)}</span>
                            <span className="hero-stat__label">شنیده‌شده</span>
                        </div>
                    </div>
                </div>

                <div className="audio-hero__actions">
                    <Button variant="primary" size="md" icon="upload" onClick={onAddAudio}>
                        افزودن فایل یا پوشهٔ صوتی
                    </Button>
                    <Button variant="soft" size="sm" icon="refresh" onClick={onRescan} disabled={loading}>
                        بازخوانی تگ‌ها و پوشه
                    </Button>
                    {audioDir ? (
                        <small className="audio-hero__dir" dir="ltr" title={audioDir}>
                            {audioDir}
                        </small>
                    ) : null}
                </div>
            </div>

            {smartSuggestions.length > 0 && onLinkBook ? (
                <div className="audio-smart-links" role="region" aria-label="پیشنهاد اتصال هوشمند کتاب صوتی و متنی">
                    <div className="audio-smart-links__head">
                        <div>
                            <strong>
                                <Icon name="sparkles" size={15} /> {faNumber(smartSuggestions.length)} پیشنهاد اتصال هوشمند
                            </strong>
                            <small>جفت‌سازی خودکار بر اساس تشابه عنوان و نویسنده با کتاب‌های متنی شما</small>
                        </div>
                        {smartSuggestions.filter((s) => s.score >= 72).length > 1 ? (
                            <Button
                                variant="primary"
                                size="sm"
                                icon="link"
                                disabled={linkingAll}
                                onClick={async () => {
                                    setLinkingAll(true);
                                    try {
                                        for (const item of smartSuggestions.filter((s) => s.score >= 72)) {
                                            await onLinkBook(item.audiobook.id, item.book.filename);
                                        }
                                    } finally {
                                        setLinkingAll(false);
                                    }
                                }}
                            >
                                اتصال همهٔ موارد مطمئن
                            </Button>
                        ) : null}
                    </div>
                    <div className="audio-smart-links__list">
                        {smartSuggestions.slice(0, 4).map((s) => {
                            const bookTitle = String(s.book.frontmatter['نام کتاب'] || s.book.filename);
                            return (
                                <div key={`${s.audiobook.id}-${s.book.filename}`} className="audio-smart-link-row">
                                    <div className="audio-smart-link-row__info">
                                        <strong>{s.audiobook.title}</strong>
                                        <span className="audio-smart-link-row__arrow">⇄</span>
                                        <span>{bookTitle}</span>
                                        <em>{faNumber(s.score)}٪ · {s.reason}</em>
                                    </div>
                                    <Button
                                        variant="soft"
                                        size="sm"
                                        icon="link"
                                        onClick={() => void onLinkBook(s.audiobook.id, s.book.filename)}
                                    >
                                        اتصال
                                    </Button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            ) : null}

            <div className="audio-toolbar">
                <div className="audio-toolbar__search">
                    <Icon name="search" size={17} />
                    <input
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="جست‌وجو در عنوان، نویسنده، راوی، موضوع یا برچسب…"
                        aria-label="جست‌وجو در کتابخانه صوتی"
                    />
                    {query ? (
                        <button type="button" onClick={() => setQuery('')} aria-label="پاک‌کردن جست‌وجو">
                            <Icon name="close" size={15} />
                        </button>
                    ) : null}
                </div>

                <div className="audio-toolbar__filters">
                    <Segmented
                        value={statusFilter}
                        onChange={setStatusFilter}
                        ariaLabel="وضعیت شنیدن"
                        options={[
                            { value: 'all', label: 'همه' },
                            { value: 'in-progress', label: 'در حال گوش‌دادن' },
                            { value: 'finished', label: 'شنیده‌شده' },
                            { value: 'favorites', label: 'محبوب‌ها' }
                        ]}
                    />

                    {sections.length > 0 ? (
                        <select
                            className="input select select--compact"
                            value={sectionFilter}
                            onChange={(e) => setSectionFilter(e.target.value)}
                            aria-label="موضوع"
                        >
                            <option value="">همهٔ موضوع‌ها</option>
                            {sections.map((s) => (
                                <option key={s} value={s}>
                                    {s}
                                </option>
                            ))}
                        </select>
                    ) : null}

                    {formats.length > 1 ? (
                        <select
                            className="input select select--compact"
                            value={formatFilter}
                            onChange={(e) => setFormatFilter(e.target.value)}
                            aria-label="فرمت صوتی"
                        >
                            <option value="">همهٔ فرمت‌ها</option>
                            {formats.map((f) => (
                                <option key={f} value={f}>
                                    {f}
                                </option>
                            ))}
                        </select>
                    ) : null}

                    <select
                        className="input select select--compact"
                        value={sort}
                        onChange={(e) => setSort(e.target.value as AudioSortMode)}
                        aria-label="مرتب‌سازی"
                    >
                        <option value="recent">تازه‌ترین</option>
                        <option value="title">عنوان</option>
                        <option value="author">نویسنده</option>
                        <option value="duration">مدت زمان</option>
                        <option value="rating">امتیاز</option>
                    </select>

                    <Segmented
                        value={view}
                        onChange={setView}
                        ariaLabel="نمای کتاب‌های صوتی"
                        options={[
                            { value: 'grid', label: 'شبکه‌ای', icon: 'grid' },
                            { value: 'list', label: 'فهرست', icon: 'list' }
                        ]}
                    />
                </div>
            </div>

            {error ? (
                <div className="error-banner" role="alert">
                    <Icon name="alert" size={18} />
                    <span>{error}</span>
                    <button type="button" onClick={onRescan}>
                        تلاش دوباره
                    </button>
                </div>
            ) : null}

            {loading ? (
                <div className="book-skeleton-grid">
                    {Array.from({ length: 6 }).map((_, i) => (
                        <div key={i} className="book-skeleton" />
                    ))}
                </div>
            ) : filtered.length > 0 ? (
                <div className={cn('book-grid', view === 'list' && 'book-grid--list')}>
                    {filtered.map((book) => {
                        const isActive = player.activeBook?.id === book.id;
                        const isPlaying = isActive && player.playing;
                        const progressPct = estimateBookProgressPercent(book, player);
                        return (
                            <AudiobookCard
                                key={book.id}
                                book={book}
                                view={view}
                                isActive={isActive}
                                isPlaying={isPlaying}
                                isQueued={player.queue.includes(book.id)}
                                progressPct={progressPct}
                                onPlay={() => (isActive ? player.togglePlay() : player.playBook(book))}
                                onToggleQueue={() =>
                                    player.queue.includes(book.id)
                                        ? player.removeFromQueue(book.id)
                                        : player.addToQueue(book.id)
                                }
                                onInspect={() => onInspect(book)}
                                onEdit={() => onEdit(book)}
                                onToggleFinished={() => onToggleFinished(book)}
                                onOpenLinkedBook={() => book.linkedBook && onOpenLinkedBook(book.linkedBook)}
                            />
                        );
                    })}
                </div>
            ) : (
                <EmptyState
                    icon={query || sectionFilter || formatFilter || statusFilter !== 'all' ? 'search' : 'headphones'}
                    title={
                        audiobooks.length === 0
                            ? 'کتابخانهٔ صوتی هنوز خالی است'
                            : 'کتاب صوتی با این فیلتر پیدا نشد'
                    }
                    description={
                        audiobooks.length === 0
                            ? 'فایل‌های MP3، M4B، M4A، OGG یا پوشهٔ فصل‌های کتاب صوتی خود را اضافه کنید تا با جلد، راوی و ادامهٔ پخش خودکار گوش دهید.'
                            : 'عبارت جست‌وجو یا فیلترها را تغییر دهید تا کتاب‌های صوتی نمایش داده شوند.'
                    }
                    action={
                        <div className="empty-state__actions">
                            {audiobooks.length > 0 ? (
                                <Button
                                    variant="soft"
                                    size="sm"
                                    icon="refresh"
                                    onClick={() => {
                                        setQuery('');
                                        setSectionFilter('');
                                        setFormatFilter('');
                                        setStatusFilter('all');
                                    }}
                                >
                                    پاک‌کردن فیلترها
                                </Button>
                            ) : null}
                            <Button variant="primary" size="sm" icon="upload" onClick={onAddAudio}>
                                افزودن کتاب صوتی
                            </Button>
                        </div>
                    }
                />
            )}
        </section>
    );
}
