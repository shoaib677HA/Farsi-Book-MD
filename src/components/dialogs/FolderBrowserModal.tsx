import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { cn, faNumber } from '../../lib/format';
import type { DirListingPayload } from '../../types';
import { Icon } from '../icons';
import { Button, TextInput } from '../ui/Controls';
import { Modal } from '../ui/Modal';

interface FolderBrowserModalProps {
    open: boolean;
    initialPath?: string;
    title?: string;
    confirmLabel?: string;
    onSelect: (selectedPath: string) => void;
    onClose: () => void;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export function FolderBrowserModal({
    open,
    initialPath = '',
    title = 'انتخاب پوشه از سیستم',
    confirmLabel = 'انتخاب این پوشه',
    onSelect,
    onClose,
    notify
}: FolderBrowserModalProps) {
    const [listing, setListing] = useState<DirListingPayload | null>(null);
    const [loading, setLoading] = useState(false);
    const [creating, setCreating] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');
    const [mkdirBusy, setMkdirBusy] = useState(false);

    const loadDir = useCallback(
        async (targetPath: string) => {
            setLoading(true);
            try {
                const payload = await api.listDirs(targetPath);
                setListing(payload);
            } catch (error) {
                notify(
                    error instanceof Error ? error.message : 'خواندن فهرست پوشه‌ها انجام نشد.',
                    'error'
                );
            } finally {
                setLoading(false);
            }
        },
        [notify]
    );

    useEffect(() => {
        if (!open) return;
        setCreating(false);
        setNewFolderName('');
        void loadDir(initialPath);
    }, [open, initialPath, loadDir]);

    const handleCreateFolder = async () => {
        if (!listing || !newFolderName.trim()) {
            notify('نام پوشهٔ تازه را وارد کنید.', 'error');
            return;
        }
        setMkdirBusy(true);
        try {
            const created = await api.mkdirAt(listing.path, newFolderName.trim());
            setCreating(false);
            setNewFolderName('');
            notify(`پوشهٔ «${created.name}» ساخته شد.`, 'success');
            await loadDir(created.path);
        } catch (error) {
            notify(error instanceof Error ? error.message : 'ساخت پوشه انجام نشد.', 'error');
        } finally {
            setMkdirBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            title={title}
            kicker="مرورگر پوشه‌ها"
            icon="folder"
            size="md"
            onClose={onClose}
            footer={
                <>
                    <Button variant="soft" size="sm" onClick={onClose}>
                        انصراف
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        icon="check"
                        disabled={!listing || loading}
                        onClick={() => {
                            if (listing?.path) onSelect(listing.path);
                        }}
                    >
                        {confirmLabel}
                    </Button>
                </>
            }
        >
            <div className="folder-browser">
                {listing?.roots.length ? (
                    <div className="folder-browser__roots" aria-label="مسیرهای سریع">
                        {listing.roots.map((root) => (
                            <button
                                key={root.path}
                                type="button"
                                className={cn(
                                    'folder-browser__root',
                                    listing.path === root.path && 'is-active'
                                )}
                                onClick={() => void loadDir(root.path)}
                            >
                                <Icon name="folder" size={13} />
                                <span>{root.name}</span>
                            </button>
                        ))}
                    </div>
                ) : null}

                <div className="folder-browser__bar">
                    <Button
                        variant="soft"
                        size="sm"
                        icon="arrowUp"
                        disabled={!listing?.parent || loading}
                        onClick={() => {
                            if (listing?.parent) void loadDir(listing.parent);
                        }}
                        title="رفتن به پوشهٔ بالاتر"
                    >
                        بالاتر
                    </Button>
                    <div className="folder-browser__current" title={listing?.path || ''}>
                        <span dir="ltr">{listing?.path || 'در حال بارگذاری…'}</span>
                    </div>
                    <Button
                        variant={creating ? 'primary' : 'soft'}
                        size="sm"
                        icon="plus"
                        disabled={!listing || loading}
                        onClick={() => setCreating((v) => !v)}
                        title="ساخت پوشهٔ تازه در این مسیر"
                    >
                        پوشهٔ تازه
                    </Button>
                </div>

                {creating ? (
                    <div className="folder-browser__mkdir">
                        <TextInput
                            value={newFolderName}
                            maxLength={120}
                            placeholder="نام پوشهٔ تازه (مثلاً: کتابخانه من)"
                            onChange={(event) => setNewFolderName(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter') void handleCreateFolder();
                            }}
                            autoFocus
                        />
                        <Button
                            variant="primary"
                            size="sm"
                            icon="check"
                            disabled={mkdirBusy}
                            onClick={() => void handleCreateFolder()}
                        >
                            {mkdirBusy ? 'در حال ساخت…' : 'ایجاد'}
                        </Button>
                    </div>
                ) : null}

                <div className="folder-browser__meta">
                    <span className="folder-browser__badge">
                        <Icon name="books" size={13} />
                        {listing
                            ? listing.booksCount > 0
                                ? `${faNumber(listing.booksCount)} کتاب Markdown در این پوشه`
                                : 'هنوز کتابی در این پوشه نیست'
                            : 'در حال بررسی…'}
                    </span>
                    {listing && listing.dirs.length > 0 ? (
                        <small>{faNumber(listing.dirs.length)} زیرپوشه</small>
                    ) : null}
                </div>

                <div className="folder-browser__list" role="listbox" aria-label="زیرپوشه‌ها">
                    {loading ? (
                        <div className="folder-browser__empty">در حال خواندن پوشه‌ها…</div>
                    ) : !listing || listing.dirs.length === 0 ? (
                        <div className="folder-browser__empty">
                            <Icon name="folder" size={22} />
                            <span>زیرپوشه‌ای در این مسیر وجود ندارد.</span>
                        </div>
                    ) : (
                        listing.dirs.map((dir) => (
                            <button
                                key={dir.path}
                                type="button"
                                className="folder-browser__item"
                                onClick={() => void loadDir(dir.path)}
                            >
                                <span className="folder-browser__item-icon">
                                    <Icon name="folder" size={16} />
                                </span>
                                <span className="folder-browser__item-name">{dir.name}</span>
                                <Icon name="arrowLeft" size={14} className="folder-browser__item-arrow" />
                            </button>
                        ))
                    )}
                </div>
            </div>
        </Modal>
    );
}
