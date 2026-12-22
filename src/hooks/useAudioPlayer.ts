import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type { AudiobookSummary, AudioBookmark } from '../types';

export type SleepTimerMode = 'off' | 'chapter' | 10 | 15 | 30 | 45 | 60;

export interface AudioPlayerControls {
    activeBook: AudiobookSummary | null;
    trackIndex: number;
    playing: boolean;
    buffering: boolean;
    currentTime: number;
    duration: number;
    playbackRate: number;
    volume: number;
    muted: boolean;
    sleepMode: SleepTimerMode;
    sleepRemainingSeconds: number | null;
    voiceBoost: boolean;
    skipSilence: boolean;
    silenceBoosting: boolean;
    loopA: number | null;
    loopB: number | null;
    loopEnabled: boolean;
    drawerOpen: boolean;
    setDrawerOpen: (open: boolean) => void;
    playBook: (book: AudiobookSummary, trackIndex?: number, startTime?: number) => void;
    togglePlay: () => void;
    pause: () => void;
    seekTo: (seconds: number) => void;
    skipBy: (deltaSeconds: number) => void;
    selectTrack: (index: number, startTime?: number) => void;
    nextTrack: () => void;
    prevTrack: () => void;
    setPlaybackRate: (rate: number) => void;
    setVolume: (vol: number) => void;
    toggleMute: () => void;
    setSleepTimer: (mode: SleepTimerMode) => void;
    setVoiceBoost: (enabled: boolean) => void;
    setSkipSilence: (enabled: boolean) => void;
    setLoopA: (time?: number) => void;
    setLoopB: (time?: number) => void;
    toggleLoop: () => void;
    clearLoop: () => void;
    addBookmark: (label?: string) => Promise<void>;
    deleteBookmark: (bookmarkId: string) => Promise<void>;
    queue: string[];
    addToQueue: (id: string) => void;
    removeFromQueue: (id: string) => void;
    moveQueueItem: (fromIndex: number, toIndex: number) => void;
    clearQueue: () => void;
    closePlayer: () => void;
}

const VOLUME_KEY = 'md-library:audio-volume';
const RATE_KEY = 'md-library:audio-rate';
const VOICE_BOOST_KEY = 'md-library:audio-voice-boost';
const SKIP_SILENCE_KEY = 'md-library:audio-skip-silence';
const QUEUE_KEY = 'md-library:audio-queue';

