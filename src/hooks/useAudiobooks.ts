import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type { AudiobookSummary, AudiobooksPayload } from '../types';

export interface AudiobooksState {
    audiobooks: AudiobookSummary[];
    folders: string[];
    audioDir: string;
    stats: AudiobooksPayload['stats'];
    loading: boolean;
    error: string;
    refresh: (rescan?: boolean) => Promise<void>;
    saveMeta: (
        id: string,
        patch: {
            title?: string;
            author?: string;
            narrator?: string;
            section?: string;
            tags?: string[];
            rating?: number;
            finished?: boolean;
            notes?: string;
            linkedBook?: string;
        }
    ) => Promise<AudiobookSummary>;
    removeBook: (id: string) => Promise<void>;
    updateBookLocal: (id: string, updater: (book: AudiobookSummary) => AudiobookSummary) => void;
}

const EMPTY_STATS: AudiobooksPayload['stats'] = {
    totalBooks: 0,
    totalTracks: 0,
    totalDuration: 0,
    totalSize: 0,
    finishedCount: 0
};

export function useAudiobooks(): AudiobooksState {
    const [audiobooks, setAudiobooks] = useState<AudiobookSummary[]>([]);
    const [folders, setFolders] = useState<string[]>([]);
    const [audioDir, setAudioDir] = useState('');
    const [stats, setStats] = useState<AudiobooksPayload['stats']>(EMPTY_STATS);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const pending = useRef<Promise<void> | null>(null);
    const loaded = useRef(false);

    const load = useCallback(async (rescan = false) => {
        if (pending.current) {
            await pending.current;
            if (!rescan) return;
        }
        setLoading(true);
        const task = (async () => {
            try {
                const payload = rescan ? await api.audiobooksRescan() : await api.audiobooks();
                loaded.current = true;
                setAudiobooks(payload.audiobooks);
                setFolders(payload.folders);
                setAudioDir(payload.audioDir);
                setStats(payload.stats);
                setError('');
            } catch (err) {
                setError(err instanceof Error ? err.message : 'بارگذاری کتابخانهٔ صوتی انجام نشد.');
            } finally {
                setLoading(false);
            }
        })();
        pending.current = task;
        try {
            await task;
        } finally {
            if (pending.current === task) pending.current = null;
        }
    }, []);

    useEffect(() => {
        // Audio discovery walks the library too. Let the text library paint first.
        const timer = window.setTimeout(() => {
            if (!loaded.current) void load(false);
        }, 1200);
        return () => window.clearTimeout(timer);
    }, [load]);

    const saveMeta = useCallback(
        async (
            id: string,
            patch: {
                title?: string;
                author?: string;
                narrator?: string;
                section?: string;
                tags?: string[];
                rating?: number;
                finished?: boolean;
                notes?: string;
                linkedBook?: string;
            }
        ) => {
            const res = await api.audiobookSaveMeta(id, patch);
            setAudiobooks((current) =>
                current.map((item) => (item.id === id ? res.audiobook : item))
            );
            return res.audiobook;
        },
        []
    );

    const removeBook = useCallback(async (id: string) => {
        await api.audiobookDelete(id);
        await load(false);
    }, [load]);

    const updateBookLocal = useCallback(
        (id: string, updater: (book: AudiobookSummary) => AudiobookSummary) => {
            setAudiobooks((current) => current.map((item) => (item.id === id ? updater(item) : item)));
        },
        []
    );

    return {
        audiobooks,
        folders,
        audioDir,
        stats,
        loading,
        error,
        refresh: load,
        saveMeta,
        removeBook,
        updateBookLocal
    };
}
