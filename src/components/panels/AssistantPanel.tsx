import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { cn, faNumber } from '../../lib/format';
import { renderMarkdown } from '../../lib/markdown';
import type {
    BookSummary,
    ChatAnswerMode,
    ChatCitation,
    ChatModelId,
    ChatModelInfo,
    ChatProviderId,
    ChatRoleId,
    ChatRolePreset,
    ChatSessionPublic,
    ChatSessionSummary,
    LocalModelInfo,
    RagEmbedProvider,
    RagIndexStatus
} from '../../types';
import { Icon } from '../icons';
import { Button, IconButton } from '../ui/Controls';

interface AssistantPanelProps {
    books: BookSummary[];
    readerBook: BookSummary | null;
    onOpenBook: (book: BookSummary) => void;
    onOpenBookByFilename: (filename: string, pageNumber?: number, excerpt?: string) => void;
    onLibraryChanged: (savedFiles: string[]) => Promise<void> | void;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

const DEFAULT_ENDPOINTS: Record<ChatProviderId, string> = {
    gemini: '',
    ollama: 'http://127.0.0.1:11434',
    openai: 'http://127.0.0.1:1234/v1'
};

const EMBED_PROVIDER_LABELS: Record<RagEmbedProvider, string> = {
    'local-fast': 'امبدینگ آفلاین فوری (داخلی، بی‌نیاز از مدل)',
    ollama: 'مدل امبدینگ Ollama (مانند bge-m3)',
    openai: 'امبدینگ سرور محلی (LM Studio / OpenAI)',
    gemini: 'Gemini Embedding 2 (آنلاین)'
};

const CHAT_PROVIDER_LABELS: Record<ChatProviderId, string> = {
    gemini: 'Gemini (آنلاین)',
    ollama: 'مدل آفلاین Ollama',
    openai: 'سرور محلی (LM Studio / OpenAI)'
};

function defaultEmbedModelFor(provider: RagEmbedProvider): string {
    if (provider === 'ollama') return 'bge-m3';
    if (provider === 'openai') return 'text-embedding-nomic-embed-text-v1.5';
    if (provider === 'gemini') return 'gemini-embedding-2';
    return 'builtin-persian-vector-v1';
}

function defaultEmbedEndpointFor(provider: RagEmbedProvider): string {
    if (provider === 'ollama') return 'http://127.0.0.1:11434';
    if (provider === 'openai') return 'http://127.0.0.1:1234/v1';
    return '';
}

function parseBookCitationHref(href: string): { filename: string; pageNumber?: number } | null {
    if (!href || !href.startsWith('book://')) return null;
    const raw = href.slice('book://'.length);
    const hashIdx = raw.indexOf('#');
    const rawFile = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
    const rawHash = hashIdx >= 0 ? raw.slice(hashIdx + 1) : '';
    let filename = rawFile;
    try {
        filename = decodeURIComponent(rawFile);
    } catch {
        // Use rawFile if malformed percent-encoding
    }
    filename = filename.trim();
    if (!filename) return null;
    const pageMatch = rawHash.match(/page=(\d+)/i) || rawHash.match(/(\d+)/);
    const pageNumber = pageMatch ? Number(pageMatch[1]) : undefined;
    return {
        filename,
        pageNumber: pageNumber && Number.isFinite(pageNumber) && pageNumber > 0 ? pageNumber : undefined
    };
}

export function AssistantPanel({
    books,
    readerBook,
    onOpenBook,
    onOpenBookByFilename,
    onLibraryChanged,
    notify
}: AssistantPanelProps) {
    const [loading, setLoading] = useState(true);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState('');

    const [models, setModels] = useState<ChatModelInfo[]>([]);
    const [roles, setRoles] = useState<ChatRolePreset[]>([]);
    const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
    const [session, setSession] = useState<ChatSessionPublic | null>(null);

    const [provider, setProvider] = useState<ChatProviderId>('gemini');
    const [endpoint, setEndpoint] = useState('');
    const [model, setModel] = useState<ChatModelId>('gemini-4-hydrogen');
    const [role, setRole] = useState<ChatRoleId>('librarian');
    const [answerMode, setAnswerMode] = useState<ChatAnswerMode>('rag');
    const [systemInstruction, setSystemInstruction] = useState('');
    const [activeBook, setActiveBook] = useState<string>(readerBook?.filename || '');
    const [showSystemPrompt, setShowSystemPrompt] = useState(false);
    const [input, setInput] = useState('');

    // Local / Offline model discovery
    const [localModels, setLocalModels] = useState<LocalModelInfo[]>([]);
    const [discoveringModels, setDiscoveringModels] = useState(false);
    const [localDiscoveryNote, setLocalDiscoveryNote] = useState('');

    // Full-library RAG embedding status & controls
    const [ragStatus, setRagStatus] = useState<RagIndexStatus | null>(null);
    const [showRagSettings, setShowRagSettings] = useState(false);
    const [embedProvider, setEmbedProvider] = useState<RagEmbedProvider>('local-fast');
    const [embedEndpoint, setEmbedEndpoint] = useState('');
    const [embedModel, setEmbedModel] = useState('builtin-persian-vector-v1');
    const [startingRag, setStartingRag] = useState(false);
    const prevRagRunRef = useRef<string>('idle');

    const threadRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);

    const applySessionState = useCallback(
        (next: ChatSessionPublic, preferredBook?: string | null) => {
            setSession(next);
            setProvider(next.provider || 'gemini');
            setEndpoint(next.endpoint || DEFAULT_ENDPOINTS[next.provider || 'gemini']);
            setModel(next.model);
            setRole(next.role);
            setAnswerMode(next.answerMode || 'rag');
            setSystemInstruction(next.systemInstruction);
            if (preferredBook) {
                setActiveBook(preferredBook);
            } else {
                setActiveBook(next.activeBook || '');
            }
        },
        []
    );

