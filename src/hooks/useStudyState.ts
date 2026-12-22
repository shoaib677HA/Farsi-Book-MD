import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import type {
    BookBookmark,
    BookHighlight,
    BookPosition,
    BookStudyRecord,
    CustomShelf,
    HighlightColor
} from '../types';

const CACHE_KEY = 'md-library:study-state-cache';
const SHELVES_CACHE_KEY = 'md-library:shelves-cache';

function emptyRecord(filename: string): BookStudyRecord {
    return {
        filename,
        position: null,
        bookmarks: [],
        highlights: [],
        updatedAt: ''
    };
}

function readCache(): Record<string, BookStudyRecord> {
    try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object') {
            return parsed as Record<string, BookStudyRecord>;
        }
    } catch {
        // ignore invalid cache
    }
    return {};
}

function writeCache(records: Record<string, BookStudyRecord>): void {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(records));
    } catch {
        // ignore storage quota errors
    }
}

export interface StudyTotals {
    highlights: number;
    notes: number;
    bookmarks: number;
    booksWithNotes: number;
    totalItems: number;
}

function readShelvesCache(): CustomShelf[] {
    try {
        const raw = localStorage.getItem(SHELVES_CACHE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? (parsed as CustomShelf[]) : [];
    } catch {
        return [];
    }
}

function writeShelvesCache(shelves: CustomShelf[]): void {
    try {
        localStorage.setItem(SHELVES_CACHE_KEY, JSON.stringify(shelves));
    } catch {
        // ignore quota errors
    }
}

export function useStudyState() {
    const [records, setRecords] = useState<Record<string, BookStudyRecord>>(readCache);
    const [shelves, setShelves] = useState<CustomShelf[]>(readShelvesCache);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const posTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
    const pendingPos = useRef<Map<string, { scrollTop: number; pageIndex: number; progress: number }>>(new Map());
    const latestPosRef = useRef<Map<string, BookPosition>>(new Map());
    const localPosTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

    const refresh = useCallback(async () => {
        try {
            setError('');
            const payload = await api.studyStateAll();
            const books = payload.books && typeof payload.books === 'object' ? payload.books : {};
            const nextShelves = Array.isArray(payload.shelves) ? payload.shelves : [];
            setRecords(books);
            setShelves(nextShelves);
            writeCache(books);
            writeShelvesCache(nextShelves);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'دریافت یادداشت‌ها انجام نشد.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void refresh();
        const timers = posTimers.current;
        const localTimers = localPosTimers.current;
        const pending = pendingPos.current;
        return () => {
            for (const timer of timers.values()) clearTimeout(timer);
            timers.clear();
            for (const timer of localTimers.values()) clearTimeout(timer);
            localTimers.clear();
            for (const [filename, pos] of pending.entries()) {
                void api.studySavePosition(filename, pos).catch(() => {});
            }
            pending.clear();
        };
    }, [refresh]);

    const updateRecords = useCallback(
        (updater: (current: Record<string, BookStudyRecord>) => Record<string, BookStudyRecord>) => {
            setRecords((current) => {
                const next = updater(current);
                writeCache(next);
                return next;
            });
        },
        []
    );

    const getRecord = useCallback(
        (filename: string): BookStudyRecord => {
            const base = records[filename] ?? emptyRecord(filename);
            const latest = latestPosRef.current.get(filename);
            if (!latest) return base;
            if (
                base.position &&
                base.position.updatedAt &&
                base.position.updatedAt >= latest.updatedAt
            ) {
                return base;
            }
            return { ...base, position: latest };
        },
        [records]
    );

    const savePosition = useCallback(
        (
            filename: string,
            position: { scrollTop: number; pageIndex: number; progress: number },
            immediate = false
        ) => {
            if (!filename) return;
            const scrollTop = Math.max(0, Math.round(position.scrollTop));
            const pageIndex = Math.max(0, Math.floor(position.pageIndex));
            const progress = Math.min(100, Math.max(0, Math.round(position.progress)));

            const prev = latestPosRef.current.get(filename);
            if (
                !immediate &&
                prev &&
                Math.abs(prev.scrollTop - scrollTop) < 2 &&
                prev.pageIndex === pageIndex &&
                prev.progress === progress
            ) {
                return;
            }

            const now = new Date().toISOString();
            const normalized: BookPosition = {
                scrollTop,
                pageIndex,
                progress,
                updatedAt: now
            };

            // Track latest position immediately without re-rendering the app tree.
            latestPosRef.current.set(filename, normalized);
            pendingPos.current.set(filename, { scrollTop, pageIndex, progress });

            const writeLocalMirror = () => {
                try {
                    localStorage.setItem(
                        `md-library:position:${filename}`,
                        JSON.stringify({ scrollTop, pageIndex, progress })
                    );
                } catch {
                    // ignore
                }
            };

            const existingLocalTimer = localPosTimers.current.get(filename);
            if (existingLocalTimer) clearTimeout(existingLocalTimer);

            const existingTimer = posTimers.current.get(filename);
            if (existingTimer) clearTimeout(existingTimer);

            const flush = () => {
                const data = pendingPos.current.get(filename);
                pendingPos.current.delete(filename);
                posTimers.current.delete(filename);
                if (!data) return;

                const flushedAt = latestPosRef.current.get(filename)?.updatedAt ?? new Date().toISOString();
                const flushedPos: BookPosition = {
                    scrollTop: data.scrollTop,
                    pageIndex: data.pageIndex,
                    progress: data.progress,
                    updatedAt: flushedAt
                };

                writeLocalMirror();
                updateRecords((current) => {
                    const existing = current[filename] ?? emptyRecord(filename);
                    return {
                        ...current,
                        [filename]: { ...existing, position: flushedPos, updatedAt: flushedAt }
                    };
                });
                void api.studySavePosition(filename, data).catch(() => {});
            };

            if (immediate) {
                localPosTimers.current.delete(filename);
                flush();
            } else {
                const localTimer = setTimeout(() => {
                    localPosTimers.current.delete(filename);
                    writeLocalMirror();
                }, 250);
                localPosTimers.current.set(filename, localTimer);

                const timer = setTimeout(flush, 900);
                posTimers.current.set(filename, timer);
            }
        },
        [updateRecords]
    );

    const migrateLegacyIfNeeded = useCallback(
        (filename: string) => {
            if (!filename) return;
            const existing = records[filename];
            if (!existing?.position) {
                try {
                    const raw = localStorage.getItem(`md-library:position:${filename}`);
                    if (raw) {
                        const parsed = JSON.parse(raw) as { scrollTop?: number; pageIndex?: number; progress?: number };
                        if (Number.isFinite(parsed.scrollTop) && (parsed.scrollTop ?? 0) > 20) {
                            savePosition(
                                filename,
                                {
                                    scrollTop: Number(parsed.scrollTop) || 0,
                                    pageIndex: Number(parsed.pageIndex) || 0,
                                    progress: Number(parsed.progress) || 0
                                },
                                true
                            );
                        }
                    }
                } catch {
                    // ignore
                }
            }
        },
        [records, savePosition]
    );

    const addBookmark = useCallback(
        async (
            filename: string,
            payload: { label: string; pageIndex: number; pageLabel: string; scrollTop: number }
        ): Promise<BookBookmark[]> => {
            const res = await api.studyAddBookmark(filename, payload);
            updateRecords((current) => {
                const existing = current[filename] ?? emptyRecord(filename);
                return {
                    ...current,
                    [filename]: {
                        ...existing,
                        bookmarks: res.bookmarks,
                        updatedAt: new Date().toISOString()
                    }
                };
            });
            return res.bookmarks;
        },
        [updateRecords]
    );

    const deleteBookmark = useCallback(
        async (filename: string, id: string): Promise<BookBookmark[]> => {
            const res = await api.studyDeleteBookmark(filename, id);
            updateRecords((current) => {
                const existing = current[filename] ?? emptyRecord(filename);
                return {
                    ...current,
                    [filename]: {
                        ...existing,
                        bookmarks: res.bookmarks,
                        updatedAt: new Date().toISOString()
                    }
                };
            });
            return res.bookmarks;
        },
        [updateRecords]
    );

    const addHighlight = useCallback(
        async (
            filename: string,
            payload: { quote: string; note: string; color: HighlightColor; pageIndex: number; pageLabel: string }
        ): Promise<BookHighlight> => {
            const res = await api.studyAddHighlight(filename, payload);
            updateRecords((current) => {
                const existing = current[filename] ?? emptyRecord(filename);
                return {
                    ...current,
                    [filename]: {
                        ...existing,
                        highlights: [res.highlight, ...existing.highlights],
                        updatedAt: new Date().toISOString()
                    }
                };
            });
            return res.highlight;
        },
        [updateRecords]
    );

    const updateHighlight = useCallback(
        async (
            filename: string,
            id: string,
            patch: { note?: string; color?: HighlightColor }
        ): Promise<BookHighlight> => {
            const res = await api.studyUpdateHighlight(filename, id, patch);
            updateRecords((current) => {
                const existing = current[filename] ?? emptyRecord(filename);
                return {
                    ...current,
                    [filename]: {
                        ...existing,
                        highlights: existing.highlights.map((item) =>
                            item.id === id ? res.highlight : item
                        ),
                        updatedAt: new Date().toISOString()
                    }
                };
            });
            return res.highlight;
        },
        [updateRecords]
    );

    const deleteHighlight = useCallback(
        async (filename: string, id: string): Promise<BookHighlight[]> => {
            const res = await api.studyDeleteHighlight(filename, id);
            updateRecords((current) => {
                const existing = current[filename] ?? emptyRecord(filename);
                return {
                    ...current,
                    [filename]: {
                        ...existing,
                        highlights: res.highlights,
                        updatedAt: new Date().toISOString()
                    }
                };
            });
            return res.highlights;
        },
        [updateRecords]
    );

    const totals = useMemo<StudyTotals>(() => {
        let highlights = 0;
        let notes = 0;
        let bookmarks = 0;
        let booksWithNotes = 0;

        for (const rec of Object.values(records)) {
            const hCount = rec.highlights?.length || 0;
            const bCount = rec.bookmarks?.length || 0;
            if (hCount || bCount) booksWithNotes += 1;
            highlights += hCount;
            bookmarks += bCount;
            notes += (rec.highlights || []).filter((h) => h.note.trim().length > 0).length;
        }

        return {
            highlights,
            notes,
            bookmarks,
            booksWithNotes,
            totalItems: highlights + bookmarks
        };
    }, [records]);

    const createShelf = useCallback(async (name: string, color: HighlightColor = 'amber'): Promise<CustomShelf> => {
        const res = await api.studyCreateShelf(name, color);
        setShelves((current) => {
            const next = [...current, res.shelf];
            writeShelvesCache(next);
            return next;
        });
        return res.shelf;
    }, []);

    const updateShelf = useCallback(
        async (id: string, patch: { name?: string; color?: HighlightColor; books?: string[] }): Promise<CustomShelf> => {
            const res = await api.studyUpdateShelf(id, patch);
            setShelves((current) => {
                const next = current.map((item) => (item.id === id ? res.shelf : item));
                writeShelvesCache(next);
                return next;
            });
            return res.shelf;
        },
        []
    );

    const deleteShelf = useCallback(async (id: string): Promise<void> => {
        const res = await api.studyDeleteShelf(id);
        setShelves(res.shelves);
        writeShelvesCache(res.shelves);
    }, []);

    const toggleBookShelf = useCallback(async (shelfId: string, filename: string): Promise<CustomShelf> => {
        const res = await api.studyToggleBookShelf(shelfId, filename);
        setShelves((current) => {
            const next = current.map((item) => (item.id === shelfId ? res.shelf : item));
            writeShelvesCache(next);
            return next;
        });
        return res.shelf;
    }, []);

    return {
        records,
        shelves,
        loading,
        error,
        totals,
        refresh,
        getRecord,
        savePosition,
        migrateLegacyIfNeeded,
        addBookmark,
        deleteBookmark,
        addHighlight,
        updateHighlight,
        deleteHighlight,
        createShelf,
        updateShelf,
        deleteShelf,
        toggleBookShelf
    };
}
