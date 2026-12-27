import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import type { AddBookResult, BookContentPayload, BookMetadata, BookSummary } from '../types';

export interface LibraryState {
    books: BookSummary[];
    folders: string[];
    libraryDir: string;
    loading: boolean;
    error: string;
    refresh: () => Promise<void>;
    ensureContent: (book: BookSummary) => Promise<BookContentPayload>;
    saveMetadata: (book: BookSummary, frontmatter: BookMetadata) => Promise<BookMetadata>;
    createFolder: (parent: string, name: string) => Promise<string>;
    addBook: (folder: string, filename: string, content: string) => Promise<AddBookResult>;
    invalidateContent: (filename?: string) => void;
}

/**
 * A book can be over a megabyte, so only the most recently used ones stay in
 * memory. Opening a book still uses the same request and returns the same
 * payload; only the cache is bounded.
 */
const MAX_CACHED_BOOKS = 8;
const MAX_CACHED_TEXT_UNITS = 12 * 1024 * 1024;

export function useLibrary(): LibraryState {
    const [books, setBooks] = useState<BookSummary[]>([]);
    const [folders, setFolders] = useState<string[]>([]);
    const [libraryDir, setLibraryDir] = useState('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const contentCache = useRef(new Map<string, BookContentPayload>());
    const contentRequests = useRef(new Map<string, Promise<BookContentPayload>>());
    const contentGeneration = useRef(0);
    const libraryRequest = useRef<Promise<void> | null>(null);

    const load = useCallback(async (showSpinner = true, force = false) => {
        if (libraryRequest.current) {
            await libraryRequest.current;
            if (!force) return;
        }
        if (showSpinner) setLoading(true);
        const task = (async () => {
            try {
                const payload = await api.library(force);
                setBooks(payload.books);
                setFolders(payload.folders);
                setLibraryDir(payload.libraryDir);
                setError('');
                const filenames = new Set(payload.books.map((book) => book.filename));
                for (const key of contentCache.current.keys()) {
                    if (!filenames.has(key)) contentCache.current.delete(key);
                }
            } catch (loadError) {
                setError(loadError instanceof Error ? loadError.message : 'بارگذاری کتابخانه انجام نشد.');
            } finally {
                setLoading(false);
            }
        })();
        libraryRequest.current = task;
        try {
            await task;
        } finally {
            if (libraryRequest.current === task) libraryRequest.current = null;
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const ensureContent = useCallback(async (book: BookSummary) => {
        const cached = contentCache.current.get(book.filename);
        if (cached && cached.revision === `${book.size}-${Date.parse(book.modifiedAt)}`) {
            // Refresh its place in the LRU order.
            contentCache.current.delete(book.filename);
            contentCache.current.set(book.filename, cached);
            return cached;
        }
        if (cached) contentCache.current.delete(book.filename);
        const pending = contentRequests.current.get(book.filename);
        if (pending) return pending;
        const generation = contentGeneration.current;
        const task = (async () => {
            try {
                const payload = await api.content(book.filename);
                if (payload.movedFrom && payload.movedFrom !== payload.filename) {
                    contentCache.current.delete(payload.movedFrom);
                    void load(false);
                }
                if (generation === contentGeneration.current && payload.content.length <= MAX_CACHED_TEXT_UNITS) {
                    contentCache.current.set(payload.filename, payload);
                }
                const textUnits = () => Array.from(contentCache.current.values()).reduce((sum, item) => sum + item.content.length, 0);
                while (contentCache.current.size > MAX_CACHED_BOOKS || textUnits() > MAX_CACHED_TEXT_UNITS) {
                    const oldest = contentCache.current.keys().next().value;
                    if (!oldest) break;
                    contentCache.current.delete(oldest);
                }
                return payload;
            } catch (err) {
                contentCache.current.delete(book.filename);
                if (err instanceof ApiError && err.status === 404) {
                    void load(false);
                }
                throw err;
            }
        })();
        contentRequests.current.set(book.filename, task);
        try {
            return await task;
        } finally {
            if (contentRequests.current.get(book.filename) === task) contentRequests.current.delete(book.filename);
        }
    }, [load]);

    const invalidateContent = useCallback((filename?: string) => {
        contentGeneration.current += 1;
        if (filename) {
            contentCache.current.delete(filename);
            contentRequests.current.delete(filename);
        } else {
            contentCache.current.clear();
            contentRequests.current.clear();
        }
    }, []);

    const saveMetadata = useCallback(async (book: BookSummary, frontmatter: BookMetadata) => {
        const result = await api.saveBook(book.filename, frontmatter);
        setBooks((current) =>
            current.map((item) =>
                item.filename === book.filename ? { ...item, frontmatter: result.frontmatter } : item
            )
        );
        invalidateContent(book.filename);
        return result.frontmatter;
    }, [invalidateContent]);

    const createFolder = useCallback(async (parent: string, name: string) => {
        const result = await api.createFolder(parent, name);
        const payload = await api.library(true);
        setFolders(payload.folders);
        return result.path;
    }, []);

    const addBook = useCallback(async (folder: string, filename: string, content: string) => {
        const result = await api.addBook(folder, filename, content);
        await load(false);
        return result;
    }, [load]);

    const refresh = useCallback(async () => {
        invalidateContent();
        await load(true, true);
    }, [load, invalidateContent]);

    return {
        books,
        folders,
        libraryDir,
        loading,
        error,
        refresh,
        ensureContent,
        saveMetadata,
        createFolder,
        addBook,
        invalidateContent
    };
}
