import { useState } from 'react';
import type { AudioPlayerControls, SleepTimerMode } from '../../hooks/useAudioPlayer';
import { cn, faNumber, formatClockTime, hashString, initials } from '../../lib/format';
import { Icon } from '../icons';

const SPEEDS = [0.75, 1, 1.15, 1.25, 1.5, 1.75, 2];

const COVER_PAIRS: [string, string][] = [
    ['#6366f1', '#22d3ee'],
    ['#8b5cf6', '#ec4899'],
    ['#0ea5e9', '#6366f1'],
    ['#10b981', '#22d3ee'],
    ['#f59e0b', '#ef4444'],
    ['#14b8a6', '#8b5cf6']
];

interface AudioMiniPlayerProps {
    player: AudioPlayerControls;
    onOpenLinkedBook?: (filename: string) => void;
}

export function AudioMiniPlayer({ player, onOpenLinkedBook }: AudioMiniPlayerProps) {
    const [coverFailed, setCoverFailed] = useState(false);
    const { activeBook, trackIndex, playing, buffering, currentTime, duration, playbackRate } = player;

    if (!activeBook) return null;
    const track = activeBook.tracks[trackIndex];
    const pair = COVER_PAIRS[hashString(activeBook.title) % COVER_PAIRS.length];
    const pct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

    const cycleSpeed = () => {
        const idx = SPEEDS.findIndex((s) => Math.abs(s - playbackRate) < 0.05);
        const next = SPEEDS[(idx + 1) % SPEEDS.length];
        player.setPlaybackRate(next);
    };

    const cycleSleep = () => {
        const modes: SleepTimerMode[] = ['off', 15, 30, 60, 'chapter'];
        const idx = modes.indexOf(player.sleepMode);
        player.setSleepTimer(modes[(idx + 1) % modes.length]);
    };

    return (
        <aside className="audio-mini" aria-label="پخش‌کنندهٔ کتاب صوتی">
            <div className="audio-mini__progress-wrap">
                <input
                    type="range"
                    className="audio-mini__range"
                    min={0}
                    max={duration || 100}
                    step={0.5}
                    value={Math.min(currentTime, duration || 100)}
                    onChange={(e) => player.seekTo(Number(e.target.value))}
                    aria-label="موقعیت پخش"
                    style={{ ['--progress-pct' as string]: `${pct}%` }}
                />
            </div>

            <div className="audio-mini__inner">
                <button
                    type="button"
                    className="audio-mini__info"
                    onClick={() => player.setDrawerOpen(true)}
                    title="باز کردن جزئیات و فهرست فصل‌ها"
                >
                    <span
                        className="audio-mini__cover"
                        style={{ ['--cover-a' as string]: pair[0], ['--cover-b' as string]: pair[1] }}
                    >
                        {activeBook.coverUrl && !coverFailed ? (
                            <img
                                src={activeBook.coverUrl}
                                alt={activeBook.title}
                                referrerPolicy="no-referrer"
                                onError={() => setCoverFailed(true)}
                            />
                        ) : (
                            <span>{initials(activeBook.title)}</span>
                        )}
                    </span>
                    <span className="audio-mini__titles">
                        <strong>{activeBook.title}</strong>
                        <small>
                            {activeBook.trackCount > 1
                                ? `فصل ${faNumber(trackIndex + 1)} از ${faNumber(activeBook.trackCount)} · ${track?.title || ''}`
                                : track?.title || activeBook.narrator || activeBook.author || 'کتاب صوتی'}
                        </small>
                    </span>
                </button>

                <div className="audio-mini__transport">
                    {activeBook.trackCount > 1 ? (
                        <button
                            type="button"
                            className="audio-mini__icon-btn"
                            onClick={player.prevTrack}
                            title="فصل قبلی"
                            aria-label="فصل قبلی"
                        >
                            <Icon name="skipForward" size={16} />
                        </button>
                    ) : null}

                    <button
                        type="button"
                        className="audio-mini__skip"
                        onClick={() => player.skipBy(-15)}
                        title="۱۵ ثانیه به عقب"
                        aria-label="۱۵ ثانیه به عقب"
                    >
                        -۱۵
                    </button>

                    <button
                        type="button"
                        className={cn('audio-mini__play', buffering && 'is-buffering')}
                        onClick={player.togglePlay}
                        title={playing ? 'توقف موقت' : 'پخش'}
                        aria-label={playing ? 'توقف موقت' : 'پخش'}
                    >
                        <Icon name={playing ? 'pause' : 'play'} size={18} />
                    </button>

                    <button
                        type="button"
                        className="audio-mini__skip"
                        onClick={() => player.skipBy(30)}
                        title="۳۰ ثانیه به جلو"
                        aria-label="۳۰ ثانیه به جلو"
                    >
                        +۳۰
                    </button>

                    {activeBook.trackCount > 1 ? (
                        <button
                            type="button"
                            className="audio-mini__icon-btn"
                            onClick={player.nextTrack}
                            disabled={trackIndex + 1 >= activeBook.tracks.length}
                            title="فصل بعدی"
                            aria-label="فصل بعدی"
                        >
                            <Icon name="skipBack" size={16} />
                        </button>
                    ) : null}
                </div>

                <div className="audio-mini__meta">
                    <span className="audio-mini__time" dir="ltr">
                        {formatClockTime(currentTime)} / {formatClockTime(duration)}
                    </span>

                    <button
                        type="button"
                        className="audio-mini__pill"
                        onClick={cycleSpeed}
                        title="تغییر سرعت پخش"
                        dir="ltr"
                    >
                        {playbackRate}×
                    </button>

                    <button
                        type="button"
                        className={cn('audio-mini__icon-btn', player.sleepMode !== 'off' && 'is-on')}
                        onClick={cycleSleep}
                        title={
                            player.sleepMode === 'off'
                                ? 'تایمر خواب'
                                : player.sleepMode === 'chapter'
                                  ? 'توقف در پایان فصل'
                                  : `تایمر خواب: ${formatClockTime(player.sleepRemainingSeconds || 0)}`
                        }
                        aria-label="تایمر خواب"
                    >
                        <Icon name="moonTimer" size={16} />
                    </button>

                    <button
                        type="button"
                        className="audio-mini__icon-btn"
                        onClick={() => void player.addBookmark()}
                        title="افزودن نشانک صوتی در این لحظه"
                        aria-label="افزودن نشانک صوتی"
                    >
                        <Icon name="bookmark" size={15} />
                    </button>

                    {activeBook.linkedBook && onOpenLinkedBook ? (
                        <button
                            type="button"
                            className="audio-mini__icon-btn audio-mini__icon-btn--link"
                            onClick={() => onOpenLinkedBook(activeBook.linkedBook)}
                            title="باز کردن کتاب متنی همراه"
                            aria-label="باز کردن کتاب متنی همراه"
                        >
                            <Icon name="book" size={16} />
                        </button>
                    ) : null}

                    <div className="audio-mini__volume">
                        <button
                            type="button"
                            className="audio-mini__icon-btn"
                            onClick={player.toggleMute}
                            title={player.muted ? 'وصل صدا' : 'بی‌صدا'}
                            aria-label={player.muted ? 'وصل صدا' : 'بی‌صدا'}
                        >
                            <Icon name={player.muted || player.volume === 0 ? 'volumeMute' : 'volume'} size={16} />
                        </button>
                        <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={player.muted ? 0 : player.volume}
                            onChange={(e) => player.setVolume(Number(e.target.value))}
                            aria-label="بلندی صدا"
                            className="audio-mini__vol-range"
                        />
                    </div>

                    <button
                        type="button"
                        className="audio-mini__icon-btn"
                        onClick={() => player.setDrawerOpen(true)}
                        title="فصل‌ها و کنترل‌های کامل"
                        aria-label="فصل‌ها و کنترل‌های کامل"
                    >
                        <Icon name="expand" size={15} />
                    </button>

                    <button
                        type="button"
                        className="audio-mini__icon-btn"
                        onClick={player.closePlayer}
                        title="بستن پخش‌کننده"
                        aria-label="بستن پخش‌کننده"
                    >
                        <Icon name="close" size={15} />
                    </button>
                </div>
            </div>
        </aside>
    );
}
