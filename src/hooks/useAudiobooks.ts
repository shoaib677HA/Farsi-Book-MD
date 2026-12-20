import { useCallback, useEffect, useState } from 'react';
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

    const load = useCallback(async (rescan = false) => {
        setLoading(true);
        try {
            const payload = rescan ? await api.audiobooksRescan() : await api.audiobooks();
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
    }, []);

    useEffect(() => {
        void load(false);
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