    const refreshRagStatus = useCallback(async () => {
        try {
            const status = await api.ragStatus();
            setRagStatus(status);
            if (status.indexedBooks > 0 || status.status === 'running') {
                setEmbedProvider(status.embedProvider);
                setEmbedModel(status.embedModel);
                setEmbedEndpoint(status.embedEndpoint || defaultEmbedEndpointFor(status.embedProvider));
            }
            return status;
        } catch {
            return null;
        }
    }, []);

    const discoverLocalModels = useCallback(
        async (
            targetProvider: 'ollama' | 'openai',
            targetEndpoint: string,
            options: { silent?: boolean; autoPickIfMissing?: boolean } = {}
        ) => {
            setDiscoveringModels(true);
            setLocalDiscoveryNote('');
            try {
                const payload = await api.chatLocalModels(targetProvider, targetEndpoint);
                setLocalModels(payload.models);
                const chatCandidates = payload.models.filter((m) => !m.isEmbedding);
                const embedCandidates = payload.models.filter((m) => m.isEmbedding);
                if (payload.models.length === 0) {
                    setLocalDiscoveryNote('مدلی روی این سرور یافت نشد.');
                } else {
                    setLocalDiscoveryNote(
                        `${faNumber(chatCandidates.length)} مدل گفت‌وگو و ${faNumber(embedCandidates.length)} مدل امبدینگ شناسایی شد.`
                    );
                }
                if (options.autoPickIfMissing && chatCandidates.length > 0) {
                    const hasCurrent = chatCandidates.some((m) => m.id === model);
                    if (!hasCurrent) {
                        setModel(chatCandidates[0].id);
                    }
                }
                if (!options.silent) {
                    notify(
                        `${faNumber(payload.models.length)} مدل از سرور محلی شناسایی شد.`,
                        payload.models.length ? 'success' : 'info'
                    );
                }
                return payload;
            } catch (err) {
                const msg = err instanceof Error ? err.message : 'شناسایی مدل‌های محلی ناموفق بود.';
                setLocalDiscoveryNote(msg);
                if (!options.silent) notify(msg, 'error');
                return null;
            } finally {
                setDiscoveringModels(false);
            }
        },
        [model, notify]
    );

