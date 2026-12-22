import { useEffect, useRef, useState } from 'react';
import { formatClockTime, hashString } from '../../lib/format';
import type { AudioBookmark } from '../../types';

const BARS = 84;
const peakCache = new Map<string, number[]>();

function pseudoPeaks(seedKey: string): number[] {
    let seed = hashString(seedKey || 'audio-track') || 1337;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    const arr: number[] = [];
    let prev = 0.5;
    for (let i = 0; i < BARS; i += 1) {
        const env = Math.sin((i / (BARS - 1)) * Math.PI);
        const wave = 0.25 + rand() * 0.65;
        const smoothed = prev * 0.35 + wave * 0.65;
        prev = smoothed;
        arr.push(Math.max(0.14, Math.min(1, smoothed * (0.45 + env * 0.55))));
    }
    return arr;
}

async function decodePeaks(url: string, sizeBytes: number): Promise<number[] | null> {
    if (!url || sizeBytes > 18 * 1024 * 1024) return null;
    if (peakCache.has(url)) return peakCache.get(url) ?? null;
    try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        const ctx = new AudioCtx();
        const decoded = await ctx.decodeAudioData(buf);
        const channel = decoded.getChannelData(0);
        const blockSize = Math.max(1, Math.floor(channel.length / BARS));
        const peaks: number[] = [];
        let max = 0.001;
        for (let i = 0; i < BARS; i += 1) {
            const start = i * blockSize;
            let sum = 0;
            const stride = Math.max(1, Math.floor(blockSize / 64));
            let count = 0;
            for (let j = 0; j < blockSize && start + j < channel.length; j += stride) {
                sum += Math.abs(channel[start + j]);
                count += 1;
            }
            const avg = count ? sum / count : 0;
            if (avg > max) max = avg;
            peaks.push(avg);
        }
        const normalized = peaks.map((p) => Math.max(0.12, Math.min(1, p / max)));
        peakCache.set(url, normalized);
        void ctx.close().catch(() => {});
        return normalized;
    } catch {
        return null;
    }
}

interface AudioWaveformBarProps {
    trackKey: string;
    streamUrl: string;
    trackSizeBytes: number;
    currentTime: number;
    duration: number;
    bookmarks: AudioBookmark[];
    loopA: number | null;
    loopB: number | null;
    loopEnabled: boolean;
    onSeek: (time: number) => void;
}

export function AudioWaveformBar({
    trackKey,
    streamUrl,
    trackSizeBytes,
    currentTime,
    duration,
    bookmarks,
    loopA,
    loopB,
    loopEnabled,
    onSeek
}: AudioWaveformBarProps) {
    const [peaks, setPeaks] = useState<number[]>(() => peakCache.get(streamUrl) || pseudoPeaks(trackKey));
    const [hoverPct, setHoverPct] = useState<number | null>(null);
    const wrapRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const cached = peakCache.get(streamUrl);
        if (cached) {
            setPeaks(cached);
            return;
        }
        setPeaks(pseudoPeaks(trackKey));
        let cancelled = false;
        void decodePeaks(streamUrl, trackSizeBytes).then((decoded) => {
            if (!cancelled && decoded) setPeaks(decoded);
        });
        return () => {
            cancelled = true;
        };
    }, [streamUrl, trackKey, trackSizeBytes]);

    const safeDuration = duration > 0 ? duration : 1;
    const progressPct = Math.min(100, Math.max(0, (currentTime / safeDuration) * 100));

    const calcRatio = (clientX: number): number => {
        const rect = wrapRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return 0;
        // Audio timeline progresses left-to-right for natural time scrubbing
        return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    };

    const handleSeekClick = (clientX: number) => {
        const ratio = calcRatio(clientX);
        onSeek(ratio * safeDuration);
    };

    return (
        <div
            ref={wrapRef}
            className="audio-waveform"
            dir="ltr"
            role="slider"
            tabIndex={0}
            aria-label="نوار پیشرفت صوتی و موج صدا"
            aria-valuemin={0}
            aria-valuemax={Math.round(safeDuration)}
            aria-valuenow={Math.round(currentTime)}
            onClick={(e) => handleSeekClick(e.clientX)}
            onMouseMove={(e) => setHoverPct(calcRatio(e.clientX) * 100)}
            onMouseLeave={() => setHoverPct(null)}
            onKeyDown={(e) => {
                if (e.key === 'ArrowRight') onSeek(Math.min(safeDuration, currentTime + 5));
                if (e.key === 'ArrowLeft') onSeek(Math.max(0, currentTime - 5));
            }}
        >
            {loopA !== null && loopB !== null && duration > 0 ? (
                <span
                    className={`audio-waveform__loop${loopEnabled ? ' is-on' : ''}`}
                    style={{
                        left: `${(Math.min(loopA, loopB) / safeDuration) * 100}%`,
                        width: `${(Math.abs(loopB - loopA) / safeDuration) * 100}%`
                    }}
                />
            ) : null}

            <div className="audio-waveform__bars" aria-hidden="true">
                {peaks.map((amp, idx) => {
                    const barPct = ((idx + 0.5) / peaks.length) * 100;
                    const played = barPct <= progressPct;
                    const previewed = hoverPct !== null && barPct <= hoverPct && !played;
                    return (
                        <span
                            key={idx}
                            className={`audio-waveform__bar${played ? ' is-played' : ''}${previewed ? ' is-hover' : ''}`}
                            style={{ height: `${Math.round(amp * 100)}%` }}
                        />
                    );
                })}
            </div>

            {hoverPct !== null && duration > 0 ? (
                <span
                    className="audio-waveform__hover-tip"
                    style={{ left: `${hoverPct}%` }}
                >
                    {formatClockTime((hoverPct / 100) * safeDuration)}
                </span>
            ) : null}

            <span className="audio-waveform__head" style={{ left: `${progressPct}%` }} aria-hidden="true" />

            {duration > 0
                ? bookmarks.map((bm) => {
                      const pct = Math.max(0, Math.min(100, (bm.time / safeDuration) * 100));
                      return (
                          <button
                              key={bm.id}
                              type="button"
                              className="audio-waveform__pin"
                              style={{ left: `${pct}%` }}
                              title={`${bm.label} (${formatClockTime(bm.time)})`}
                              aria-label={`رفتن به نشانک ${bm.label}`}
                              onClick={(e) => {
                                  e.stopPropagation();
                                  onSeek(bm.time);
                              }}
                          />
                      );
                  })
                : null}
        </div>
    );
}
