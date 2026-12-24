import { useMemo, useRef, useState } from 'react';
import { renderRawPageHtml, splitRawBookPages } from '../../lib/markdown';
import { faNumber } from '../../lib/format';
import { Icon } from '../icons';
import { Button, IconButton } from '../ui/Controls';

interface ReaderInlineEditorProps {
    initialContent: string;
    saving: boolean;
    onSave: (nextContent: string) => Promise<void>;
    onClose: () => void;
}

export function ReaderInlineEditor({
    initialContent,
    saving,
    onSave,
    onClose
}: ReaderInlineEditorProps) {
    const [draft, setDraft] = useState(initialContent);
    const [showPreview, setShowPreview] = useState(true);
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    const dirty = draft !== initialContent;
    const previewPages = useMemo(() => {
        if (!showPreview) return [];
        return splitRawBookPages(draft)
            .slice(0, 6)
            .map((page) => ({ index: page.index, html: renderRawPageHtml(page) }));
    }, [draft, showPreview]);

    const insertSnippet = (before: string, after = '', placeholder = '') => {
        const el = textareaRef.current;
        if (!el) return;
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const selected = draft.slice(start, end) || placeholder;
        const next = draft.slice(0, start) + before + selected + after + draft.slice(end);
        setDraft(next);
        requestAnimationFrame(() => {
            el.focus();
            el.setSelectionRange(start + before.length, start + before.length + selected.length);
        });
    };

    const handleSave = async () => {
        if (saving || !dirty) return;
        await onSave(draft);
    };

    return (
        <div className="reader-inline-editor" role="region" aria-label="ویرایشگر سریع متن کتاب">
            <div className="reader-inline-editor__bar">
                <div className="reader-inline-editor__tools">
                    <span className="reader-inline-editor__badge">
                        <Icon name="edit" size={13} />
                        ویرایش سریع Markdown
                        {dirty ? <em className="reader-inline-editor__dot" title="تغییرات ذخیره‌نشده" /> : null}
                    </span>
                    <button type="button" className="editor-tool-btn" onClick={() => insertSnippet('## ', '', 'عنوان بخش')} title="سرفصل">
                        H2
                    </button>
                    <button type="button" className="editor-tool-btn" onClick={() => insertSnippet('**', '**', 'متن برجسته')} title="درشت">
                        B
                    </button>
                    <button type="button" className="editor-tool-btn" onClick={() => insertSnippet('> ', '', 'نقل‌قول')} title="نقل‌قول">
                        «»
                    </button>
                    <button type="button" className="editor-tool-btn" onClick={() => insertSnippet('[^', ']', '1')} title="پاورقی">
                        پاورقی
                    </button>
                    <button type="button" className="editor-tool-btn" onClick={() => insertSnippet('\n\n---\n\n')} title="صفحهٔ جدید">
                        صفحه
                    </button>
                </div>
                <div className="reader-inline-editor__actions">
                    <Button
                        variant={showPreview ? 'soft' : 'ghost'}
                        size="sm"
                        icon="eye"
                        onClick={() => setShowPreview((v) => !v)}
                    >
                        {showPreview ? 'بستن پیش‌نمایش' : 'پیش‌نمایش زنده'}
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        icon="save"
                        disabled={saving || !dirty}
                        onClick={() => void handleSave()}
                    >
                        {saving ? 'در حال ذخیره…' : 'ذخیره (Ctrl+S)'}
                    </Button>
                    <IconButton icon="close" size={16} label="خروج از ویرایشگر" onClick={onClose} />
                </div>
            </div>

            <div className={`reader-inline-editor__panes${showPreview ? ' is-split' : ''}`}>
                <textarea
                    ref={textareaRef}
                    className="reader-inline-editor__textarea"
                    value={draft}
                    dir="auto"
                    spellCheck={false}
                    aria-label="ویرایش مستقیم متن کتاب"
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                            e.preventDefault();
                            void handleSave();
                        }
                    }}
                />
                {showPreview ? (
                    <div className="reader-inline-editor__preview">
                        <div className="reader-inline-editor__preview-head">
                            پیش‌نمایش زنده ({faNumber(previewPages.length)} صفحهٔ نخست)
                        </div>
                        {previewPages.map((page) => (
                            <article key={page.index} className="book-page reader-inline-editor__preview-page">
                                <div className="book-page__body" dangerouslySetInnerHTML={{ __html: page.html }} />
                            </article>
                        ))}
                    </div>
                ) : null}
            </div>
        </div>
    );
}
