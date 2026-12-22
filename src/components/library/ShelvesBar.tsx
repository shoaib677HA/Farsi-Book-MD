import { useState } from 'react';
import { cn, faNumber } from '../../lib/format';
import type { CustomShelf, HighlightColor } from '../../types';
import { Icon } from '../icons';

const SHELF_COLORS: { id: HighlightColor; label: string }[] = [
    { id: 'amber', label: 'کهربایی' },
    { id: 'emerald', label: 'سبز' },
    { id: 'sky', label: 'آبی' },
    { id: 'rose', label: 'رز' }
];

interface ShelvesBarProps {
    shelves: CustomShelf[];
    activeShelfId: string | null;
    totalBooks: number;
    onSelectShelf: (id: string | null) => void;
    onCreateShelf: (name: string, color: HighlightColor) => Promise<void>;
    onUpdateShelf: (id: string, patch: { name?: string; color?: HighlightColor }) => Promise<void>;
    onDeleteShelf: (id: string) => Promise<void>;
}

export function ShelvesBar({
    shelves,
    activeShelfId,
    totalBooks,
    onSelectShelf,
    onCreateShelf,
    onUpdateShelf,
    onDeleteShelf
}: ShelvesBarProps) {
    const [creating, setCreating] = useState(false);
    const [newName, setNewName] = useState('');
    const [newColor, setNewColor] = useState<HighlightColor>('amber');
    const [busy, setBusy] = useState(false);

    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameDraft, setRenameDraft] = useState('');
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

    const activeShelf = shelves.find((item) => item.id === activeShelfId) ?? null;

    const handleCreate = async () => {
        const trimmed = newName.trim();
        if (!trimmed || busy) return;
        setBusy(true);
        try {
            await onCreateShelf(trimmed, newColor);
            setNewName('');
            setCreating(false);
        } finally {
            setBusy(false);
        }
    };

    const handleRename = async () => {
        if (!renamingId || !renameDraft.trim() || busy) return;
        setBusy(true);
        try {
            await onUpdateShelf(renamingId, { name: renameDraft.trim() });
            setRenamingId(null);
            setRenameDraft('');
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = async (id: string) => {
        if (busy) return;
        setBusy(true);
        try {
            await onDeleteShelf(id);
            setConfirmDeleteId(null);
            if (activeShelfId === id) onSelectShelf(null);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="shelves-bar" role="region" aria-label="قفسه‌های سفارشی">
            <div className="shelves-bar__list">
                <button
                    type="button"
                    className={cn('shelf-tab', activeShelfId === null && 'is-active')}
                    onClick={() => onSelectShelf(null)}
                >
                    <Icon name="books" size={14} />
                    <span>همهٔ کتاب‌ها</span>
                    <small>{faNumber(totalBooks)}</small>
                </button>

                {shelves.map((shelf) => (
                    <button
                        key={shelf.id}
                        type="button"
                        className={cn('shelf-tab', activeShelfId === shelf.id && 'is-active')}
                        onClick={() => onSelectShelf(activeShelfId === shelf.id ? null : shelf.id)}
                    >
                        <span className={cn('shelf-dot', `shelf-dot--${shelf.color}`)} aria-hidden="true" />
                        <span>{shelf.name}</span>
                        <small>{faNumber(shelf.books.length)}</small>
                    </button>
                ))}

                {!creating ? (
                    <button
                        type="button"
                        className="shelf-tab shelf-tab--add"
                        onClick={() => setCreating(true)}
                    >
                        <Icon name="plus" size={14} />
                        <span>قفسهٔ جدید</span>
                    </button>
                ) : null}
            </div>

            {creating ? (
                <div className="shelves-bar__form">
                    <input
                        type="text"
                        className="input input--compact"
                        placeholder="نام قفسه (مثلاً: مطالعهٔ این ماه)"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleCreate();
                            if (e.key === 'Escape') setCreating(false);
                        }}
                        autoFocus
                    />
                    <div className="shelf-color-picker" role="group" aria-label="رنگ قفسه">
                        {SHELF_COLORS.map((c) => (
                            <button
                                key={c.id}
                                type="button"
                                className={cn('shelf-color-swatch', `shelf-dot--${c.id}`, newColor === c.id && 'is-selected')}
                                onClick={() => setNewColor(c.id)}
                                title={c.label}
                                aria-label={c.label}
                            />
                        ))}
                    </div>
                    <button
                        type="button"
                        className="shelf-inline-btn shelf-inline-btn--primary"
                        onClick={() => void handleCreate()}
                        disabled={busy || !newName.trim()}
                    >
                        ایجاد
                    </button>
                    <button
                        type="button"
                        className="shelf-inline-btn"
                        onClick={() => {
                            setCreating(false);
                            setNewName('');
                        }}
                    >
                        انصراف
                    </button>
                </div>
            ) : activeShelf ? (
                <div className="shelves-bar__active-actions">
                    {renamingId === activeShelf.id ? (
                        <>
                            <input
                                type="text"
                                className="input input--compact"
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') void handleRename();
                                    if (e.key === 'Escape') setRenamingId(null);
                                }}
                                autoFocus
                            />
                            <button
                                type="button"
                                className="shelf-inline-btn shelf-inline-btn--primary"
                                onClick={() => void handleRename()}
                                disabled={busy || !renameDraft.trim()}
                            >
                                ذخیره
                            </button>
                            <button type="button" className="shelf-inline-btn" onClick={() => setRenamingId(null)}>
                                لغو
                            </button>
                        </>
                    ) : confirmDeleteId === activeShelf.id ? (
                        <>
                            <span className="shelves-bar__confirm-text">حذف قفسهٔ «{activeShelf.name}»؟</span>
                            <button
                                type="button"
                                className="shelf-inline-btn shelf-inline-btn--danger"
                                onClick={() => void handleDelete(activeShelf.id)}
                                disabled={busy}
                            >
                                بله، حذف شود
                            </button>
                            <button type="button" className="shelf-inline-btn" onClick={() => setConfirmDeleteId(null)}>
                                انصراف
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                type="button"
                                className="shelf-inline-btn"
                                onClick={() => {
                                    setRenamingId(activeShelf.id);
                                    setRenameDraft(activeShelf.name);
                                }}
                            >
                                <Icon name="edit" size={13} /> تغییر نام
                            </button>
                            <button
                                type="button"
                                className="shelf-inline-btn shelf-inline-btn--danger-ghost"
                                onClick={() => setConfirmDeleteId(activeShelf.id)}
                            >
                                <Icon name="trash" size={13} /> حذف قفسه
                            </button>
                        </>
                    )}
                </div>
            ) : null}
        </div>
    );
}
