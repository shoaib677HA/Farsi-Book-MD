import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { faNumber } from '../../lib/format';
import type { DataLocationInfo, LibraryInspectInfo } from '../../types';
import { Icon } from '../icons';
import { Button, Toggle } from '../ui/Controls';
import { Modal } from '../ui/Modal';
import { FolderBrowserModal } from './FolderBrowserModal';

interface LibraryOnboardingModalProps {
    open: boolean;
    locationInfo: DataLocationInfo | null;
    currentBooksCount: number;
    onCompleted: (result: { switched: boolean; libraryDir: string }) => Promise<void>;
    onDismiss: () => void;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export function LibraryOnboardingModal({
    open,
    locationInfo,
    currentBooksCount,
    onCompleted,
    onDismiss,
    notify
}: LibraryOnboardingModalProps) {
    const [pickedPath, setPickedPath] = useState<string>('');
    const [inspect, setInspect] = useState<LibraryInspectInfo | null>(null);
    const [moveExisting, setMoveExisting] = useState(false);
    const [picking, setPicking] = useState(false);
    const [saving, setSaving] = useState(false);
    const [fallbackOpen, setFallbackOpen] = useState(false);

    useEffect(() => {
        if (!open) return;
        setPickedPath('');
        setInspect(null);
        setMoveExisting(false);
    }, [open]);

    const activePreviewPath = pickedPath || locationInfo?.libraryDir || '';
    const isCustomChoice = Boolean(
        pickedPath && locationInfo?.libraryDir && pickedPath !== locationInfo.libraryDir
    );

    const handleBrowseOs = async () => {
        setPicking(true);
        try {
            const result = await api.browseFolder(
                activePreviewPath || undefined,
                'انتخاب پوشهٔ کتابخانه'
            );
            if (!result.supported) {
                setFallbackOpen(true);
                return;
            }
            if (result.cancelled || !result.path) return;
            setPickedPath(result.path);
            setInspect(result.inspect ?? null);
            setMoveExisting(false);
        } catch (error) {
            notify(
                error instanceof Error ? error.message : 'باز کردن فایل منیجر انجام نشد.',
                'error'
            );
        } finally {
            setPicking(false);
        }
    };

    const handleUseChosen = async () => {
        if (!pickedPath) return;
        setSaving(true);
        try {
            const res = await api.setLibraryFolder(pickedPath, moveExisting);
            await onCompleted({ switched: true, libraryDir: res.libraryDir });
            notify(
                res.booksCount > 0
                    ? `کتابخانه روی پوشهٔ جدید تنظیم شد (${faNumber(res.booksCount)} کتاب آماده است).`
                    : 'پوشهٔ کتابخانه با موفقیت انتخاب و ذخیره شد.',
                'success'
            );
        } catch (error) {
            notify(
                error instanceof Error ? error.message : 'ثبت پوشهٔ کتابخانه انجام نشد.',
                'error'
            );
        } finally {
            setSaving(false);
        }
    };

    const handleConfirmDefault = async () => {
        setSaving(true);
        try {
            const res = await api.confirmLibraryLocation();
            await onCompleted({ switched: false, libraryDir: res.libraryDir });
            notify('پوشهٔ پیش‌فرض برای کتابخانه تأیید شد.', 'success');
        } catch (error) {
            notify(
                error instanceof Error ? error.message : 'ثبت پوشهٔ پیش‌فرض انجام نشد.',
                'error'
            );
        } finally {
            setSaving(false);
        }
    };

    const handleFallbackSelect = async (selectedPath: string) => {
        setFallbackOpen(false);
        setPickedPath(selectedPath);
        try {
            const listing = await api.listDirs(selectedPath);
            setInspect({
                path: listing.path,
                exists: true,
                booksCount: listing.booksCount,
                foldersCount: listing.foldersCount
            });
        } catch {
            setInspect(null);
        }
    };

    return (
        <>
            <Modal
                open={open}
                title="پوشهٔ کتابخانهٔ خود را انتخاب کنید"
                kicker="راه‌اندازی نخستین اجرا"
                icon="books"
                size="md"
                onClose={onDismiss}
                footer={
                    <>
                        <Button
                            variant="soft"
                            size="sm"
                            disabled={saving || picking}
                            onClick={() => void handleConfirmDefault()}
                        >
                            استفاده از پوشهٔ پیش‌فرض
                        </Button>
                        {isCustomChoice ? (
                            <Button
                                variant="primary"
                                size="sm"
                                icon="check"
                                disabled={saving || picking}
                                onClick={() => void handleUseChosen()}
                            >
                                {saving ? 'در حال ذخیره‌سازی…' : 'تأیید و شروع با این پوشه'}
                            </Button>
                        ) : (
                            <Button
                                variant="primary"
                                size="sm"
                                icon="folder"
                                disabled={saving || picking}
                                onClick={() => void handleBrowseOs()}
                            >
                                {picking ? 'در حال باز کردن فایل منیجر…' : 'انتخاب از فایل منیجر'}
                            </Button>
                        )}
                    </>
                }
            >
                <div className="onboarding-modal">
                    <div className="onboarding-modal__hero">
                        <span className="onboarding-modal__badge">
                            <Icon name="sparkles" size={14} />
                            آماده‌سازی کتابخانه
                        </span>
                        <p className="onboarding-modal__lead">
                            برای شروع، پوشه‌ای را که کتاب‌های Markdown شما در آن نگهداری می‌شوند (یا
                            می‌خواهید کتاب‌های جدید در آن ذخیره شوند) از فایل منیجر سیستم انتخاب کنید.
                            این تنظیم همیشه در بخش تنظیمات قابل تغییر است.
                        </p>
                    </div>

                    <div className="onboarding-modal__card">
                        <div className="onboarding-modal__card-head">
                            <span className="onboarding-modal__card-label">
                                <Icon name="folder" size={15} />
                                {isCustomChoice ? 'پوشهٔ انتخاب‌شده' : 'پوشهٔ پیش‌فرض فعلی'}
                            </span>
                            {isCustomChoice && inspect ? (
                                <span className="onboarding-modal__pill">
                                    <Icon name="books" size={12} />
                                    {inspect.booksCount > 0
                                        ? `${faNumber(inspect.booksCount)} کتاب شناسایی شد`
                                        : 'پوشهٔ خالی'}
                                </span>
                            ) : (
                                <span className="onboarding-modal__pill">
                                    <Icon name="books" size={12} />
                                    {faNumber(currentBooksCount)} کتاب آماده
                                </span>
                            )}
                        </div>

                        <div className="onboarding-modal__path" title={activePreviewPath}>
                            <span dir="ltr">{activePreviewPath || '—'}</span>
                        </div>

                        <div className="onboarding-modal__card-actions">
                            <Button
                                variant={isCustomChoice ? 'soft' : 'primary'}
                                size="sm"
                                icon="folder"
                                disabled={picking || saving}
                                onClick={() => void handleBrowseOs()}
                            >
                                {picking
                                    ? 'منتظر انتخاب پوشه در فایل منیجر…'
                                    : isCustomChoice
                                      ? 'انتخاب پوشهٔ دیگر از فایل منیجر'
                                      : 'باز کردن فایل منیجر سیستم'}
                            </Button>
                        </div>
                    </div>

                    {isCustomChoice && currentBooksCount > 0 && (!inspect || inspect.booksCount === 0) ? (
                        <Toggle
                            checked={moveExisting}
                            onChange={setMoveExisting}
                            label="انتقال کتاب‌های فعلی به پوشهٔ انتخاب‌شده"
                            hint={`با روشن‌بودن، ${faNumber(currentBooksCount)} کتاب موجود در پوشهٔ فعلی به این پوشه منتقل می‌شوند.`}
                        />
                    ) : null}
                </div>
            </Modal>

            <FolderBrowserModal
                open={fallbackOpen}
                initialPath={activePreviewPath}
                title="انتخاب پوشهٔ کتابخانه"
                confirmLabel="انتخاب این پوشه"
                onSelect={(selected) => void handleFallbackSelect(selected)}
                onClose={() => setFallbackOpen(false)}
                notify={notify}
            />
        </>
    );
}