export function useAudioPlayer(
    audiobooks: AudiobookSummary[],
    updateBookLocal: (id: string, updater: (book: AudiobookSummary) => AudiobookSummary) => void,
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void
): AudioPlayerControls {
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const pendingSeekRef = useRef<number | null>(null);
    const lastSavedRef = useRef<{ bookId: string; trackIndex: number; time: number; at: number }>({
        bookId: '',
        trackIndex: 0,
        time: 0,
        at: 0
    });

    const [activeBookId, setActiveBookId] = useState<string | null>(null);
    const [trackIndex, setTrackIndex] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [buffering, setBuffering] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [drawerOpen, setDrawerOpen] = useState(false);

    const [playbackRate, setPlaybackRateState] = useState<number>(() => {
        const saved = Number(localStorage.getItem(RATE_KEY));
        return Number.isFinite(saved) && saved >= 0.5 && saved <= 3 ? saved : 1;
    });
    const [volume, setVolumeState] = useState<number>(() => {
        const saved = Number(localStorage.getItem(VOLUME_KEY));
        return Number.isFinite(saved) && saved >= 0 && saved <= 1 ? saved : 0.9;
    });
    const [muted, setMuted] = useState(false);
    const [sleepMode, setSleepMode] = useState<SleepTimerMode>('off');
    const [sleepRemainingSeconds, setSleepRemainingSeconds] = useState<number | null>(null);
    const [voiceBoost, setVoiceBoostState] = useState<boolean>(() => localStorage.getItem(VOICE_BOOST_KEY) === '1');
    const [skipSilence, setSkipSilenceState] = useState<boolean>(() => localStorage.getItem(SKIP_SILENCE_KEY) === '1');
    const [silenceBoosting, setSilenceBoosting] = useState(false);
    const [loopA, setLoopAState] = useState<number | null>(null);
    const [loopB, setLoopBState] = useState<number | null>(null);
    const [loopEnabled, setLoopEnabled] = useState(false);
    const [queue, setQueue] = useState<string[]>(() => {
        try {
            const raw = localStorage.getItem(QUEUE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw) as unknown;
            return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
        } catch {
            return [];
        }
    });
    const queueRef = useRef(queue);
    queueRef.current = queue;
    const audiobooksRef = useRef(audiobooks);
    audiobooksRef.current = audiobooks;

    // Web Audio API DSP graph refs (lazily initialized on user gesture)
    const dspRef = useRef<{
        ctx: AudioContext;
        highpass: BiquadFilterNode;
        presence: BiquadFilterNode;
        compressor: DynamicsCompressorNode;
        fadeGain: GainNode;
        analyser: AnalyserNode;
    } | null>(null);
    const silenceStartRef = useRef<number | null>(null);
    const silenceBoostingRef = useRef(false);
    const rateRef = useRef(playbackRate);
    rateRef.current = playbackRate;
    const loopRef = useRef({ a: loopA, b: loopB, enabled: loopEnabled });
    loopRef.current = { a: loopA, b: loopB, enabled: loopEnabled };

    const activeBook = audiobooks.find((b) => b.id === activeBookId) ?? null;
    const activeTrack = activeBook?.tracks[trackIndex] ?? null;

    const ensureDsp = useCallback(() => {
        const el = audioRef.current;
        if (!el) return null;
        if (dspRef.current) {
            if (dspRef.current.ctx.state === 'suspended') {
                void dspRef.current.ctx.resume().catch(() => {});
            }
            return dspRef.current;
        }
        try {
            const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            if (!AudioCtx) return null;
            const ctx = new AudioCtx();
            const source = ctx.createMediaElementSource(el);
            const highpass = ctx.createBiquadFilter();
            highpass.type = 'highpass';
            highpass.frequency.value = voiceBoost ? 95 : 20;

            const presence = ctx.createBiquadFilter();
            presence.type = 'peaking';
            presence.frequency.value = 2800;
            presence.Q.value = 1.2;
            presence.gain.value = voiceBoost ? 5.5 : 0;

            const compressor = ctx.createDynamicsCompressor();
            compressor.threshold.value = voiceBoost ? -24 : 0;
            compressor.knee.value = 18;
            compressor.ratio.value = voiceBoost ? 4 : 1;
            compressor.attack.value = 0.005;
            compressor.release.value = 0.16;

            const fadeGain = ctx.createGain();
            fadeGain.gain.value = 1;

            const analyser = ctx.createAnalyser();
            analyser.fftSize = 512;

            source.connect(highpass);
            highpass.connect(presence);
            presence.connect(compressor);
            compressor.connect(fadeGain);
            fadeGain.connect(analyser);
            analyser.connect(ctx.destination);

            dspRef.current = { ctx, highpass, presence, compressor, fadeGain, analyser };
            return dspRef.current;
        } catch {
            return null;
        }
    }, [voiceBoost]);

    const persistProgress = useCallback(
        (bookId: string, tIdx: number, time: number, rate: number, finished?: boolean, force = false) => {
            if (!bookId) return;
            const now = Date.now();
            const last = lastSavedRef.current;
            if (
                !force &&
                last.bookId === bookId &&
                last.trackIndex === tIdx &&
                Math.abs(last.time - time) < 4 &&
                now - last.at < 7000
            ) {
                return;
            }
            lastSavedRef.current = { bookId, trackIndex: tIdx, time, at: now };
            updateBookLocal(bookId, (book) => ({
                ...book,
                ...(typeof finished === 'boolean' ? { finished } : {}),
                progress: {
                    trackIndex: tIdx,
                    currentTime: time,
                    playbackRate: rate,
                    updatedAt: new Date().toISOString()
                }
            }));
            void api
                .audiobookSaveProgress(bookId, {
                    trackIndex: tIdx,
                    currentTime: time,
                    playbackRate: rate,
                    ...(typeof finished === 'boolean' ? { finished } : {})
                })
                .catch(() => {});
        },
        [updateBookLocal]
    );

    // Ensure singleton HTMLAudioElement
    useEffect(() => {
        if (!audioRef.current) {
            const el = new Audio();
            el.preload = 'metadata';
            el.crossOrigin = 'anonymous';
            audioRef.current = el;
        }
        const el = audioRef.current;
        return () => {
            el.pause();
            el.src = '';
            if (dspRef.current) {
                void dspRef.current.ctx.close().catch(() => {});
                dspRef.current = null;
            }
        };
    }, []);

    // Sync volume & rate
    useEffect(() => {
        const el = audioRef.current;
        if (!el) return;
        el.volume = muted ? 0 : volume;
        el.muted = muted;
        if (!silenceBoostingRef.current) {
            el.playbackRate = playbackRate;
        }
    }, [volume, muted, playbackRate]);

    // Update Voice Boost DSP params
    useEffect(() => {
        if (voiceBoost && playing) ensureDsp();
        const dsp = dspRef.current;
        if (!dsp) return;
        const now = dsp.ctx.currentTime;
        dsp.highpass.frequency.setTargetAtTime(voiceBoost ? 95 : 20, now, 0.05);
        dsp.presence.gain.setTargetAtTime(voiceBoost ? 5.5 : 0, now, 0.05);
        dsp.compressor.threshold.setTargetAtTime(voiceBoost ? -24 : 0, now, 0.05);
        dsp.compressor.ratio.setTargetAtTime(voiceBoost ? 4 : 1, now, 0.05);
    }, [voiceBoost, playing, ensureDsp]);

    // Skip Silence analyser loop
    useEffect(() => {
        if (!skipSilence || !playing) {
            silenceStartRef.current = null;
            if (silenceBoostingRef.current) {
                silenceBoostingRef.current = false;
                setSilenceBoosting(false);
                if (audioRef.current) audioRef.current.playbackRate = rateRef.current;
            }
            return;
        }
        const dsp = ensureDsp();
        if (!dsp) return;
        const data = new Uint8Array(dsp.analyser.fftSize);
        const timer = window.setInterval(() => {
            const el = audioRef.current;
            if (!el || el.paused) return;
            dsp.analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i += 1) {
                const centered = (data[i] - 128) / 128;
                sum += centered * centered;
            }
            const rms = Math.sqrt(sum / data.length);
            const now = performance.now();
            if (rms < 0.015) {
                if (silenceStartRef.current === null) silenceStartRef.current = now;
                else if (now - silenceStartRef.current > 450 && !silenceBoostingRef.current) {
                    silenceBoostingRef.current = true;
                    setSilenceBoosting(true);
                    el.playbackRate = Math.min(3.2, Math.max(2.2, rateRef.current * 1.9));
                }
            } else {
                silenceStartRef.current = null;
                if (silenceBoostingRef.current) {
                    silenceBoostingRef.current = false;
                    setSilenceBoosting(false);
                    el.playbackRate = rateRef.current;
                }
            }
        }, 120);
        return () => window.clearInterval(timer);
    }, [skipSilence, playing, ensureDsp]);

    // Sleep timer countdown with smart 30-second fade-out
    useEffect(() => {
        if (sleepMode === 'off' || sleepMode === 'chapter') {
            setSleepRemainingSeconds(null);
            if (dspRef.current) {
                dspRef.current.fadeGain.gain.setTargetAtTime(1, dspRef.current.ctx.currentTime, 0.2);
            } else if (audioRef.current) {
                audioRef.current.volume = muted ? 0 : volume;
            }
            return;
        }
        const timer = window.setInterval(() => {
            setSleepRemainingSeconds((prev) => {
                if (prev === null) return null;
                const next = prev - 1;
                if (next <= 30 && next > 0) {
                    const factor = Math.max(0.05, next / 30);
                    if (dspRef.current) {
                        dspRef.current.fadeGain.gain.setTargetAtTime(factor, dspRef.current.ctx.currentTime, 0.3);
                    } else if (audioRef.current && !muted) {
                        audioRef.current.volume = volume * factor;
                    }
                }
                if (next <= 0) {
                    audioRef.current?.pause();
                    setPlaying(false);
                    setSleepMode('off');
                    if (dspRef.current) {
                        dspRef.current.fadeGain.gain.setTargetAtTime(1, dspRef.current.ctx.currentTime, 0.1);
                    } else if (audioRef.current) {
                        audioRef.current.volume = muted ? 0 : volume;
                    }
                    notify('تایمر خواب هوشمند به پایان رسید و پخش با کاهش تدریجی متوقف شد.', 'info');
                    return null;
                }
                return next;
            });
        }, 1000);
        return () => window.clearInterval(timer);
    }, [sleepMode, notify, muted, volume]);

    const loadTrackSource = useCallback(
        (book: AudiobookSummary, idx: number, startTime: number, autoplay: boolean) => {
            const el = audioRef.current;
            const track = book.tracks[idx];
            if (!el || !track) return;

            pendingSeekRef.current = Math.max(0, startTime);
            setBuffering(true);
            setCurrentTime(Math.max(0, startTime));
            setDuration(track.duration || 0);

            if (el.src !== new URL(track.streamUrl, window.location.origin).href) {
                el.src = track.streamUrl;
                el.load();
            } else if (el.readyState >= 1) {
                el.currentTime = Math.max(0, startTime);
                pendingSeekRef.current = null;
                setBuffering(false);
            }

            const rate = book.progress?.playbackRate || playbackRate;
            el.playbackRate = rate;
            setPlaybackRateState(rate);

            if (autoplay) {
                void el.play().then(
                    () => setPlaying(true),
                    () => setPlaying(false)
                );
            }
        },
        [playbackRate]
    );

    // Attach audio element listeners
    useEffect(() => {
        const el = audioRef.current;
        if (!el) return;

        const onLoadedMetadata = () => {
            if (Number.isFinite(el.duration) && el.duration > 0) {
                setDuration(el.duration);
            }
            if (pendingSeekRef.current !== null) {
                const target = Math.min(pendingSeekRef.current, Number.isFinite(el.duration) ? el.duration : pendingSeekRef.current);
                el.currentTime = Math.max(0, target);
                pendingSeekRef.current = null;
            }
            setBuffering(false);
        };

        const onCanPlay = () => setBuffering(false);
        const onWaiting = () => setBuffering(true);
        const onPlay = () => setPlaying(true);
        const onPause = () => {
            setPlaying(false);
            if (activeBookId) {
                persistProgress(activeBookId, trackIndex, el.currentTime || 0, el.playbackRate || 1, undefined, true);
            }
        };

        const onTimeUpdate = () => {
            const nowTime = el.currentTime || 0;
            const loop = loopRef.current;
            if (loop.enabled && loop.a !== null && loop.b !== null && loop.b > loop.a + 0.3) {
                if (nowTime >= loop.b) {
                    el.currentTime = loop.a;
                    setCurrentTime(loop.a);
                    return;
                }
            }
            setCurrentTime(nowTime);
            if (Number.isFinite(el.duration) && el.duration > 0) {
                setDuration(el.duration);
            }
            if (activeBookId && !el.paused) {
                persistProgress(activeBookId, trackIndex, nowTime, rateRef.current || 1);
            }
        };

        const onEnded = () => {
            if (!activeBook) {
                setPlaying(false);
                return;
            }
            if (sleepMode === 'chapter') {
                setPlaying(false);
                setSleepMode('off');
                notify('فصل فعلی به پایان رسید و تایمر خواب پخش را متوقف کرد.', 'info');
                persistProgress(activeBook.id, trackIndex, el.duration || currentTime, el.playbackRate || 1, undefined, true);
                return;
            }
            if (trackIndex + 1 < activeBook.tracks.length) {
                const nextIdx = trackIndex + 1;
                setTrackIndex(nextIdx);
                persistProgress(activeBook.id, nextIdx, 0, el.playbackRate || 1, undefined, true);
                loadTrackSource(activeBook, nextIdx, 0, true);
            } else {
                persistProgress(activeBook.id, trackIndex, el.duration || 0, el.playbackRate || 1, true, true);
                const nextQueuedId = queueRef.current.find((id) => id !== activeBook.id);
                const nextQueued = nextQueuedId
                    ? audiobooksRef.current.find((b) => b.id === nextQueuedId)
                    : null;
                if (nextQueued) {
                    setQueue((prev) => {
                        const next = prev.filter((id) => id !== nextQueued.id);
                        localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
                        return next;
                    });
                    setActiveBookId(nextQueued.id);
                    const startTrack = Math.max(0, Math.min(nextQueued.tracks.length - 1, nextQueued.progress?.trackIndex ?? 0));
                    const startPos = Math.max(0, nextQueued.progress?.currentTime ?? 0);
                    setTrackIndex(startTrack);
                    loadTrackSource(nextQueued, startTrack, startPos, true);
                    notify(`پخش خودکار بعدی از صف: «${nextQueued.title}»`, 'info');
                } else {
                    setPlaying(false);
                    notify(`کتاب صوتی «${activeBook.title}» به پایان رسید.`, 'success');
                }
            }
        };

        const onError = () => {
            setBuffering(false);
            setPlaying(false);
            notify('پخش این فایل صوتی با خطا روبه‌رو شد.', 'error');
        };

        el.addEventListener('loadedmetadata', onLoadedMetadata);
        el.addEventListener('canplay', onCanPlay);
        el.addEventListener('waiting', onWaiting);
        el.addEventListener('play', onPlay);
        el.addEventListener('pause', onPause);
        el.addEventListener('timeupdate', onTimeUpdate);
        el.addEventListener('ended', onEnded);
        el.addEventListener('error', onError);

        return () => {
            el.removeEventListener('loadedmetadata', onLoadedMetadata);
            el.removeEventListener('canplay', onCanPlay);
            el.removeEventListener('waiting', onWaiting);
            el.removeEventListener('play', onPlay);
            el.removeEventListener('pause', onPause);
            el.removeEventListener('timeupdate', onTimeUpdate);
            el.removeEventListener('ended', onEnded);
            el.removeEventListener('error', onError);
        };
    }, [activeBook, activeBookId, currentTime, loadTrackSource, notify, persistProgress, sleepMode, trackIndex]);

    const playBook = useCallback(
        (book: AudiobookSummary, requestedTrackIndex?: number, requestedTime?: number) => {
            const idx =
                typeof requestedTrackIndex === 'number'
                    ? Math.max(0, Math.min(book.tracks.length - 1, requestedTrackIndex))
                    : Math.max(0, Math.min(book.tracks.length - 1, book.progress?.trackIndex ?? 0));
            const start =
                typeof requestedTime === 'number'
                    ? Math.max(0, requestedTime)
                    : requestedTrackIndex !== undefined && requestedTrackIndex !== book.progress?.trackIndex
                      ? 0
                      : Math.max(0, book.progress?.currentTime ?? 0);

            if (activeBookId && activeBookId !== book.id && audioRef.current) {
                persistProgress(
                    activeBookId,
                    trackIndex,
                    audioRef.current.currentTime || 0,
                    audioRef.current.playbackRate || 1,
                    undefined,
                    true
                );
            }

            setActiveBookId(book.id);
            setTrackIndex(idx);
            loadTrackSource(book, idx, start, true);
        },
        [activeBookId, loadTrackSource, persistProgress, trackIndex]
    );

    const togglePlay = useCallback(() => {
        const el = audioRef.current;
        if (!el || !activeBook) return;
        if (el.paused) {
            void el.play().catch(() => notify('امکان شروع پخش وجود ندارد.', 'error'));
        } else {
            el.pause();
        }
    }, [activeBook, notify]);

    const pause = useCallback(() => {
        audioRef.current?.pause();
    }, []);

    const seekTo = useCallback(
        (seconds: number) => {
            const el = audioRef.current;
            if (!el || !activeBook) return;
            const max = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
            const next = Math.max(0, Math.min(max || seconds, seconds));
            if (el.readyState >= 1) {
                el.currentTime = next;
            } else {
                pendingSeekRef.current = next;
            }
            setCurrentTime(next);
            persistProgress(activeBook.id, trackIndex, next, el.playbackRate || 1, undefined, true);
        },
        [activeBook, duration, persistProgress, trackIndex]
    );

    const skipBy = useCallback(
        (deltaSeconds: number) => {
            const el = audioRef.current;
            if (!el) return;
            seekTo((el.currentTime || 0) + deltaSeconds);
        },
        [seekTo]
    );

    const selectTrack = useCallback(
        (index: number, startTime = 0) => {
            if (!activeBook) return;
            const idx = Math.max(0, Math.min(activeBook.tracks.length - 1, index));
            setTrackIndex(idx);
            persistProgress(activeBook.id, idx, startTime, playbackRate, undefined, true);
            loadTrackSource(activeBook, idx, startTime, true);
        },
        [activeBook, loadTrackSource, persistProgress, playbackRate]
    );

    const nextTrack = useCallback(() => {
        if (!activeBook) return;
        if (trackIndex + 1 < activeBook.tracks.length) {
            selectTrack(trackIndex + 1, 0);
        }
    }, [activeBook, selectTrack, trackIndex]);

    const prevTrack = useCallback(() => {
        if (!activeBook) return;
        if (currentTime > 5) {
            seekTo(0);
            return;
        }
        if (trackIndex > 0) {
            selectTrack(trackIndex - 1, 0);
        } else {
            seekTo(0);
        }
    }, [activeBook, currentTime, seekTo, selectTrack, trackIndex]);

    const setPlaybackRate = useCallback(
        (rate: number) => {
            const clamped = Math.max(0.5, Math.min(3, rate));
            setPlaybackRateState(clamped);
            localStorage.setItem(RATE_KEY, String(clamped));
            if (audioRef.current) audioRef.current.playbackRate = clamped;
            if (activeBook) {
                persistProgress(activeBook.id, trackIndex, currentTime, clamped, undefined, true);
            }
        },
        [activeBook, currentTime, persistProgress, trackIndex]
    );

    const setVolume = useCallback((vol: number) => {
        const clamped = Math.max(0, Math.min(1, vol));
        setVolumeState(clamped);
        setMuted(clamped === 0);
        localStorage.setItem(VOLUME_KEY, String(clamped));
    }, []);

    const toggleMute = useCallback(() => {
        setMuted((prev) => !prev);
    }, []);

    const setSleepTimer = useCallback((mode: SleepTimerMode) => {
        setSleepMode(mode);
        if (typeof mode === 'number') {
            setSleepRemainingSeconds(mode * 60);
        } else {
            setSleepRemainingSeconds(null);
        }
    }, []);

    const setVoiceBoost = useCallback((enabled: boolean) => {
        setVoiceBoostState(enabled);
        localStorage.setItem(VOICE_BOOST_KEY, enabled ? '1' : '0');
        if (enabled) ensureDsp();
    }, [ensureDsp]);

    const setSkipSilence = useCallback((enabled: boolean) => {
        setSkipSilenceState(enabled);
        localStorage.setItem(SKIP_SILENCE_KEY, enabled ? '1' : '0');
        if (enabled) ensureDsp();
    }, [ensureDsp]);

    const setLoopA = useCallback((time?: number) => {
        const val = typeof time === 'number' ? Math.max(0, time) : (audioRef.current?.currentTime ?? currentTime);
        setLoopAState(val);
        if (loopB !== null && loopB <= val + 0.5) setLoopBState(null);
    }, [currentTime, loopB]);

    const setLoopB = useCallback((time?: number) => {
        const val = typeof time === 'number' ? Math.max(0, time) : (audioRef.current?.currentTime ?? currentTime);
        if (loopA === null) {
            setLoopAState(Math.max(0, val - 10));
        }
        if (loopA === null || val > loopA + 0.5) {
            setLoopBState(val);
            setLoopEnabled(true);
            notify('تکرار بازهٔ A–B فعال شد.', 'info');
        }
    }, [currentTime, loopA, notify]);

    const toggleLoop = useCallback(() => {
        if (loopA !== null && loopB !== null && loopB > loopA) {
            setLoopEnabled((prev) => !prev);
        }
    }, [loopA, loopB]);

    const clearLoop = useCallback(() => {
        setLoopEnabled(false);
        setLoopAState(null);
        setLoopBState(null);
    }, []);

    const addBookmark = useCallback(
        async (label?: string) => {
            if (!activeBook) return;
            const time = audioRef.current?.currentTime ?? currentTime;
            try {
                const res = await api.audiobookAddBookmark(
                    activeBook.id,
                    trackIndex,
                    time,
                    label?.trim() || `فصل ${trackIndex + 1}`
                );
                updateBookLocal(activeBook.id, (book) => ({
                    ...book,
                    bookmarks: res.bookmarks as AudioBookmark[]
                }));
                notify('نشانک صوتی ذخیره شد.', 'success');
            } catch (err) {
                notify(err instanceof Error ? err.message : 'ذخیرهٔ نشانک انجام نشد.', 'error');
            }
        },
        [activeBook, currentTime, notify, trackIndex, updateBookLocal]
    );

    const deleteBookmark = useCallback(
        async (bookmarkId: string) => {
            if (!activeBook) return;
            try {
                const res = await api.audiobookDeleteBookmark(activeBook.id, bookmarkId);
                updateBookLocal(activeBook.id, (book) => ({
                    ...book,
                    bookmarks: res.bookmarks
                }));
            } catch (err) {
                notify(err instanceof Error ? err.message : 'حذف نشانک انجام نشد.', 'error');
            }
        },
        [activeBook, notify, updateBookLocal]
    );

    const addToQueue = useCallback(
        (id: string) => {
            if (!id) return;
            setQueue((prev) => {
                if (prev.includes(id)) return prev;
                const next = [...prev, id];
                localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
                return next;
            });
            const found = audiobooksRef.current.find((b) => b.id === id);
            notify(found ? `«${found.title}» به صف پخش افزوده شد.` : 'به صف پخش افزوده شد.', 'info');
        },
        [notify]
    );

    const removeFromQueue = useCallback((id: string) => {
        setQueue((prev) => {
            const next = prev.filter((item) => item !== id);
            localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
            return next;
        });
    }, []);

    const moveQueueItem = useCallback((fromIndex: number, toIndex: number) => {
        setQueue((prev) => {
            if (fromIndex < 0 || toIndex < 0 || fromIndex >= prev.length || toIndex >= prev.length) return prev;
            const next = [...prev];
            const [moved] = next.splice(fromIndex, 1);
            next.splice(toIndex, 0, moved);
            localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
            return next;
        });
    }, []);

    const clearQueue = useCallback(() => {
        setQueue([]);
        localStorage.setItem(QUEUE_KEY, JSON.stringify([]));
    }, []);

    const closePlayer = useCallback(() => {
        const el = audioRef.current;
        if (el) {
            if (activeBookId) {
                persistProgress(activeBookId, trackIndex, el.currentTime || 0, el.playbackRate || 1, undefined, true);
            }
            el.pause();
            el.src = '';
        }
        setPlaying(false);
        setActiveBookId(null);
        setDrawerOpen(false);
        setSleepMode('off');
        setSleepRemainingSeconds(null);
    }, [activeBookId, persistProgress, trackIndex]);

    // OS MediaSession integration
    useEffect(() => {
        if (!('mediaSession' in navigator) || !activeBook || !activeTrack) return;
        try {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: activeTrack.title || activeBook.title,
                artist: activeBook.narrator || activeBook.author || 'کتابخانه صوتی',
                album: activeBook.title,
                ...(activeBook.coverUrl
                    ? { artwork: [{ src: activeBook.coverUrl }] }
                    : {})
            });
            navigator.mediaSession.setActionHandler('play', () => togglePlay());
            navigator.mediaSession.setActionHandler('pause', () => pause());
            navigator.mediaSession.setActionHandler('seekbackward', () => skipBy(-15));
            navigator.mediaSession.setActionHandler('seekforward', () => skipBy(30));
            navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
            navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack());
        } catch {
            // ignore unsupported mediaSession actions
        }
    }, [activeBook, activeTrack, nextTrack, pause, prevTrack, skipBy, togglePlay]);

    return {
        activeBook,
        trackIndex,
        playing,
        buffering,
        currentTime,
        duration,
        playbackRate,
        volume,
        muted,
        sleepMode,
        sleepRemainingSeconds,
        voiceBoost,
        skipSilence,
        silenceBoosting,
        loopA,
        loopB,
        loopEnabled,
        drawerOpen,
        setDrawerOpen,
        playBook,
        togglePlay,
        pause,
        seekTo,
        skipBy,
        selectTrack,
        nextTrack,
        prevTrack,
        setPlaybackRate,
        setVolume,
        toggleMute,
        setSleepTimer,
        setVoiceBoost,
        setSkipSilence,
        setLoopA,
        setLoopB,
        toggleLoop,
        clearLoop,
        addBookmark,
        deleteBookmark,
        queue,
        addToQueue,
        removeFromQueue,
        moveQueueItem,
        clearQueue,
        closePlayer
    };
}
