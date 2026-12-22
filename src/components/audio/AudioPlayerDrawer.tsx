import { useEffect, useMemo, useState } from 'react';
import type { AudioPlayerControls, SleepTimerMode } from '../../hooks/useAudioPlayer';
import { api } from '../../lib/api';
import { extractHeadingsFromMarkdown, matchChapterToHeading, type BookHeadingRef } from '../../lib/audioMatch';
import { cn, faBytes, faDuration, faNumber, formatClockTime, hashString, initials } from '../../lib/format';
import type { AudiobookSummary } from '../../types';
import { Icon } from '../icons';
import { Button, Rating, Segmented } from '../ui/Controls';
import { Modal } from '../ui/Modal';
import { AudioWaveformBar } from './AudioWaveformBar';

const SPEEDS = [0.75, 1, 1.15, 1.25, 1.5, 1.75, 2];

const SLEEP_OPTIONS: { value: SleepTimerMode; label: string }[] = [
    { value: 'off', label: 'خاموش' },
    { value: 10, label: '۱۰ دقیقه' },
    { value: 15, label: '۱۵ دقیقه' },
    { value: 30, label: '۳۰ دقیقه' },
    { value: 45, label: '۴۵ دقیقه' },
    { value: 60, label: '۶۰ دقیقه' },
    { value: 'chapter', label: 'پایان فصل' }
];

const COVER_PAIRS: [string, string][] = [
    ['#6366f1', '#22d3ee'],
    ['#8b5cf6', '#ec4899'],
    ['#0ea5e9', '#6366f1'],
    ['#10b981', '#22d3ee'],
    ['#f59e0b', '#ef4444'],
    ['#14b8a6', '#8b5cf6']
];

interface AudioPlayerDrawerProps {
    audiobook: AudiobookSummary | null;
    allAudiobooks?: AudiobookSummary[];
    open: boolean;
    player: AudioPlayerControls;
    onClose: () => void;
    onEdit: (book: AudiobookSummary) => void;
    onDelete: (id: string) => Promise<void>;
    onSaveMeta: (
        id: string,
        patch: { rating?: number; finished?: boolean; notes?: string }
    ) => Promise<AudiobookSummary>;
    onOpenLinkedBook?: (filename: string, headingIndex?: number) => void;
}

