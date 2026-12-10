import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { DataLocationInfo } from '../../types';
import { FolderBrowserModal } from '../dialogs/FolderBrowserModal';
import { Icon } from '../icons';
import { Button, Toggle } from '../ui/Controls';
import { Modal } from '../ui/Modal';

interface DataFolderSectionProps {
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

export function DataFolderSection({ notify }: DataFolderSectionProps) {
    const [info, setInfo] = useState<DataLocationInfo | null>(null);
    const [selectedRoot, setSelectedRoot] = useState('');
    const [move, setMove] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [picking, setPicking] = useState(false);
    const [fallbackOpen, setFallbackOpen] = useState(false);
    const [pendingRestart, setPendingRestart] = useState('');

    const load = useCallback(async () => {
        try {
            const payload = await api.location();
            setInfo(payload);
            setSelectedRoot((current) => current || payload.root);
        } catch {
            /* ignore transient error */
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const handleBrowseOs = async () => {
        setPicking(true);
        try {
            const result = await api.browseFolder(
                selectedRoot || info?.root || undefined,
                'انتخاب پوشهٔ دادهٔ برنامه'
            );
            if (!result.supported) {
                setFallbackOpen(true);
                return;
            }
            if (result.cancelled || !result.path) return;
            setSelectedRoot(result.path);
            setConfirming(true);
        } catch (error) {
            notify(error instanceof Error ? error.message : 'باز کردن فایل منیجر انجام نشد.', 'error');
        } finally {
            setPicking(false);
        }
    };

    const apply = async () => {
        const target = selectedRoot.trim();
        if (!target) {
            notify('ابتدا پوشه‌ای را از فایل منیجر انتخاب کنید.', 'error');
            return;
        }
        setBusy(true);
        try {
            const result = await api.setLocation(target, move);
            setConfirming(false);
            setPendingRestart(result.root);
            notify(
                move
                    ? 'داده‌ها به پوشهٔ تازه منتقل شد. برای اعمال کامل، برنامه را ببندید و دوباره باز کنید.'
                    : 'مسیر پوشهٔ داده ذخیره شد. برای اعمال کامل، برنامه را ببندید و دوباره باز کنید.',
                'success'
            );
        } catch (error) {
            notify(error instanceof Error ? error.message : 'تغییر پوشهٔ داده انجام نشد.', 'error');
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="settings-section" aria-label="پوشهٔ دادهٔ برنامه">
            <h3 className="settings-section__title">
                <Icon name="folder" size={16} /> پوشهٔ دادهٔ برنامه
            </h3>
            <p className="settings-section__description">
                تنظیمات، تاریخچهٔ گفتگوها و پوشهٔ نسخه‌های پشتیبان در این مسیر نگهداری می‌شوند. برای جابه‌جایی کل
                داده‌های برنامه می‌توانید پوشهٔ دیگری را از فایل منیجر انتخاب کنید.
            </p>

            <div className="library-folder-card">
                <div className="library-folder-card__head">
                    <span className="library-folder-card__label">
                        <Icon name="folder" size={14} />
                        مسیر فعلی داده‌های برنامه
                    </span>
                </div>
                <p className="library-path" title={info?.root || ''}>
                    <Icon name="folder" size={14} />
                    <span dir="ltr">{info?.root || '—'}</span>
                </p>
                {selectedRoot && info?.root && selectedRoot !== info.root ? (
                    <p className="library-path" title={selectedRoot}>
                        <Icon name="check" size={14} />
                        <span dir="ltr">مقصد انتخاب‌شده: {selectedRoot}</span>
                    </p>
                ) : null}
            </div>

            <Toggle
                checked={move}
                onChange={setMove}
                label="انتقال همهٔ داده‌ها به پوشهٔ تازه"
                hint="با روشن‌بودن، تنظیمات و پوشهٔ سابقهٔ پشتیبان‌ها به پوشهٔ تازه منتقل می‌شوند. با خاموش‌بودن هیچ فایلی جابه‌جا نمی‌شود."
            />

            <div className="settings-actions">
                <Button
                    variant="primary"
                    size="sm"
                    icon="folder"
                    disabled={busy || picking}
                    onClick={() => void handleBrowseOs()}
                >
                    {picking ? 'در حال باز کردن فایل منیجر…' : 'انتخاب از فایل منیجر'}
                </Button>
                {selectedRoot && info?.root && selectedRoot !== info.root ? (
                    <Button
                        variant="soft"
                        size="sm"
                        icon="check"
                        disabled={busy}
                        onClick={() => setConfirming(true)}
                    >
                        اعمال مسیر انتخاب‌شده
                    </Button>
                ) : null}
                <Button
                    variant="soft"
                    size="sm"
                    icon="restore"
                    disabled={busy || !info || info.root === info.defaultRoot}
                    onClick={() => {
                        if (!info?.defaultRoot) return;
                        setSelectedRoot(info.defaultRoot);
                        setMove(false);
                        setPendingRestart('');
                        setConfirming(true);
                    }}
                >
                    بازگشت به پیش‌فرض
                </Button>
            </div>

            {pendingRestart ? (
                <p className="data-folder__note" role="status">
                    <Icon name="info" size={14} />
                    <span>
                        مسیر تازه ذخیره شد: <bdi dir="ltr">{pendingRestart}</bdi> — برنامه را ببندید و دوباره باز کنید.
                    </span>
                </p>
            ) : null}

            <FolderBrowserModal
                open={fallbackOpen}
                initialPath={selectedRoot || info?.root}
                title="انتخاب پوشهٔ دادهٔ برنامه"
                confirmLabel="انتخاب این پوشه"
                onSelect={(chosen) => {
                    setFallbackOpen(false);
                    setSelectedRoot(chosen);
                    setConfirming(true);
                }}
                onClose={() => setFallbackOpen(false)}
                notify={notify}
            />

            <Modal
                open={confirming}
                title="تغییر پوشهٔ داده"
                kicker="تأیید عملیات"
                icon="folder"
                size="sm"
                onClose={() => setConfirming(false)}
                footer={
                    <>
                        <Button variant="soft" size="sm" onClick={() => setConfirming(false)}>
                            انصراف
                        </Button>
                        <Button variant="primary" size="sm" icon="folder" disabled={busy} onClick={() => void apply()}>
                            {busy ? 'در حال انجام…' : 'تأیید و ذخیره'}
                        </Button>
                    </>
                }
            >
                <p className="confirm-text">
                    پوشهٔ دادهٔ برنامه به مسیر <bdi dir="ltr">{selectedRoot.trim() || '—'}</bdi> تغییر می‌کند.
                </p>
                <p className="confirm-text">
                    {move
                        ? 'تنظیمات و پوشهٔ سابقهٔ پشتیبان‌ها از جای فعلی به این پوشه منتقل می‌شوند و پوشهٔ قبلی خالی می‌ماند.'
                        : 'هیچ فایلی جابه‌جا نمی‌شود؛ پوشهٔ فعلی دست‌نخورده می‌ماند و برنامه از این به بعد همین پوشهٔ تازه را می‌خواند.'}
                </p>
                <p className="confirm-text">اعمال کامل تغییر، پس از بستن و باز کردن دوبارهٔ برنامه انجام می‌شود.</p>
            </Modal>
        </section>
    );
}
