import { useEffect, useState } from 'react';
import { rankBooksForAudio } from '../../lib/audioMatch';
import { faNumber } from '../../lib/format';
import type { AudiobookSummary, BookSummary } from '../../types';
import { Icon } from '../icons';
import { Button, Field, Rating, TagInput, TextInput } from '../ui/Controls';
import { Modal } from '../ui/Modal';

interface EditAudiobookDialogProps {
    audiobook: AudiobookSummary | null;
    textBooks: BookSummary[];
    onClose: () => void;
    onSave: (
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
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export function EditAudiobookDialog({
    audiobook,
    textBooks,
    onClose,
    onSave,
    notify
}: EditAudiobookDialogProps) {
    const [title, setTitle] = useState('');
    const [author, setAuthor] = useState('');
    const [narrator, setNarrator] = useState('');
    const [section, setSection] = useState('');
    const [tags, setTags] = useState<string[]>([]);
    const [rating, setRating] = useState(0);
    const [finished, setFinished] = useState(false);
    const [linkedBook, setLinkedBook] = useState('');
    const [notes, setNotes] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!audiobook) return;
        setTitle(audiobook.title || '');
        setAuthor(audiobook.author || '');
        setNarrator(audiobook.narrator || '');
        setSection(audiobook.section || '');
        setTags(Array.isArray(audiobook.tags) ? audiobook.tags : []);
        setRating(audiobook.rating || 0);
        setFinished(audiobook.finished === true);
        setLinkedBook(audiobook.linkedBook || '');
        setNotes(audiobook.notes || '');
    }, [audiobook]);

    const handleSave = async () => {
        if (!audiobook) return;
        if (!title.trim()) {
            notify('عنوان کتاب صوتی نمی‌تواند خالی باشد.', 'error');
            return;
        }
        setBusy(true);
        try {
            await onSave(audiobook.id, {
                title: title.trim(),
                author: author.trim(),
                narrator: narrator.trim(),
                section: section.trim(),
                tags,
                rating,
                finished,
                linkedBook,
                notes
            });
            notify('مشخصات کتاب صوتی ذخیره شد.', 'success');
            onClose();
        } catch (err) {
            notify(err instanceof Error ? err.message : 'ذخیرهٔ تغییرات انجام نشد.', 'error');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={Boolean(audiobook)}
            title="ویرایش مشخصات کتاب صوتی"
            kicker={audiobook ? (audiobook.folder || audiobook.tracks[0]?.filename || '') : ''}
            icon="edit"
            size="md"
            onClose={onClose}
            footer={
                <>
                    <Button variant="soft" size="sm" onClick={onClose} disabled={busy}>
                        انصراف
                    </Button>
                    <Button variant="primary" size="sm" icon="save" disabled={busy} onClick={() => void handleSave()}>
                        {busy ? 'در حال ذخیره…' : 'ذخیرهٔ تغییرات'}
                    </Button>
                </>
            }
        >
            <div className="edit-book">
                <div className="edit-book__grid">
                    <Field label="عنوان کتاب صوتی" className="edit-book__wide">
                        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="عنوان کتاب" />
                    </Field>
                    <Field label="نویسنده">
                        <TextInput value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="نام نویسنده" />
                    </Field>
                    <Field label="راوی / گوینده">
                        <TextInput value={narrator} onChange={(e) => setNarrator(e.target.value)} placeholder="نام راوی" />
                    </Field>
                    <Field label="موضوع / بخش">
                        <TextInput value={section} onChange={(e) => setSection(e.target.value)} placeholder="مثلاً تاریخ، رمان" />
                    </Field>
                    <div className="edit-book__rating">
                        <span className="field__label">امتیاز</span>
                        <Rating value={rating} onChange={setRating} size={22} />
                        <small>{rating ? `${rating} ستاره` : 'بدون امتیاز'}</small>
                    </div>
                </div>

                <Field label="اتصال به کتاب متنی (Markdown)" hint="در صورت اتصال، هنگام گوش‌دادن می‌توانید متن کتاب را هم هم‌زمان باز کنید و فصل‌ها با سرفصل‌ها همگام می‌شوند.">
                    {(() => {
                        const suggestions = audiobook ? rankBooksForAudio(audiobook, textBooks) : [];
                        if (!suggestions.length) return null;
                        return (
                            <div className="audio-match-picks">
                                <small>پیشنهاد هوشمند:</small>
                                {suggestions.slice(0, 3).map((item) => {
                                    const label = String(item.book.frontmatter['نام کتاب'] || item.book.filename);
                                    const selected = linkedBook === item.book.filename;
                                    return (
                                        <button
                                            key={item.book.filename}
                                            type="button"
                                            className={`audio-match-pick ${selected ? 'is-active' : ''}`}
                                            onClick={() => setLinkedBook(item.book.filename)}
                                        >
                                            <Icon name="sparkles" size={12} />
                                            {label} ({faNumber(item.score)}٪)
                                        </button>
                                    );
                                })}
                            </div>
                        );
                    })()}
                    <select className="input select" value={linkedBook} onChange={(e) => setLinkedBook(e.target.value)}>
                        <option value="">بدون اتصال به کتاب متنی</option>
                        {textBooks.map((book) => (
                            <option key={book.filename} value={book.filename}>
                                {book.frontmatter['نام کتاب'] || book.filename}
                            </option>
                        ))}
                    </select>
                </Field>

                <Field label="برچسب‌ها" hint="هر برچسب را بنویسید و Enter بزنید.">
                    <TagInput tags={tags} onChange={setTags} />
                </Field>

                <Field label="یادداشت شخصی">
                    <textarea
                        className="input textarea"
                        rows={3}
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="خلاصه یا یادداشت‌های خودتان دربارهٔ این کتاب صوتی…"
                    />
                </Field>

                <label className={`read-toggle ${finished ? 'is-on' : ''}`}>
                    <input type="checkbox" checked={finished} onChange={(e) => setFinished(e.target.checked)} />
                    <span className="read-toggle__box">{finished ? <Icon name="check" size={13} /> : null}</span>
                    <span>
                        <strong>این کتاب صوتی را کامل گوش داده‌ام</strong>
                        <small>وضعیت شنیده‌شدن در گزارش و فیلتر کتابخانه ثبت می‌شود</small>
                    </span>
                </label>
            </div>
        </Modal>
    );
}