export function AudioPlayerDrawer({
    audiobook,
    allAudiobooks = [],
    open,
    player,
    onClose,
    onEdit,
    onDelete,
    onSaveMeta,
    onOpenLinkedBook
}: AudioPlayerDrawerProps) {
    const [tab, setTab] = useState<'chapters' | 'bookmarks' | 'queue' | 'notes'>('chapters');
    const [bookmarkLabel, setBookmarkLabel] = useState('');
    const [quickBmNote, setQuickBmNote] = useState('');
    const [notesDraft, setNotesDraft] = useState('');
    const [savingNotes, setSavingNotes] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [coverFailed, setCoverFailed] = useState(false);
    const [linkedHeadings, setLinkedHeadings] = useState<BookHeadingRef[]>([]);

    useEffect(() => {
        if (!audiobook) return;
        setNotesDraft(audiobook.notes || '');
        setConfirmDelete(false);
        setCoverFailed(false);
    }, [audiobook?.id]);

    useEffect(() => {
        if (!open || !audiobook?.linkedBook) {
            setLinkedHeadings([]);
            return;
        }
        let cancelled = false;
        api.content(audiobook.linkedBook)
            .then((payload) => {
                if (cancelled) return;
                setLinkedHeadings(extractHeadingsFromMarkdown(payload.content));
            })
            .catch(() => {
                if (!cancelled) setLinkedHeadings([]);
            });
        return () => {
            cancelled = true;
        };
    }, [open, audiobook?.linkedBook]);

    const chapterHeadingMatches = useMemo(() => {
        if (!audiobook || !linkedHeadings.length) return [];
        return audiobook.tracks.map((track, idx) => matchChapterToHeading(track.title, idx, linkedHeadings));
    }, [audiobook, linkedHeadings]);

    if (!audiobook) return null;

    const isCurrent = player.activeBook?.id === audiobook.id;
    const activeTrackIdx = isCurrent ? player.trackIndex : audiobook.progress.trackIndex;
    const activeTime = isCurrent ? player.currentTime : audiobook.progress.currentTime;
    const activeTrack = audiobook.tracks[activeTrackIdx] || audiobook.tracks[0];
    const activeDuration = isCurrent ? player.duration : activeTrack?.duration || 0;
    const pair = COVER_PAIRS[hashString(audiobook.title) % COVER_PAIRS.length];
    const trackBookmarks = audiobook.bookmarks.filter((bm) => bm.trackIndex === activeTrackIdx);
    const queuedBooks = player.queue
        .map((id) => allAudiobooks.find((b) => b.id === id))
        .filter((b): b is AudiobookSummary => Boolean(b));
    const isQueued = player.queue.includes(audiobook.id);

    const handleAddBookmark = async () => {
        if (!isCurrent) {
            player.playBook(audiobook);
        }
        await player.addBookmark(bookmarkLabel.trim() || `نشانک فصل ${faNumber(activeTrackIdx + 1)}`);
        setBookmarkLabel('');
    };

    const handleSaveNotes = async () => {
        setSavingNotes(true);
        try {
            await onSaveMeta(audiobook.id, { notes: notesDraft });
        } finally {
            setSavingNotes(false);
        }
    };

    return (
        <Modal
            open={open}
            title={audiobook.title}
            kicker={audiobook.narrator ? `با صدای ${audiobook.narrator}` : audiobook.author || 'کتاب صوتی'}
            icon="headphones"
            size="xl"
            onClose={onClose}
        >
            <div className="audio-studio">
                <div className="audio-studio__side">
                    <div
                        className="audio-studio__cover"
                        style={{ ['--cover-a' as string]: pair[0], ['--cover-b' as string]: pair[1] }}
                    >
                        {audiobook.coverUrl && !coverFailed ? (
                            <img
                                src={audiobook.coverUrl}
                                alt={audiobook.title}
                                referrerPolicy="no-referrer"
                                onError={() => setCoverFailed(true)}
                            />
                        ) : (
                            <div className="audio-studio__cover-fallback">
                                <span>{initials(audiobook.title)}</span>
                                <Icon name="headphones" size={28} />
                            </div>
                        )}
                    </div>

                    <div className="audio-studio__facts">
                        <span>{audiobook.author || 'نویسنده نامشخص'}</span>
                        {audiobook.narrator ? (
                            <>
                                <span aria-hidden="true">·</span>
                                <span>راوی: {audiobook.narrator}</span>
                            </>
                        ) : null}
                        {audiobook.section ? (
                            <>
                                <span aria-hidden="true">·</span>
                                <span>{audiobook.section}</span>
                            </>
                        ) : null}
                    </div>

                    <div className="audio-studio__stats">
                        <div>
                            <small>مدت کل</small>
                            <strong>{audiobook.totalDuration > 0 ? faDuration(audiobook.totalDuration) : 'نامشخص'}</strong>
                        </div>
                        <div>
                            <small>فصل‌ها</small>
                            <strong>{faNumber(audiobook.trackCount)}</strong>
                        </div>
                        <div>
                            <small>حجم</small>
                            <strong>{faBytes(audiobook.totalSize)}</strong>
                        </div>
                    </div>

                    <div className="audio-studio__player-box">
                        <div className="audio-studio__now">
                            <span>فصل {faNumber(activeTrackIdx + 1)}</span>
                            <strong>{activeTrack?.title}</strong>
                        </div>

                        <AudioWaveformBar
                            trackKey={`${audiobook.id}:${activeTrackIdx}`}
                            streamUrl={activeTrack?.streamUrl || ''}
                            trackSizeBytes={activeTrack?.size || 0}
                            currentTime={activeTime}
                            duration={activeDuration}
                            bookmarks={trackBookmarks}
                            loopA={isCurrent ? player.loopA : null}
                            loopB={isCurrent ? player.loopB : null}
                            loopEnabled={isCurrent ? player.loopEnabled : false}
                            onSeek={(val) => {
                                if (!isCurrent) player.playBook(audiobook, activeTrackIdx, val);
                                else player.seekTo(val);
                            }}
                        />

                        <div className="audio-studio__times" dir="ltr">
                            <span>{formatClockTime(activeTime)}</span>
                            <span>{formatClockTime(activeDuration)}</span>
                        </div>

                        <div className="audio-quick-bm">
                            <input
                                type="text"
                                className="input input--compact"
                                placeholder={`یادداشت لحظه‌ای در ${formatClockTime(activeTime)}…`}
                                value={quickBmNote}
                                onChange={(e) => setQuickBmNote(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        if (!isCurrent) player.playBook(audiobook);
                                        void player.addBookmark(
                                            quickBmNote.trim() || `نشانک در ${formatClockTime(activeTime)}`
                                        );
                                        setQuickBmNote('');
                                    }
                                }}
                            />
                            <button
                                type="button"
                                className="audio-quick-bm__btn"
                                title="ثبت نشانک در همین لحظه"
                                onClick={() => {
                                    if (!isCurrent) player.playBook(audiobook);
                                    void player.addBookmark(
                                        quickBmNote.trim() || `نشانک در ${formatClockTime(activeTime)}`
                                    );
                                    setQuickBmNote('');
                                }}
                            >
                                <Icon name="bookmark" size={14} />
                                <span>ثبت</span>
                            </button>
                        </div>

                        <div className="audio-studio__controls">
                            <button
                                type="button"
                                className="audio-studio__ctrl"
                                onClick={() => (isCurrent ? player.prevTrack() : player.playBook(audiobook, Math.max(0, activeTrackIdx - 1), 0))}
                                disabled={activeTrackIdx === 0 && activeTime < 5}
                                title="فصل قبلی"
                            >
                                <Icon name="skipForward" size={18} />
                            </button>
                            <button
                                type="button"
                                className="audio-studio__ctrl audio-studio__ctrl--skip"
                                onClick={() => (isCurrent ? player.skipBy(-15) : player.playBook(audiobook, activeTrackIdx, Math.max(0, activeTime - 15)))}
                                title="۱۵ ثانیه به عقب"
                            >
                                -۱۵
                            </button>
                            <button
                                type="button"
                                className="audio-studio__play-btn"
                                onClick={() => (isCurrent ? player.togglePlay() : player.playBook(audiobook))}
                                title={isCurrent && player.playing ? 'توقف موقت' : 'پخش'}
                            >
                                <Icon name={isCurrent && player.playing ? 'pause' : 'play'} size={22} />
                            </button>
                            <button
                                type="button"
                                className="audio-studio__ctrl audio-studio__ctrl--skip"
                                onClick={() => (isCurrent ? player.skipBy(30) : player.playBook(audiobook, activeTrackIdx, activeTime + 30))}
                                title="۳۰ ثانیه به جلو"
                            >
                                +۳۰
                            </button>
                            <button
                                type="button"
                                className="audio-studio__ctrl"
                                onClick={() => (isCurrent ? player.nextTrack() : player.playBook(audiobook, Math.min(audiobook.tracks.length - 1, activeTrackIdx + 1), 0))}
                                disabled={activeTrackIdx + 1 >= audiobook.tracks.length}
                                title="فصل بعدی"
                            >
                                <Icon name="skipBack" size={18} />
                            </button>
                        </div>

                        <div className="audio-studio__speed-row">
                            <span>سرعت پخش</span>
                            <div className="audio-studio__speeds" dir="ltr">
                                {SPEEDS.map((rate) => (
                                    <button
                                        key={rate}
                                        type="button"
                                        className={cn('audio-speed-btn', Math.abs(player.playbackRate - rate) < 0.05 && 'is-active')}
                                        onClick={() => player.setPlaybackRate(rate)}
                                    >
                                        {rate}×
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="audio-studio__sleep-row">
                            <span>
                                <Icon name="moonTimer" size={14} /> تایمر خواب هوشمند
                                {player.sleepRemainingSeconds !== null ? (
                                    <em dir="ltr">
                                        {' '}({formatClockTime(player.sleepRemainingSeconds)}
                                        {player.sleepRemainingSeconds <= 30 ? ' · کاهش صدا' : ''})
                                    </em>
                                ) : null}
                            </span>
                            <select
                                className="input select select--compact"
                                value={String(player.sleepMode)}
                                onChange={(e) => {
                                    const raw = e.target.value;
                                    player.setSleepTimer(raw === 'off' || raw === 'chapter' ? raw : (Number(raw) as SleepTimerMode));
                                }}
                            >
                                {SLEEP_OPTIONS.map((opt) => (
                                    <option key={String(opt.value)} value={String(opt.value)}>
                                        {opt.label}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="audio-pro-strip">
                            <button
                                type="button"
                                className={cn('audio-pro-btn', player.voiceBoost && 'is-on')}
                                onClick={() => player.setVoiceBoost(!player.voiceBoost)}
                                title="فیلتر تقویت وضوح صدای گوینده و متعادل‌سازی بلندی صدا"
                            >
                                <Icon name="mic" size={13} /> تقویت صدا
                            </button>
                            <button
                                type="button"
                                className={cn('audio-pro-btn', player.skipSilence && 'is-on', player.silenceBoosting && 'is-fast')}
                                onClick={() => player.setSkipSilence(!player.skipSilence)}
                                title="عبور سریع‌تر از سکوت‌های طولانی میان جملات"
                            >
                                <Icon name="bolt" size={13} /> حذف سکوت
                            </button>
                        </div>

                        <div className="audio-ab-strip" role="group" aria-label="تکرار بازه A-B برای یادگیری زبان">
                            <span className="audio-ab-strip__label">
                                <Icon name="repeat" size={13} /> تکرار بازه:
                            </span>
                            <button
                                type="button"
                                className={cn('audio-pro-btn', player.loopA !== null && 'is-on')}
                                onClick={() => player.setLoopA(isCurrent ? undefined : activeTime)}
                            >
                                A {player.loopA !== null ? formatClockTime(player.loopA) : ''}
                            </button>
                            <button
                                type="button"
                                className={cn('audio-pro-btn', player.loopB !== null && 'is-on')}
                                onClick={() => player.setLoopB(isCurrent ? undefined : activeTime)}
                            >
                                B {player.loopB !== null ? formatClockTime(player.loopB) : ''}
                            </button>
                            {player.loopA !== null || player.loopB !== null ? (
                                <>
                                    {player.loopA !== null && player.loopB !== null ? (
                                        <button
                                            type="button"
                                            className={cn('audio-pro-btn', player.loopEnabled && 'is-on')}
                                            onClick={player.toggleLoop}
                                        >
                                            {player.loopEnabled ? 'روشن' : 'مکث'}
                                        </button>
                                    ) : null}
                                    <button
                                        type="button"
                                        className="audio-pro-btn"
                                        onClick={player.clearLoop}
                                        title="پاک‌کردن بازه"
                                    >
                                        <Icon name="close" size={12} />
                                    </button>
                                </>
                            ) : null}
                        </div>
                    </div>

                    <div className="audio-studio__actions">
                        <div className="audio-studio__rating">
                            <Rating
                                value={audiobook.rating}
                                onChange={(val) => void onSaveMeta(audiobook.id, { rating: val })}
                                size={18}
                            />
                            <button
                                type="button"
                                className={cn('btn btn--sm', audiobook.finished ? 'btn--primary' : 'btn--soft')}
                                onClick={() => void onSaveMeta(audiobook.id, { finished: !audiobook.finished })}
                            >
                                <Icon name="check" size={14} />
                                {audiobook.finished ? 'شنیده‌شده' : 'علامت شنیده‌شده'}
                            </button>
                        </div>

                        {audiobook.linkedBook && onOpenLinkedBook ? (
                            <Button
                                variant="soft"
                                size="sm"
                                icon="book"
                                onClick={() => {
                                    onClose();
                                    onOpenLinkedBook(audiobook.linkedBook);
                                }}
                            >
                                مطالعهٔ کتاب متنی همراه
                            </Button>
                        ) : null}

                        <div className="audio-studio__edit-row">
                            <Button variant="soft" size="sm" icon="edit" onClick={() => onEdit(audiobook)}>
                                ویرایش مشخصات
                            </Button>
                            <Button
                                variant={isQueued ? 'primary' : 'soft'}
                                size="sm"
                                icon={isQueued ? 'check' : 'plus'}
                                onClick={() =>
                                    isQueued ? player.removeFromQueue(audiobook.id) : player.addToQueue(audiobook.id)
                                }
                            >
                                {isQueued ? 'در صف پخش' : 'افزودن به صف'}
                            </Button>
                            {!confirmDelete ? (
                                <Button variant="ghost" size="sm" icon="trash" onClick={() => setConfirmDelete(true)}>
                                    حذف
                                </Button>
                            ) : (
                                <div className="audio-studio__confirm-del">
                                    <Button
                                        variant="danger"
                                        size="sm"
                                        onClick={() => {
                                            if (isCurrent) player.closePlayer();
                                            void onDelete(audiobook.id).then(onClose);
                                        }}
                                    >
                                        تأیید حذف فایل‌ها
                                    </Button>
                                    <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                                        انصراف
                                    </Button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                <div className="audio-studio__main">
                    <Segmented
                        value={tab}
                        onChange={setTab}
                        ariaLabel="بخش‌های کتاب صوتی"
                        options={[
                            { value: 'chapters', label: 'فصل‌ها', icon: 'list', count: audiobook.trackCount },
                            { value: 'bookmarks', label: 'نشانک‌ها', icon: 'bookmark', count: audiobook.bookmarks.length },
                            { value: 'queue', label: 'صف پخش', icon: 'play', count: queuedBooks.length },
                            { value: 'notes', label: 'یادداشت', icon: 'file' }
                        ]}
                    />

                    {tab === 'chapters' ? (
                        <div className="audio-chapters">
                            {audiobook.tracks.map((track, idx) => {
                                const active = idx === activeTrackIdx;
                                const syncedHeading = chapterHeadingMatches[idx] ?? null;
                                return (
                                    <div key={track.id} className={cn('audio-chapter-row', active && 'is-active')}>
                                        <button
                                            type="button"
                                            className={cn('audio-chapter', active && 'is-active')}
                                            onClick={() => player.playBook(audiobook, idx, 0)}
                                        >
                                            <span className="audio-chapter__num">
                                                {active && isCurrent && player.playing ? (
                                                    <Icon name="volume" size={14} />
                                                ) : (
                                                    faNumber(idx + 1)
                                                )}
                                            </span>
                                            <span className="audio-chapter__copy">
                                                <strong>{track.title}</strong>
                                                <small>
                                                    {track.format}
                                                    {track.bitrate ? ` · ${faNumber(track.bitrate)} kbps` : ''}
                                                    {' · '}
                                                    {faBytes(track.size)}
                                                </small>
                                                {syncedHeading ? (
                                                    <span className="audio-chapter__sync-tag">
                                                        <Icon name="link" size={11} /> همگام با: {syncedHeading.text}
                                                    </span>
                                                ) : null}
                                            </span>
                                            <span className="audio-chapter__dur" dir="ltr">
                                                {track.duration > 0 ? formatClockTime(track.duration) : '—'}
                                            </span>
                                        </button>
                                        {syncedHeading && audiobook.linkedBook && onOpenLinkedBook ? (
                                            <button
                                                type="button"
                                                className="audio-chapter__jump-text"
                                                title={`رفتن به سرفصل «${syncedHeading.text}» در متن کتاب`}
                                                onClick={() => {
                                                    onClose();
                                                    onOpenLinkedBook(audiobook.linkedBook, syncedHeading.index);
                                                }}
                                            >
                                                <Icon name="book" size={14} />
                                            </button>
                                        ) : null}
                                    </div>
                                );
                            })}
                        </div>
                    ) : null}

                    {tab === 'bookmarks' ? (
                        <div className="audio-bookmarks">
                            <div className="audio-bookmarks__add">
                                <input
                                    className="input"
                                    value={bookmarkLabel}
                                    onChange={(e) => setBookmarkLabel(e.target.value)}
                                    placeholder={`عنوان نشانک در ${formatClockTime(activeTime)}…`}
                                    onKeyDown={(e) => e.key === 'Enter' && void handleAddBookmark()}
                                />
                                <Button variant="primary" size="sm" icon="bookmark" onClick={() => void handleAddBookmark()}>
                                    ثبت نشانک
                                </Button>
                            </div>
                            {audiobook.bookmarks.length === 0 ? (
                                <div className="audio-bookmarks__empty">
                                    <Icon name="bookmark" size={24} />
                                    <p>هنوز نشانکی برای این کتاب صوتی ثبت نشده است.</p>
                                </div>
                            ) : (
                                <div className="audio-bookmarks__list">
                                    {audiobook.bookmarks.map((bm) => (
                                        <div key={bm.id} className="audio-bookmark-item">
                                            <button
                                                type="button"
                                                className="audio-bookmark-item__jump"
                                                onClick={() => player.playBook(audiobook, bm.trackIndex, bm.time)}
                                            >
                                                <Icon name="play" size={13} />
                                                <div>
                                                    <strong>{bm.label}</strong>
                                                    <small>
                                                        فصل {faNumber(bm.trackIndex + 1)} ·{' '}
                                                        <span dir="ltr">{formatClockTime(bm.time)}</span>
                                                    </small>
                                                </div>
                                            </button>
                                            <button
                                                type="button"
                                                className="audio-bookmark-item__del"
                                                onClick={() => void player.deleteBookmark(bm.id)}
                                                aria-label="حذف نشانک"
                                            >
                                                <Icon name="trash" size={14} />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : null}

                    {tab === 'queue' ? (
                        <div className="audio-queue">
                            <div className="audio-queue__head">
                                <span>
                                    {queuedBooks.length
                                        ? `${faNumber(queuedBooks.length)} کتاب در صف پخش خودکار`
                                        : 'صف پخش خالی است'}
                                </span>
                                {queuedBooks.length ? (
                                    <Button variant="ghost" size="sm" icon="trash" onClick={() => player.clearQueue()}>
                                        پاک‌کردن صف
                                    </Button>
                                ) : null}
                            </div>
                            {queuedBooks.length === 0 ? (
                                <div className="audio-bookmarks__empty">
                                    <Icon name="list" size={24} />
                                    <p>از دکمهٔ «افزودن به صف» روی کارت‌های کتاب صوتی استفاده کنید تا پس از پایان کتاب فعلی، به‌صورت خودکار پخش شوند.</p>
                                </div>
                            ) : (
                                <div className="audio-queue__list">
                                    {queuedBooks.map((item, idx) => (
                                        <div key={item.id} className="audio-queue-item">
                                            <span className="audio-queue-item__num">{faNumber(idx + 1)}</span>
                                            <button
                                                type="button"
                                                className="audio-queue-item__body"
                                                onClick={() => {
                                                    player.removeFromQueue(item.id);
                                                    player.playBook(item);
                                                }}
                                            >
                                                <strong>{item.title}</strong>
                                                <small>
                                                    {item.narrator || item.author || 'کتاب صوتی'}
                                                    {item.totalDuration > 0 ? ` · ${faDuration(item.totalDuration)}` : ''}
                                                </small>
                                            </button>
                                            <div className="audio-queue-item__acts">
                                                <button
                                                    type="button"
                                                    disabled={idx === 0}
                                                    title="بالا"
                                                    onClick={() => player.moveQueueItem(idx, idx - 1)}
                                                >
                                                    <Icon name="arrowUp" size={13} />
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={idx === queuedBooks.length - 1}
                                                    title="پایین"
                                                    onClick={() => player.moveQueueItem(idx, idx + 1)}
                                                >
                                                    <Icon name="arrowDown" size={13} />
                                                </button>
                                                <button
                                                    type="button"
                                                    title="حذف از صف"
                                                    onClick={() => player.removeFromQueue(item.id)}
                                                >
                                                    <Icon name="close" size={13} />
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : null}

                    {tab === 'notes' ? (
                        <div className="audio-notes">
                            <textarea
                                className="input textarea textarea--tall"
                                value={notesDraft}
                                onChange={(e) => setNotesDraft(e.target.value)}
                                placeholder="یادداشت‌ها، خلاصه‌برداری و نکته‌های این کتاب صوتی…"
                            />
                            <div className="audio-notes__foot">
                                <small>
                                    مسیر: <span dir="ltr">{audiobook.folder || audiobook.tracks[0]?.relativePath}</span>
                                </small>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    icon="save"
                                    disabled={savingNotes}
                                    onClick={() => void handleSaveNotes()}
                                >
                                    {savingNotes ? 'در حال ذخیره…' : 'ذخیرهٔ یادداشت'}
                                </Button>
                            </div>
                        </div>
                    ) : null}
                </div>
            </div>
        </Modal>
    );
}
