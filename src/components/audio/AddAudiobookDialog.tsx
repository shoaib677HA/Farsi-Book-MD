import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { cn, faBytes, faNumber } from '../../lib/format';
import { Icon } from '../icons';
import { Button, Field, Segmented, TextInput } from '../ui/Controls';
import { Modal } from '../ui/Modal';

const ACCEPTED_EXTS = ['.mp3', '.m4a', '.m4b', '.aac', '.ogg', '.oga', '.opus', '.wav', '.flac', '.webm', '.wma'];

function isAcceptedAudio(file: File): boolean {
    const lower = file.name.toLowerCase();
    return ACCEPTED_EXTS.some((ext) => lower.endsWith(ext)) || file.type.startsWith('audio/');
}

interface AddAudiobookDialogProps {
    open: boolean;
    folders: string[];
    onClose: () => void;
    onUploaded: () => Promise<void>;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

type ImportMode = 'album' | 'separate';

export function AddAudiobookDialog({
    open,
    folders,
    onClose,
    onUploaded,
    notify
}: AddAudiobookDialogProps) {
    const [mode, setMode] = useState<ImportMode>('album');
    const [folderMode, setFolderMode] = useState<'new' | 'existing' | 'root'>('new');
    const [existingFolder, setExistingFolder] = useState('');
    const [newFolderName, setNewFolderName] = useState('');
    const [bookTitle, setBookTitle] = useState('');
    const [author, setAuthor] = useState('');
    const [narrator, setNarrator] = useState('');
    const [section, setSection] = useState('');
    const [files, setFiles] = useState<File[]>([]);
    const [dragging, setDragging] = useState(false);
    const [busy, setBusy] = useState(false);
    const [currentIndex, setCurrentIndex] = useState(-1);
    const [currentPercent, setCurrentPercent] = useState(0);
    const [results, setResults] = useState<{ name: string; ok: boolean; message?: string }[]>([]);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const folderInputRef = useRef<HTMLInputElement>(null);

    const reset = () => {
        setFiles([]);
        setResults([]);
        setBookTitle('');
        setAuthor('');
        setNarrator('');
        setSection('');
        setNewFolderName('');
        setCurrentIndex(-1);
        setCurrentPercent(0);
        setBusy(false);
    };

    const close = () => {
        if (busy) return;
        reset();
        onClose();
    };

    const addIncomingFiles = (list: FileList | File[]) => {
        const all = Array.from(list);
        const accepted = all.filter(isAcceptedAudio);
        if (!accepted.length) {
            notify(
                'فایل صوتی معتبری پیدا نشد. فرمت‌های مجاز: MP3, M4A, M4B, OGG, OPUS, WAV, FLAC, AAC, WEBM.',
                'error'
            );
            return;
        }
        accepted.sort((a, b) => a.name.localeCompare(b.name, 'fa', { numeric: true }));

        setFiles((prev) => {
            const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
            const merged = [...prev, ...accepted.filter((f) => !seen.has(`${f.name}:${f.size}`))];
            if (merged.length > 1) {
                setMode('album');
            }
            return merged;
        });

        // Auto-suggest folder/title from dropped folder path or single file name
        const firstWithRel = accepted[0] as File & { webkitRelativePath?: string };
        const relParts = firstWithRel.webkitRelativePath?.split('/').filter(Boolean);
        if (relParts && relParts.length > 1 && !newFolderName && !bookTitle) {
            setNewFolderName(relParts[0]);
            setBookTitle(relParts[0]);
        } else if (accepted.length === 1 && !bookTitle) {
            const stem = accepted[0].name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
            setBookTitle(stem);
            if (!newFolderName) setNewFolderName(stem);
        }

        setResults([]);
    };

    const handleUpload = async () => {
        if (!files.length) {
            notify('ابتدا فایل‌های صوتی را انتخاب کنید.', 'error');
            return;
        }

        let targetFolder = '';
        if (mode === 'album') {
            if (folderMode === 'existing') {
                if (!existingFolder) {
                    notify('یک پوشهٔ موجود انتخاب کنید یا نام پوشهٔ تازه بنویسید.', 'error');
                    return;
                }
                targetFolder = existingFolder;
            } else if (folderMode === 'new') {
                const candidate = (newFolderName.trim() || bookTitle.trim()).replace(/[<>:"/\\|?*]/g, '').trim();
                if (!candidate) {
                    notify('نام کتاب یا پوشه را وارد کنید.', 'error');
                    return;
                }
                try {
                    const created = await api.audiobookCreateFolder(candidate);
                    targetFolder = created.path;
                } catch (err) {
                    notify(err instanceof Error ? err.message : 'ساخت پوشهٔ صوتی انجام نشد.', 'error');
                    return;
                }
            }
        } else if (folderMode === 'existing' && existingFolder) {
            targetFolder = existingFolder;
        }

        setBusy(true);
        const collected: { name: string; ok: boolean; message?: string }[] = [];

        for (let i = 0; i < files.length; i += 1) {
            const file = files[i];
            setCurrentIndex(i);
            setCurrentPercent(0);
            try {
                await api.audiobookUpload(file, {
                    folder: targetFolder,
                    bookTitle: mode === 'album' ? bookTitle.trim() : files.length === 1 ? bookTitle.trim() : '',
                    author: author.trim(),
                    narrator: narrator.trim(),
                    section: section.trim(),
                    onProgress: (pct) => setCurrentPercent(pct)
                });
                collected.push({ name: file.name, ok: true });
            } catch (err) {
                collected.push({
                    name: file.name,
                    ok: false,
                    message: err instanceof Error ? err.message : 'خطا در بارگذاری'
                });
            }
            setResults([...collected]);
        }

        setBusy(false);
        setCurrentIndex(-1);
        await onUploaded();

        const okCount = collected.filter((r) => r.ok).length;
        if (okCount === collected.length) {
            notify(
                okCount === 1
                    ? 'کتاب صوتی با موفقیت اضافه شد.'
                    : `${faNumber(okCount)} فایل صوتی با موفقیت اضافه شد.`,
                'success'
            );
            reset();
            onClose();
        } else if (okCount > 0) {
            notify(`${faNumber(okCount)} فایل اضافه شد و ${faNumber(collected.length - okCount)} فایل ناموفق بود.`, 'info');
        } else {
            notify('افزودن فایل‌های صوتی انجام نشد.', 'error');
        }
    };

    const totalSize = files.reduce((sum, f) => sum + f.size, 0);

    return (
        <Modal
            open={open}
            title="افزودن کتاب صوتی"
            kicker="پشتیبانی از MP3, M4B, M4A, OGG, FLAC, WAV, OPUS, AAC"
            icon="headphones"
            size="lg"
            onClose={close}
            footer={
                <>
                    <Button variant="soft" size="sm" onClick={close} disabled={busy}>
                        انصراف
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        icon="upload"
                        disabled={busy || !files.length}
                        onClick={() => void handleUpload()}
                    >
                        {busy
                            ? `در حال بارگذاری (${faNumber(currentIndex + 1)} از ${faNumber(files.length)})…`
                            : `افزودن ${files.length ? `(${faNumber(files.length)} فایل)` : ''}`}
                    </Button>
                </>
            }
        >
            <div className="audio-add">
                <div
                    className={cn('dropzone', dragging && 'is-dragging')}
                    onDragOver={(event) => {
                        event.preventDefault();
                        setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(event) => {
                        event.preventDefault();
                        setDragging(false);
                        addIncomingFiles(event.dataTransfer.files);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(event) => event.key === 'Enter' && fileInputRef.current?.click()}
                >
                    <span className="dropzone__icon">
                        <Icon name="headphones" size={24} />
                    </span>
                    <strong>فایل‌های صوتی را اینجا رها کنید</strong>
                    <small>MP3 · M4B · M4A · OGG · OPUS · FLAC · WAV · AAC — تک‌فایل یا چندفصلی</small>
                    <div className="audio-add__pickers" onClick={(e) => e.stopPropagation()}>
                        <Button variant="soft" size="sm" icon="file" onClick={() => fileInputRef.current?.click()} disabled={busy}>
                            انتخاب فایل‌های صوتی
                        </Button>
                        <Button variant="soft" size="sm" icon="folder" onClick={() => folderInputRef.current?.click()} disabled={busy}>
                            انتخاب پوشهٔ کامل
                        </Button>
                    </div>
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept=".mp3,.m4a,.m4b,.aac,.ogg,.oga,.opus,.wav,.flac,.webm,.wma,audio/*"
                        multiple
                        hidden
                        onChange={(e) => e.target.files && addIncomingFiles(e.target.files)}
                    />
                    <input
                        ref={folderInputRef}
                        type="file"
                        multiple
                        hidden
                        {...({ webkitdirectory: '' } as Record<string, string>)}
                        onChange={(e) => e.target.files && addIncomingFiles(e.target.files)}
                    />
                </div>

                {files.length > 0 ? (
                    <>
                        <div className="audio-add__mode">
                            <span className="field__label">نحوهٔ دسته‌بندی فایل‌ها</span>
                            <Segmented
                                value={mode}
                                onChange={setMode}
                                ariaLabel="نحوه دسته‌بندی"
                                options={[
                                    { value: 'album', label: 'یک کتاب صوتی چندفصلی (در یک پوشه)', icon: 'layers' },
                                    { value: 'separate', label: 'کتاب‌های صوتی جداگانه', icon: 'music' }
                                ]}
                            />
                        </div>

                        {mode === 'album' ? (
                            <div className="audio-add__folder-choice">
                                <Segmented
                                    value={folderMode}
                                    onChange={setFolderMode}
                                    ariaLabel="پوشه مقصد"
                                    options={[
                                        { value: 'new', label: 'پوشهٔ تازه بساز', icon: 'plus' },
                                        { value: 'existing', label: 'افزودن به پوشهٔ موجود', icon: 'folder' }
                                    ]}
                                />
                                {folderMode === 'new' ? (
                                    <Field label="نام پوشه / کتاب صوتی">
                                        <TextInput
                                            value={newFolderName}
                                            onChange={(e) => setNewFolderName(e.target.value)}
                                            placeholder="مثلاً: کیمیاگر — نسخهٔ کامل"
                                        />
                                    </Field>
                                ) : (
                                    <Field label="انتخاب پوشهٔ موجود">
                                        <select
                                            className="input select"
                                            value={existingFolder}
                                            onChange={(e) => setExistingFolder(e.target.value)}
                                        >
                                            <option value="">انتخاب کنید…</option>
                                            {folders.map((f) => (
                                                <option key={f} value={f}>
                                                    {f}
                                                </option>
                                            ))}
                                        </select>
                                    </Field>
                                )}
                            </div>
                        ) : null}

                        <div className="edit-book__grid">
                            <Field label="عنوان کتاب (اختیاری)">
                                <TextInput
                                    value={bookTitle}
                                    onChange={(e) => setBookTitle(e.target.value)}
                                    placeholder="از تگ‌های فایل یا نام فایل خوانده می‌شود"
                                />
                            </Field>
                            <Field label="نویسنده (اختیاری)">
                                <TextInput
                                    value={author}
                                    onChange={(e) => setAuthor(e.target.value)}
                                    placeholder="مثلاً: پائولو کوئیلو"
                                />
                            </Field>
                            <Field label="راوی / گوینده (اختیاری)">
                                <TextInput
                                    value={narrator}
                                    onChange={(e) => setNarrator(e.target.value)}
                                    placeholder="مثلاً: آرمان سلطان"
                                />
                            </Field>
                            <Field label="موضوع / بخش (اختیاری)">
                                <TextInput
                                    value={section}
                                    onChange={(e) => setSection(e.target.value)}
                                    placeholder="مثلاً: ادبیات، تاریخ، فلسفه"
                                />
                            </Field>
                        </div>

                        <div className="selected-files">
                            <div className="selected-files__head">
                                <span>
                                    {faNumber(files.length)} فایل صوتی · {faBytes(totalSize)}
                                </span>
                                <button type="button" onClick={() => setFiles([])} disabled={busy}>
                                    پاک‌کردن فهرست
                                </button>
                            </div>
                            {files.map((file, idx) => (
                                <div key={`${file.name}-${idx}`} className="selected-file">
                                    <Icon name="music" size={14} />
                                    <span dir="ltr">{file.name}</span>
                                    <em>
                                        {busy && idx === currentIndex
                                            ? `${faNumber(currentPercent)}٪`
                                            : faBytes(file.size)}
                                    </em>
                                    {!busy ? (
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setFiles((curr) => curr.filter((_, itemIdx) => itemIdx !== idx))
                                            }
                                            aria-label={`حذف ${file.name}`}
                                        >
                                            ×
                                        </button>
                                    ) : null}
                                </div>
                            ))}
                        </div>

                        {busy && currentIndex >= 0 ? (
                            <div className="audio-upload-progress" role="progressbar" aria-valuenow={currentPercent} aria-valuemin={0} aria-valuemax={100}>
                                <div className="audio-upload-progress__bar" style={{ width: `${currentPercent}%` }} />
                            </div>
                        ) : null}
                    </>
                ) : null}

                {results.length > 0 ? (
                    <div className="import-results">
                        {results.map((r, i) => (
                            <div key={`${r.name}-${i}`} className={cn('import-result', r.ok ? 'is-ok' : 'is-error')}>
                                <Icon name={r.ok ? 'check' : 'alert'} size={14} />
                                <span dir="ltr">{r.name}</span>
                                <em>{r.ok ? 'افزوده شد' : r.message}</em>
                            </div>
                        ))}
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}