    const loadBootstrap = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const [payload, rag] = await Promise.all([api.chatBootstrap(), api.ragStatus().catch(() => null)]);
            setModels(payload.models);
            setRoles(payload.roles);
            setSessions(payload.sessions);
            applySessionState(payload.activeSession, readerBook?.filename || null);
            if (rag) {
                setRagStatus(rag);
                prevRagRunRef.current = rag.status;
                if (rag.indexedBooks > 0) {
                    setEmbedProvider(rag.embedProvider);
                    setEmbedModel(rag.embedModel);
                    setEmbedEndpoint(rag.embedEndpoint || defaultEmbedEndpointFor(rag.embedProvider));
                } else {
                    setShowRagSettings(true);
                }
            }
            if (payload.activeSession.provider === 'ollama' || payload.activeSession.provider === 'openai') {
                void discoverLocalModels(
                    payload.activeSession.provider,
                    payload.activeSession.endpoint || DEFAULT_ENDPOINTS[payload.activeSession.provider],
                    { silent: true }
                );
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'بارگذاری دستیار انجام نشد.');
        } finally {
            setLoading(false);
        }
    }, [applySessionState, discoverLocalModels, readerBook?.filename]);

    useEffect(() => {
        void loadBootstrap();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (readerBook?.filename) {
            setActiveBook(readerBook.filename);
        }
    }, [readerBook?.filename]);

    useEffect(() => {
        const el = threadRef.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
    }, [session?.messages.length, sending]);

    // Poll RAG indexing progress while running
    useEffect(() => {
        if (ragStatus?.status !== 'running') return;
        const timer = setInterval(async () => {
            try {
                const next = await api.ragStatus();
                setRagStatus(next);
                if (prevRagRunRef.current === 'running' && next.status === 'done') {
                    notify(next.message || 'امبد کردن کتابخانه کامل شد.', 'success');
                    setShowRagSettings(false);
                } else if (prevRagRunRef.current === 'running' && next.status === 'error') {
                    notify(next.error || 'خطا در امبد کردن کتاب‌ها.', 'error');
                }
                prevRagRunRef.current = next.status;
            } catch {
                // Keep trying while job runs
            }
        }, 850);
        return () => clearInterval(timer);
    }, [ragStatus?.status, notify]);

    const currentRoleInfo = useMemo(
        () => roles.find((item) => item.id === role) || null,
        [roles, role]
    );
    const currentModelInfo = useMemo(
        () => (provider === 'gemini' ? models.find((item) => item.id === model) || null : null),
        [models, model, provider]
    );

    const localChatModels = useMemo(
        () => localModels.filter((m) => !m.isEmbedding),
        [localModels]
    );
    const localEmbedModels = useMemo(
        () => localModels.filter((m) => m.isEmbedding),
        [localModels]
    );

    const sortedBooks = useMemo(
        () =>
            [...books].sort((a, b) =>
                String(a.frontmatter['نام کتاب'] || a.filename).localeCompare(
                    String(b.frontmatter['نام کتاب'] || b.filename),
                    'fa'
                )
            ),
        [books]
    );

    const selectedBookObj = useMemo(
        () => books.find((b) => b.filename === activeBook) || null,
        [books, activeBook]
    );

    const syncSessionConfig = async (patch: {
        provider?: ChatProviderId;
        endpoint?: string;
        model?: ChatModelId;
        role?: ChatRoleId;
        answerMode?: ChatAnswerMode;
        systemInstruction?: string;
        activeBook?: string | null;
    }) => {
        if (!session) return;
        try {
            const updated = await api.chatUpdateSession({
                sessionId: session.id,
                ...patch
            });
            setSession(updated);
        } catch {
            // Silent fallback; values are also sent on message submit
        }
    };

    const handleProviderChange = (nextProvider: ChatProviderId) => {
        setProvider(nextProvider);
        setLocalModels([]);
        setLocalDiscoveryNote('');

        const nextEndpoint = DEFAULT_ENDPOINTS[nextProvider];
        setEndpoint(nextEndpoint);

        const nextAnswerMode: ChatAnswerMode = nextProvider === 'gemini' ? answerMode : 'rag';
        if (nextProvider !== 'gemini') {
            setAnswerMode('rag');
        }

        const preset = roles.find((item) => item.id === role);
        const nextModel =
            nextProvider === 'gemini'
                ? preset?.recommendedModel || 'gemini-4-hydrogen'
                : nextProvider === 'ollama'
                  ? 'qwen2.5:7b'
                  : 'local-model';
        setModel(nextModel);

        void syncSessionConfig({
            provider: nextProvider,
            endpoint: nextEndpoint,
            model: nextModel,
            answerMode: nextAnswerMode
        });

        if (nextProvider === 'ollama' || nextProvider === 'openai') {
            void discoverLocalModels(nextProvider, nextEndpoint, {
                silent: true,
                autoPickIfMissing: true
            });
        }
    };

    const handleRoleChange = (nextRole: ChatRoleId) => {
        setRole(nextRole);
        const preset = roles.find((item) => item.id === nextRole);
        if (preset) {
            setSystemInstruction(preset.systemInstruction);
            if (provider === 'gemini') {
                setModel(preset.recommendedModel);
            }
            void syncSessionConfig({
                role: nextRole,
                ...(provider === 'gemini' ? { model: preset.recommendedModel } : {}),
                systemInstruction: preset.systemInstruction
            });
        } else {
            void syncSessionConfig({ role: nextRole });
        }
    };

    const handleModelChange = (nextModel: ChatModelId) => {
        setModel(nextModel);
        void syncSessionConfig({ model: nextModel });
    };

    const handleAnswerModeChange = (nextMode: ChatAnswerMode) => {
        setAnswerMode(nextMode);
        void syncSessionConfig({ answerMode: nextMode });
    };

    const handleBookChange = (filename: string) => {
        setActiveBook(filename);
        void syncSessionConfig({ activeBook: filename || null });
    };

    const handleStartRagIndex = async (force = false) => {
        if (startingRag || ragStatus?.status === 'running') return;
        setStartingRag(true);
        setError('');
        try {
            const next = await api.ragIndex({
                embedProvider,
                embedModel: embedModel.trim() || defaultEmbedModelFor(embedProvider),
                embedEndpoint:
                    embedProvider === 'ollama' || embedProvider === 'openai'
                        ? embedEndpoint.trim() || defaultEmbedEndpointFor(embedProvider)
                        : '',
                force
            });
            prevRagRunRef.current = next.status;
            setRagStatus(next);
            notify(next.message || 'فرآیند امبد کردن کتابخانه آغاز شد.', 'info');
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'شروع امبدینگ انجام نشد.';
            setError(msg);
            notify(msg, 'error');
        } finally {
            setStartingRag(false);
        }
    };

    const handleClearRagIndex = async () => {
        if (startingRag || ragStatus?.status === 'running') return;
        try {
            const next = await api.ragClear();
            prevRagRunRef.current = next.status;
            setRagStatus(next);
            notify('ایندکس امبدینگ کتابخانه پاک شد.', 'info');
        } catch (err) {
            notify(err instanceof Error ? err.message : 'پاک کردن ایندکس انجام نشد.', 'error');
        }
    };

    const handleNewSession = async () => {
        if (sending) return;
        try {
            const preset = roles.find((r) => r.id === role);
            const { session: created } = await api.chatCreateSession({
                provider,
                endpoint,
                model,
                role,
                answerMode,
                systemInstruction: systemInstruction || preset?.systemInstruction,
                activeBook: activeBook || null
            });
            applySessionState(created, activeBook || null);
            const refreshed = await api.chatBootstrap();
            setSessions(refreshed.sessions);
            inputRef.current?.focus();
        } catch (err) {
            notify(err instanceof Error ? err.message : 'ایجاد گفت‌وگوی جدید انجام نشد.', 'error');
        }
    };

    const handleSwitchSession = async (id: string) => {
        if (!id || sending || id === session?.id) return;
        try {
            const target = await api.chatSession(id);
            applySessionState(target);
            if (target.provider === 'ollama' || target.provider === 'openai') {
                void discoverLocalModels(
                    target.provider,
                    target.endpoint || DEFAULT_ENDPOINTS[target.provider],
                    { silent: true }
                );
            }
        } catch (err) {
            notify(err instanceof Error ? err.message : 'باز کردن گفت‌وگو انجام نشد.', 'error');
        }
    };

    const handleDeleteSession = async () => {
        if (!session || sending) return;
        try {
            const { activeSession } = await api.chatDeleteSession(session.id);
            applySessionState(activeSession, readerBook?.filename || null);
            const refreshed = await api.chatBootstrap();
            setSessions(refreshed.sessions);
            notify('گفت‌وگو پاک شد.', 'info');
        } catch (err) {
            notify(err instanceof Error ? err.message : 'حذف گفت‌وگو انجام نشد.', 'error');
        }
    };

    const sendText = async (overrideText?: string) => {
        const text = (overrideText ?? input).trim();
        if (!text || sending) return;
        if (!overrideText) setInput('');
        setSending(true);
        setError('');

        const optimisticId = `pending-${Date.now()}`;
        setSession((cur) =>
            cur
                ? {
                      ...cur,
                      messages: [
                          ...cur.messages,
                          {
                              id: optimisticId,
                              role: 'user',
                              text,
                              createdAt: new Date().toISOString()
                          }
                      ]
                  }
                : cur
        );

        try {
            const res = await api.chatSendMessage({
                sessionId: session?.id,
                message: text,
                provider,
                endpoint: provider === 'gemini' ? '' : endpoint,
                model,
                role,
                answerMode: provider === 'gemini' ? answerMode : 'rag',
                systemInstruction,
                activeBook: activeBook || null
            });
            setSession(res.session);
            setSessions((prev) => {
                const summary: ChatSessionSummary = {
                    id: res.session.id,
                    title: res.session.title,
                    provider: res.session.provider,
                    model: res.session.model,
                    role: res.session.role,
                    answerMode: res.session.answerMode,
                    activeBook: res.session.activeBook,
                    messageCount: res.session.messages.length,
                    updatedAt: res.session.updatedAt
                };
                return [summary, ...prev.filter((s) => s.id !== res.session.id)];
            });

            if (res.libraryChanged) {
                await onLibraryChanged(res.savedFiles);
                void refreshRagStatus();
                if (res.savedFiles.length) {
                    notify(
                        `فایل ترجمه‌شده در کتابخانه ذخیره شد: ${res.savedFiles.join('، ')}`,
                        'success'
                    );
                } else if (res.startedTranslationJob) {
                    notify('ترجمهٔ خودکار کتاب در پس‌زمینه آغاز شد.', 'info');
                }
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'ارسال پیام انجام نشد.';
            setError(msg);
            setSession((cur) =>
                cur
                    ? { ...cur, messages: cur.messages.filter((m) => m.id !== optimisticId) }
                    : cur
            );
            if (!overrideText) setInput(text);
        } finally {
            setSending(false);
            inputRef.current?.focus();
        }
    };

    const isRagEffective = provider !== 'gemini' || answerMode === 'rag';

    const quickPrompts = useMemo(() => {
        if (isRagEffective) {
            if (selectedBookObj) {
                const title = selectedBookObj.frontmatter['نام کتاب'] || selectedBookObj.filename;
                return [
                    {
                        label: 'چکیده و محورهای کتاب',
                        prompt: `بر اساس بخش‌های امبدشدهٔ کتاب «${title}»، موضوع اصلی، ساختار و مهم‌ترین نکات آن را با استناد به شماره صفحات توضیح بده.`
                    },
                    {
                        label: 'استخراج احکام و مسائل کلیدی',
                        prompt: `مهم‌ترین مسائل، تعریف‌ها یا قواعد مطرح‌شده در کتاب «${title}» را به‌صورت دسته‌بندی‌شده و همراه با ارجاع صفحه بنویس.`
                    },
                    {
                        label: 'پرسش تحلیلی مستند',
                        prompt: `نویسنده در کتاب «${title}» چه رویکرد و ادله‌ای را ارائه کرده است؟ با نقل شواهد و لینک صفحه پاسخ بده.`
                    }
                ];
            }
            return [
                {
                    label: 'جست‌وجوی مفهومی در کل کتابخانه',
                    prompt: 'موضوع طهارت و اقسام آب از نظر فقهی در کتاب‌های موجود چگونه دسته‌بندی شده است؟ با استناد و لینک صفحات پاسخ بده.'
                },
                {
                    label: 'مقایسه دیدگاه‌ها با استناد',
                    prompt: 'دربارهٔ اقوال و ادلهٔ موجود در کتابخانه پیرامون نیت و شرایط صحت عبادات چه نکاتی آمده است؟ همراه با منابع بگو.'
                },
                {
                    label: 'خلاصه موضوعی از منابع',
                    prompt: 'مهم‌ترین موضوعات و سرفصل‌های کتاب‌های امبدشده را با ذکر نام کتاب و شمارهٔ صفحه معرفی کن.'
                }
            ];
        }

        if (selectedBookObj) {
            const title = selectedBookObj.frontmatter['نام کتاب'] || selectedBookObj.filename;
            return [
                {
                    label: 'خواندن و خلاصه',
                    prompt: `صفحه‌های ۱ تا ۳ کتاب «${title}» (${selectedBookObj.filename}) را بخوان و خلاصهٔ دقیق آن را بگو.`
                },
                {
                    label: 'ترجمه و ذخیرهٔ فایل جدید',
                    prompt: `صفحه‌های ۱ تا ۳ کتاب «${title}» (${selectedBookObj.filename}) را به فارسی روان و دقیق با حفظ ساختار مارک‌داون ترجمه کن و نتیجه را به‌صورت یک فایل جدید در کتابخانه ذخیره کن.`
                },
                {
                    label: 'ترجمهٔ خودکار کل کتاب',
                    prompt: `ترجمهٔ خودکار کل کتاب «${title}» (${selectedBookObj.filename}) را به فارسی شروع کن و وضعیتش را بگو.`
                }
            ];
        }

        return [
            {
                label: 'فهرست کتاب‌ها',
                prompt: 'فهرست کتاب‌های کتابخانه‌ام را بررسی کن و نشان بده چه کتاب‌هایی برای خواندن و ترجمه موجود است.'
            },
            {
                label: 'ترجمه و ذخیره',
                prompt: 'یکی از کتاب‌های غیرفارسی کتابخانه‌ام را پیدا کن، صفحهٔ اول آن را بخوان، به فارسی ترجمه کن و در یک فایل جدید ذخیره کن.'
            },
            {
                label: 'پیشنهاد مطالعه',
                prompt: 'بر اساس کتاب‌های کتابخانه‌ام، یک کتاب خوب پیشنهاد بده و موضوع آن را توضیح بده.'
            }
        ];
    }, [isRagEffective, selectedBookObj]);

    const handleCopyMessage = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            notify('متن پاسخ کپی شد.', 'info');
        } catch {
            notify('کپی متن ممکن نشد.', 'error');
        }
    };

    const handleMarkdownClick = (
        e: React.MouseEvent<HTMLDivElement>,
        citations?: ChatCitation[]
    ) => {
        const anchor = (e.target as HTMLElement | null)?.closest('a');
        if (!anchor) return;
        const href = anchor.getAttribute('href') || '';
        const parsed = parseBookCitationHref(href);
        if (!parsed) return;
        e.preventDefault();
        const match = citations?.find(
            (c) =>
                c.filename === parsed.filename &&
                (!parsed.pageNumber || c.pageNumber === parsed.pageNumber)
        );
        onOpenBookByFilename(parsed.filename, parsed.pageNumber, match?.excerpt);
    };

    if (loading) {
        return (
            <div className="assistant-loading">
                <span>در حال آماده‌سازی دستیار و ایندکس کتابخانه…</span>
            </div>
        );
    }

    const messages = session?.messages || [];
    const ragRunning = ragStatus?.status === 'running';
    const ragProgressPct =
        ragRunning && ragStatus?.totalBooksToProcess
            ? Math.round((ragStatus.processedBooks / ragStatus.totalBooksToProcess) * 100)
            : 0;

    return (
        <div className="assistant-panel">
            {/* Session, Provider, Embedding & Model Controls */}
            <div className="assistant-toolbar">
                <div className="assistant-toolbar__row">
                    <select
                        className="assistant-select assistant-select--session"
                        value={session?.id || ''}
                        onChange={(e) => void handleSwitchSession(e.target.value)}
                        aria-label="انتخاب گفت‌وگو"
                    >
                        {sessions.map((item) => (
                            <option key={item.id} value={item.id}>
                                {item.title} ({faNumber(item.messageCount)})
                            </option>
                        ))}
                    </select>
                    <Button size="sm" variant="ghost" icon="plus" onClick={() => void handleNewSession()}>
                        جدید
                    </Button>
                    <IconButton
                        icon="trash"
                        label="حذف این گفت‌وگو"
                        size={15}
                        onClick={() => void handleDeleteSession()}
                        disabled={sending}
                    />
                    <IconButton
                        icon="edit"
                        label="دستورالعمل سیستم (System Instruction)"
                        size={15}
                        active={showSystemPrompt}
                        onClick={() => setShowSystemPrompt((v) => !v)}
                    />
                </div>

                {/* Full-Library Embedding Status & Quick Action Bar */}
                <div
                    className={cn(
                        'assistant-rag-card',
                        ragRunning && 'is-running',
                        ragStatus && ragStatus.indexedBooks > 0 && ragStatus.outdatedBooks === 0 && 'is-ready'
                    )}
                >
                    <div className="assistant-rag-card__top">
                        <div className="assistant-rag-card__info">
                            <Icon name="layers" size={15} />
                            <div className="assistant-rag-card__text">
                                <strong>
                                    {ragRunning
                                        ? `در حال امبد کردن کتاب‌ها (${faNumber(ragStatus?.processedBooks || 0)} از ${faNumber(ragStatus?.totalBooksToProcess || 0)})…`
                                        : ragStatus && ragStatus.indexedBooks > 0
                                          ? `${faNumber(ragStatus.indexedBooks)} از ${faNumber(ragStatus.totalLibraryBooks)} کتاب امبدشده`
                                          : 'پایگاه برداری کتابخانه خالی است'}
                                </strong>
                                <small>
                                    {ragRunning
                                        ? ragStatus?.currentBook || 'در حال پردازش…'
                                        : ragStatus && ragStatus.indexedBooks > 0
                                          ? `${faNumber(ragStatus.totalChunks)} بخش · موتور: ${ragStatus.embedModel}${
                                                ragStatus.outdatedBooks > 0
                                                    ? ` · ${faNumber(ragStatus.outdatedBooks)} کتاب جدید/تغییریافته`
                                                    : ''
                                            }`
                                          : 'یک‌بار کل کتاب‌ها را امبد کنید تا پاسخ‌گویی مستقیم و مستند فعال شود.'}
                                </small>
                            </div>
                        </div>

                        <div className="assistant-rag-card__actions">
                            <Button
                                size="sm"
                                variant={ragStatus && ragStatus.indexedBooks > 0 && ragStatus.outdatedBooks === 0 ? 'ghost' : 'primary'}
                                icon="bolt"
                                onClick={() => void handleStartRagIndex(false)}
                                disabled={ragRunning || startingRag}
                            >
                                {ragRunning
                                    ? `${faNumber(ragProgressPct)}٪`
                                    : ragStatus && ragStatus.indexedBooks > 0
                                      ? ragStatus.outdatedBooks > 0
                                        ? 'به‌روزرسانی امبدینگ'
                                        : 'همگام'
                                      : 'امبد کردن همه کتاب‌ها'}
                            </Button>
                            <IconButton
                                icon="settings"
                                label="تنظیمات موتور امبدینگ"
                                size={14}
                                active={showRagSettings}
                                onClick={() => setShowRagSettings((v) => !v)}
                            />
                        </div>
                    </div>

                    {ragRunning ? (
                        <div className="assistant-rag-progress" aria-label="پیشرفت امبدینگ">
                            <div
                                className="assistant-rag-progress__fill"
                                style={{ width: `${Math.max(4, ragProgressPct)}%` }}
                            />
                        </div>
                    ) : null}

                    {showRagSettings ? (
                        <div className="assistant-rag-settings">
                            <div className="assistant-toolbar__grid">
                                <label className="assistant-field">
                                    <span>موتور امبدینگ کتاب‌ها</span>
                                    <select
                                        className="assistant-select"
                                        value={embedProvider}
                                        onChange={(e) => {
                                            const next = e.target.value as RagEmbedProvider;
                                            setEmbedProvider(next);
                                            setEmbedEndpoint(defaultEmbedEndpointFor(next));
                                            const discoveredEmbed = localEmbedModels[0]?.id;
                                            setEmbedModel(
                                                next === 'ollama' && discoveredEmbed
                                                    ? discoveredEmbed
                                                    : defaultEmbedModelFor(next)
                                            );
                                        }}
                                        disabled={ragRunning}
                                    >
                                        {(Object.keys(EMBED_PROVIDER_LABELS) as RagEmbedProvider[]).map((key) => (
                                            <option key={key} value={key}>
                                                {EMBED_PROVIDER_LABELS[key]}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <label className="assistant-field">
                                    <span>مدل امبدینگ</span>
                                    <input
                                        type="text"
                                        className="assistant-input"
                                        dir="ltr"
                                        list="assistant-embed-models-list"
                                        value={embedModel}
                                        onChange={(e) => setEmbedModel(e.target.value)}
                                        disabled={ragRunning || embedProvider === 'local-fast'}
                                        placeholder={defaultEmbedModelFor(embedProvider)}
                                    />
                                    <datalist id="assistant-embed-models-list">
                                        <option value="bge-m3" />
                                        <option value="nomic-embed-text" />
                                        <option value="mxbai-embed-large" />
                                        <option value="snowflake-arctic-embed2" />
                                        {localEmbedModels.map((m) => (
                                            <option key={m.id} value={m.id} />
                                        ))}
                                    </datalist>
                                </label>
                            </div>

                            {embedProvider === 'ollama' || embedProvider === 'openai' ? (
                                <label className="assistant-field">
                                    <span>نشانی سرور امبدینگ ({embedProvider === 'ollama' ? 'Ollama' : 'LM Studio'})</span>
                                    <input
                                        type="url"
                                        className="assistant-input"
                                        dir="ltr"
                                        value={embedEndpoint}
                                        onChange={(e) => setEmbedEndpoint(e.target.value)}
                                        disabled={ragRunning}
                                        placeholder={defaultEmbedEndpointFor(embedProvider)}
                                    />
                                </label>
                            ) : null}

                            <div className="assistant-rag-settings__btns">
                                <Button
                                    size="sm"
                                    variant="primary"
                                    icon="bolt"
                                    onClick={() => void handleStartRagIndex(true)}
                                    disabled={ragRunning || startingRag}
                                >
                                    بازسازی کامل امبدینگ همه کتاب‌ها
                                </Button>
                                {ragStatus && ragStatus.totalChunks > 0 ? (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        icon="trash"
                                        onClick={() => void handleClearRagIndex()}
                                        disabled={ragRunning || startingRag}
                                    >
                                        پاک کردن ایندکس
                                    </Button>
                                ) : null}
                            </div>
                        </div>
                    ) : null}
                </div>

                {/* Provider, Model & Answer Mode */}
                <div className="assistant-toolbar__grid">
                    <label className="assistant-field">
                        <span>ارائه‌دهندهٔ مدل</span>
                        <select
                            className="assistant-select"
                            value={provider}
                            onChange={(e) => handleProviderChange(e.target.value as ChatProviderId)}
                            disabled={sending}
                        >
                            {(Object.keys(CHAT_PROVIDER_LABELS) as ChatProviderId[]).map((key) => (
                                <option key={key} value={key}>
                                    {CHAT_PROVIDER_LABELS[key]}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className="assistant-field">
                        <span>نقش دستیار</span>
                        <select
                            className="assistant-select"
                            value={role}
                            onChange={(e) => handleRoleChange(e.target.value as ChatRoleId)}
                            disabled={sending}
                        >
                            {roles.map((item) => (
                                <option key={item.id} value={item.id}>
                                    {item.label}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>

                {provider === 'gemini' ? (
                    <div className="assistant-toolbar__grid">
                        <label className="assistant-field">
                            <span>مدل Gemini</span>
                            <select
                                className="assistant-select"
                                value={model}
                                onChange={(e) => handleModelChange(e.target.value)}
                                disabled={sending}
                            >
                                {models.map((item) => (
                                    <option key={item.id} value={item.id}>
                                        {item.label} — {item.tierLabel}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className="assistant-field">
                            <span>روش پاسخ‌گویی</span>
                            <select
                                className="assistant-select"
                                value={answerMode}
                                onChange={(e) => handleAnswerModeChange(e.target.value as ChatAnswerMode)}
                                disabled={sending}
                            >
                                <option value="rag">پاسخ مستقیم از کتاب‌های امبدشده (RAG)</option>
                                <option value="tools">حالت ابزار (خواندن صفحه، ترجمه و ذخیره)</option>
                            </select>
                        </label>
                    </div>
                ) : (
                    <div className="assistant-local-box">
                        <div className="assistant-local-box__row">
                            <label className="assistant-field">
                                <span>نشانی سرور محلی</span>
                                <div className="assistant-local-box__endpoint">
                                    <input
                                        type="url"
                                        className="assistant-input"
                                        dir="ltr"
                                        value={endpoint}
                                        onChange={(e) => setEndpoint(e.target.value)}
                                        onBlur={() => void syncSessionConfig({ endpoint })}
                                        disabled={sending}
                                        placeholder={DEFAULT_ENDPOINTS[provider]}
                                    />
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        icon="refresh"
                                        onClick={() =>
                                            void discoverLocalModels(provider, endpoint, {
                                                silent: false,
                                                autoPickIfMissing: true
                                            })
                                        }
                                        disabled={discoveringModels || sending}
                                    >
                                        {discoveringModels ? '…' : 'شناسایی مدل‌ها'}
                                    </Button>
                                </div>
                            </label>
                        </div>

                        <div className="assistant-toolbar__grid">
                            <label className="assistant-field">
                                <span>مدل آفلاین (انتخاب یا تایپ نام مدل)</span>
                                <input
                                    type="text"
                                    className="assistant-input"
                                    dir="ltr"
                                    list="assistant-local-chat-models"
                                    value={model}
                                    onChange={(e) => setModel(e.target.value)}
                                    onBlur={() => void syncSessionConfig({ model })}
                                    disabled={sending}
                                    placeholder={provider === 'ollama' ? 'qwen2.5:7b' : 'local-model'}
                                />
                                <datalist id="assistant-local-chat-models">
                                    {localChatModels.map((m) => (
                                        <option key={m.id} value={m.id} />
                                    ))}
                                </datalist>
                            </label>

                            {localChatModels.length > 0 ? (
                                <label className="assistant-field">
                                    <span>مدل‌های یافت‌شده روی سرور</span>
                                    <select
                                        className="assistant-select"
                                        dir="ltr"
                                        value={localChatModels.some((m) => m.id === model) ? model : ''}
                                        onChange={(e) => {
                                            if (e.target.value) handleModelChange(e.target.value);
                                        }}
                                        disabled={sending}
                                    >
                                        <option value="">انتخاب مدل شناسایی‌شده…</option>
                                        {localChatModels.map((m) => (
                                            <option key={m.id} value={m.id}>
                                                {m.id}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            ) : (
                                <div className="assistant-field">
                                    <span>حالت پاسخ</span>
                                    <div className="assistant-mode-pill">
                                        <Icon name="wifiOff" size={13} />
                                        <span>آفلاین · مستقیم از امبدینگ</span>
                                    </div>
                                </div>
                            )}
                        </div>

                        {localDiscoveryNote ? (
                            <small className="assistant-local-note">{localDiscoveryNote}</small>
                        ) : null}
                    </div>
                )}

                {currentModelInfo || currentRoleInfo ? (
                    <div className="assistant-hint">
                        <span>{currentRoleInfo?.description}</span>
                        {currentModelInfo ? (
                            <small>
                                مدل: <b>{currentModelInfo.id}</b> — {currentModelInfo.description}
                            </small>
                        ) : null}
                    </div>
                ) : null}

                {/* Active Book Context Picker */}
                <div className="assistant-bookbar">
                    <Icon name="book" size={15} />
                    <select
                        className="assistant-select assistant-select--book"
                        value={activeBook}
                        onChange={(e) => handleBookChange(e.target.value)}
                        aria-label="کتاب هدف"
                        disabled={sending}
                    >
                        <option value="">همهٔ کتابخانه (جست‌وجو میان تمام کتاب‌های امبدشده)</option>
                        {sortedBooks.map((book) => (
                            <option key={book.filename} value={book.filename}>
                                {book.frontmatter['نام کتاب'] || book.filename} ({book.filename})
                            </option>
                        ))}
                    </select>
                    {selectedBookObj ? (
                        <IconButton
                            icon="external"
                            label="باز کردن این کتاب در کتاب‌خوان"
                            size={15}
                            onClick={() => onOpenBook(selectedBookObj)}
                        />
                    ) : null}
                </div>

                {showSystemPrompt ? (
                    <div className="assistant-sysprompt">
                        <div className="assistant-sysprompt__head">
                            <span>دستورالعمل سیستم (System Instruction)</span>
                            <button
                                type="button"
                                className="assistant-link-btn"
                                onClick={() => {
                                    const preset = roles.find((r) => r.id === role);
                                    if (preset) {
                                        setSystemInstruction(preset.systemInstruction);
                                        void syncSessionConfig({
                                            systemInstruction: preset.systemInstruction
                                        });
                                        notify('دستورالعمل پیش‌فرض نقش بازگردانی شد.', 'info');
                                    }
                                }}
                            >
                                بازنشانی به پیش‌فرض نقش
                            </button>
                        </div>
                        <textarea
                            rows={4}
                            value={systemInstruction}
                            onChange={(e) => {
                                setSystemInstruction(e.target.value);
                                if (role !== 'custom') setRole('custom');
                            }}
                            onBlur={() =>
                                void syncSessionConfig({
                                    role,
                                    systemInstruction
                                })
                            }
                            placeholder="دستورالعمل یا لحن مورد نظر برای دستیار را بنویسید…"
                        />
                    </div>
                ) : null}
            </div>

            {/* Scrollable Multi-Turn Conversation Thread */}
            <div className="assistant-thread" ref={threadRef}>
                {messages.length === 0 ? (
                    <div className="assistant-empty">
                        <div className="assistant-empty__icon">
                            <Icon name={provider === 'gemini' ? 'sparkles' : 'wifiOff'} size={26} />
                        </div>
                        <h4>
                            {isRagEffective
                                ? 'پرسش‌وپاسخ مستقیم و مستند از کتاب‌های امبدشده'
                                : 'دستیار هوشمند کتابخانه آماده است'}
                        </h4>
                        <p>
                            {isRagEffective
                                ? 'ابتدا همهٔ کتاب‌ها را یک‌بار امبد کنید؛ سپس بدون پردازش دوبارهٔ فایل‌ها، مستقیماً پاسخ‌های حرفه‌ای همراه با استناد صفحه و لینک کتاب دریافت کنید.'
                                : 'می‌تواند کتاب‌های کتابخانهٔ شما را بخواند، در آن‌ها جست‌وجو کند، متن‌ها یا کل کتاب را ترجمه کند و نسخهٔ ترجمه‌شده را مستقیماً ذخیره نماید.'}
                        </p>
                        <div className="assistant-chips">
                            {quickPrompts.map((chip) => (
                                <button
                                    key={chip.label}
                                    type="button"
                                    className="assistant-chip"
                                    onClick={() => void sendText(chip.prompt)}
                                    disabled={sending}
                                >
                                    {chip.label}
                                </button>
                            ))}
                        </div>
                    </div>
                ) : (
                    messages.map((msg) => {
                        const isUser = msg.role === 'user';
                        return (
                            <div
                                key={msg.id}
                                className={cn(
                                    'assistant-msg',
                                    isUser ? 'assistant-msg--user' : 'assistant-msg--bot'
                                )}
                            >
                                <div className="assistant-msg__meta">
                                    <span>
                                        {isUser
                                            ? 'شما'
                                            : msg.provider === 'ollama'
                                              ? 'دستیار آفلاین (Ollama)'
                                              : msg.provider === 'openai'
                                                ? 'دستیار محلی'
                                                : 'دستیار Gemini'}
                                    </span>
                                    {!isUser && msg.model ? (
                                        <small className="assistant-msg__model" dir="ltr">
                                            {msg.model}
                                        </small>
                                    ) : null}
                                    {!isUser && msg.answerMode === 'rag' ? (
                                        <small className="assistant-msg__badge">پاسخ مستند RAG</small>
                                    ) : null}
                                    {!isUser ? (
                                        <button
                                            type="button"
                                            className="assistant-msg__copy"
                                            onClick={() => void handleCopyMessage(msg.text)}
                                            title="کپی پاسخ"
                                        >
                                            <Icon name="copy" size={13} />
                                        </button>
                                    ) : null}
                                </div>

                                {!isUser && msg.toolTraces?.length ? (
                                    <div className="assistant-traces">
                                        {msg.toolTraces.map((trace, idx) => (
                                            <div
                                                key={`${msg.id}-t-${idx}`}
                                                className={cn(
                                                    'assistant-trace',
                                                    trace.ok ? 'is-ok' : 'is-err'
                                                )}
                                            >
                                                <Icon
                                                    name={trace.ok ? 'check' : 'alert'}
                                                    size={12}
                                                />
                                                <b>{trace.label}:</b>
                                                <span>{trace.summary}</span>
                                            </div>
                                        ))}
                                    </div>
                                ) : null}

                                {isUser ? (
                                    <div className="assistant-msg__text assistant-msg__text--user">
                                        {msg.text}
                                    </div>
                                ) : (
                                    <div
                                        className="assistant-msg__text assistant-msg__markdown"
                                        onClick={(e) => handleMarkdownClick(e, msg.citations)}
                                        dangerouslySetInnerHTML={{
                                            __html: renderMarkdown(msg.text)
                                        }}
                                    />
                                )}

                                {!isUser && msg.citations?.length ? (
                                    <div className="assistant-citations">
                                        <div className="assistant-citations__head">
                                            <Icon name="link" size={13} />
                                            <span>
                                                منابع و لینک‌های کتابخانه ({faNumber(msg.citations.length)})
                                            </span>
                                        </div>
                                        <div className="assistant-citations__list">
                                            {msg.citations.map((cit, idx) => (
                                                <button
                                                    key={`${msg.id}-cit-${idx}-${cit.filename}-${cit.pageNumber}`}
                                                    type="button"
                                                    className="assistant-citation-card"
                                                    onClick={() =>
                                                        onOpenBookByFilename(
                                                            cit.filename,
                                                            cit.pageNumber,
                                                            cit.excerpt
                                                        )
                                                    }
                                                >
                                                    <div className="assistant-citation-card__top">
                                                        <span className="assistant-citation-card__title">
                                                            <Icon name="book" size={13} />
                                                            <strong>{cit.title}</strong>
                                                        </span>
                                                        <span className="assistant-citation-card__page">
                                                            صفحه {faNumber(cit.pageNumber)}
                                                        </span>
                                                    </div>
                                                    {cit.heading || cit.author ? (
                                                        <div className="assistant-citation-card__sub">
                                                            {[cit.author, cit.heading].filter(Boolean).join(' · ')}
                                                        </div>
                                                    ) : null}
                                                    <div className="assistant-citation-card__excerpt">
                                                        {cit.excerpt.replace(/\s+/g, ' ').slice(0, 145)}…
                                                    </div>
                                                    <div className="assistant-citation-card__open">
                                                        <span>باز کردن کتاب در همین صفحه</span>
                                                        <Icon name="external" size={12} />
                                                    </div>
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                ) : null}

                                {!isUser && msg.savedFiles?.length ? (
                                    <div className="assistant-saved-files">
                                        {msg.savedFiles.map((file) => (
                                            <button
                                                key={file}
                                                type="button"
                                                className="assistant-saved-btn"
                                                onClick={() => onOpenBookByFilename(file)}
                                            >
                                                <Icon name="book" size={14} />
                                                <span>باز کردن کتاب ذخیره‌شده: {file}</span>
                                            </button>
                                        ))}
                                    </div>
                                ) : null}
                            </div>
                        );
                    })
                )}

                {sending ? (
                    <div className="assistant-msg assistant-msg--bot is-pending">
                        <div className="assistant-pending">
                            <span className="assistant-spinner" />
                            <span>
                                {isRagEffective
                                    ? 'در حال بازیابی از بردارهای امبدشده و نگارش پاسخ مستند…'
                                    : 'در حال بررسی کتاب‌ها و نگارش پاسخ…'}
                            </span>
                        </div>
                    </div>
                ) : null}
            </div>

            {error ? (
                <div className="assistant-error" role="alert">
                    <Icon name="alert" size={16} />
                    <span>{error}</span>
                </div>
            ) : null}

            {/* Composer */}
            <form
                className="assistant-composer"
                onSubmit={(e) => {
                    e.preventDefault();
                    void sendText();
                }}
            >
                <textarea
                    ref={inputRef}
                    rows={2}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void sendText();
                        }
                    }}
                    placeholder={
                        isRagEffective
                            ? 'سوال خود را بپرسید تا مستقیماً از کتاب‌های امبدشده با لینک پاسخ دهم… (Enter برای ارسال)'
                            : 'بپرسید، صفحهٔ کتاب را بخوانید یا دستور ترجمه و ذخیره بدهید… (Enter برای ارسال)'
                    }
                    disabled={sending}
                />
                <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    icon="send"
                    disabled={sending || !input.trim()}
                >
                    {sending ? 'در حال ارسال…' : 'ارسال'}
                </Button>
            </form>
        </div>
    );
}
