import { useState } from 'react';
import { api } from '../../lib/api';
import { cn, faBytes, faNumber } from '../../lib/format';
import { BILINGUAL_DISPLAY_OPTIONS, FONT_OPTIONS, THEME_OPTIONS } from '../../hooks/useSettings';
import type { BilingualSettings, EmbedImagesResult, LibraryInspectInfo, ThemeName } from '../../types';
import { FolderBrowserModal } from '../dialogs/FolderBrowserModal';
import { Icon, type IconName } from '../icons';
import { Button, Field, TextInput, Toggle } from '../ui/Controls';
import { Modal } from '../ui/Modal';
import { BilingualStyleSection } from './BilingualStyleSection';
import { DataFolderSection } from './DataFolderSection';
import { TranslationSettingsSection } from './TranslationSettingsSection';

interface SettingsPanelProps {
    theme: ThemeName;
    font: string;
    zoom: number;
    cornerRadius: number;
    bilingual: BilingualSettings;
    libraryDir: string;
    folders: string[];
    bookCount: number;
    libraryBytes: number;
    embedImages: boolean;
    onTheme: (theme: ThemeName) => void;
    onFont: (font: string) => void;
    onZoom: (zoom: number) => void;
    onCornerRadius: (value: number) => void;
    onBilingual: (value: BilingualSettings) => void;
    onResetBilingual: () => void;
    onEmbedImages: (enabled: boolean) => Promise<void>;
    onImagesEmbedded: (result: EmbedImagesResult) => Promise<void>;
    onAddBook: () => void;
    onCreateFolder: (parent: string, name: string) => Promise<unknown>;
    onLibraryFolderChanged: () => Promise<void>;
    notify: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

const SHORTCUTS: [string, string][] = [
    ['/', 'جست‌وجو در کتابخانه'],
    ['F', 'پنل فیلترها'],
    ['S', 'پنل تنظیمات'],
    ['G', 'گزارش کتابخانه'],
    ['T', 'ابزارهای گروهی'],
    ['R', 'تازه‌سازی کتابخانه'],
    ['Esc', 'بستن پنل‌ها و پنجره‌ها']
];

type SettingsTab = 'appearance' | 'library' | 'translation' | 'about';

const TABS: { id: SettingsTab; label: string; icon: IconName }[] = [
    { id: 'appearance', label: 'ظاهر و خواندن', icon: 'palette' },
    { id: 'library', label: 'کتابخانه و داده', icon: 'books' },
    { id: 'translation', label: 'ترجمه', icon: 'globe' },
    { id: 'about', label: 'درباره', icon: 'info' }
];

export function SettingsPanel({
    theme,
    font,
    zoom,
    cornerRadius,
    bilingual,
    libraryDir,
    folders,
    bookCount,
    libraryBytes,
    embedImages,
    onTheme,
    onFont,
    onZoom,
    onCornerRadius,
    onBilingual,
    onResetBilingual,
    onEmbedImages,
    onImagesEmbedded,
    onAddBook,
    onCreateFolder,
    onLibraryFolderChanged,
    notify
}: SettingsPanelProps) {
    const [tab, setTab] = useState<SettingsTab>('appearance');
    const [folderParent, setFolderParent] = useState('');
    const [folderName, setFolderName] = useState('');
    const [folderDrawerOpen, setFolderDrawerOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [embedBusy, setEmbedBusy] = useState(false);
    const [embedSummary, setEmbedSummary] = useState<string>('');
    const [pickingFolder, setPickingFolder] = useState(false);
    const [openingOs, setOpeningOs] = useState(false);
    const [fallbackBrowserOpen, setFallbackBrowserOpen] = useState(false);
    const [pendingLibraryPath, setPendingLibraryPath] = useState<string | null>(null);
    const [pendingInspect, setPendingInspect] = useState<LibraryInspectInfo | null>(null);
    const [moveBooksOnSwitch, setMoveBooksOnSwitch] = useState(false);
    const [switchBusy, setSwitchBusy] = useState(false);

    const handleBrowseLibraryFolder = async () => {
        setPickingFolder(true);
        try {
            const result = await api.browseFolder(libraryDir || undefined, 'انتخاب پوشهٔ کتابخانه');
            if (!result.supported) {
                setFallbackBrowserOpen(true);
                return;
            }
            if (result.cancelled || !result.path) return;
            if (result.path === libraryDir) {
                notify('همین پوشه در حال حاضر به‌عنوان کتابخانه فعال است.', 'info');
                return;
            }
            setPendingLibraryPath(result.path);
            setPendingInspect(result.inspect ?? null);
            setMoveBooksOnSwitch(false);
        } catch (error) {
            notify(error instanceof Error ? error.message : 'باز کردن فایل منیجر انجام نشد.', 'error');
        } finally {
            setPickingFolder(false);
        }
    };

    const handleFallbackSelect = async (selectedPath: string) => {
        setFallbackBrowserOpen(false);
        if (selectedPath === libraryDir) {
            notify('همین پوشه در حال حاضر به‌عنوان کتابخانه فعال است.', 'info');
            return;
        }
        setPendingLibraryPath(selectedPath);
        setMoveBooksOnSwitch(false);
        try {
            const listing = await api.listDirs(selectedPath);
            setPendingInspect({
                path: listing.path,
                exists: true,
                booksCount: listing.booksCount,
                foldersCount: listing.foldersCount
            });
        } catch {
            setPendingInspect(null);
        }
    };

    const handleConfirmSwitch = async () => {
        if (!pendingLibraryPath) return;
        setSwitchBusy(true);
        try {
            const res = await api.setLibraryFolder(pendingLibraryPath, moveBooksOnSwitch);
            setPendingLibraryPath(null);
            setPendingInspect(null);
            await onLibraryFolderChanged();
            notify(
                res.moved
                    ? `کتاب‌ها منتقل شدند و پوشهٔ کتابخانه روی مسیر تازه فعال شد.`
                    : `پوشهٔ کتابخانه با موفقیت تغییر کرد (${faNumber(res.booksCount)} کتاب بارگذاری شد).`,
                'success'
            );
        } catch (error) {
            notify(error instanceof Error ? error.message : 'تغییر پوشهٔ کتابخانه انجام نشد.', 'error');
        } finally {
            setSwitchBusy(false);
        }
    };

    const handleOpenInOs = async () => {
        setOpeningOs(true);
        try {
            const res = await api.openFolderInOs(libraryDir || undefined);
            if (!res.supported) {
                notify('در محیط وب بدون رابط دسکتاپ امکان باز کردن فایل منیجر نیست.', 'info');
            }
        } catch (error) {
            notify(error instanceof Error ? error.message : 'باز کردن پوشه انجام نشد.', 'error');
        } finally {
            setOpeningOs(false);
        }
    };

    const createFolder = async () => {
        if (!folderName.trim()) {
            notify('نام پوشه را وارد کنید.', 'error');
            return;
        }
        setBusy(true);
        try {
            await onCreateFolder(folderParent, folderName.trim());
            notify('پوشهٔ تازه ساخته شد.');
            setFolderName('');
        } catch (error) {
            notify(error instanceof Error ? error.message : 'ساخت پوشه انجام نشد.', 'error');
        } finally {
            setBusy(false);
        }
    };

    const toggleEmbedImages = async (next: boolean) => {
        try {
            await onEmbedImages(next);
            setEmbedSummary('');
            notify(
                next
                    ? 'امبدسازی خودکار عکس‌های لینک‌دار (Base64) روشن شد.'
                    : 'امبدسازی عکس‌ها خاموش شد؛ لینک عکس‌ها تغییر نخواهند کرد.',
                'info'
            );
        } catch (error) {
            notify(error instanceof Error ? error.message : 'ذخیرهٔ تنظیم انجام نشد.', 'error');
        }
    };

    const runLibraryImageEmbed = async () => {
        if (!embedImages) {
            notify('گزینهٔ امبدسازی عکس‌ها در تنظیمات خاموش است.', 'info');
            return;
        }
        setEmbedBusy(true);
        setEmbedSummary('');
        try {
            const result = await api.embedLibraryImages();
            await onImagesEmbedded(result);
            if (result.updatedBooks > 0) {
                const msg =
                    `در ${faNumber(result.updatedBooks)} کتاب، ${faNumber(result.embeddedImages)} عکس به‌صورت Base64 امبد شد` +
                    (result.failedImages ? ` (${faNumber(result.failedImages)} لینک قابل دریافت نبود).` : '.');
                setEmbedSummary(msg);
                notify(msg, 'success');
            } else if (result.failedImages > 0) {
                const msg = `کتاب‌ها بررسی شدند، اما دریافت ${faNumber(result.failedImages)} لینک عکس ناموفق بود.`;
                setEmbedSummary(msg);
                notify(msg, 'info');
            } else {
                const msg = 'همهٔ کتاب‌ها بررسی شدند؛ لینک عکسِ امبدنشده‌ای پیدا نشد.';
                setEmbedSummary(msg);
                notify(msg, 'info');
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : 'امبدسازی عکس‌های کتابخانه انجام نشد.';
            setEmbedSummary(msg);
            notify(msg, 'error');
        } finally {
            setEmbedBusy(false);
        }
    };

    const themeLabel = THEME_OPTIONS.find((option) => option.value === theme)?.label ?? '';

    return (
        <div className="settings-panel">
            <div className="settings-hero">
                <span className="settings-hero__icon">
                    <Icon name="sparkles" size={20} />
                </span>
                <div className="settings-hero__copy">
                    <span>مرکز شخصی‌سازی</span>
                    <strong>کتابخانه‌تان را برای خودتان بسازید</strong>
                    <p>ظاهر، کتابخانه، مترجم و داده‌ها — هر بخش جداگانه و مرتب.</p>
                </div>
                <em className="settings-hero__badge">
                    <Icon name="check" size={11} /> ذخیرهٔ خودکار
                </em>
            </div>

            <nav className="settings-tabs" role="tablist" aria-label="بخش‌های تنظیمات">
                {TABS.map((item) => (
                    <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={tab === item.id}
                        className={cn('settings-tab', tab === item.id && 'is-active')}
                        onClick={() => setTab(item.id)}
                    >
                        <Icon name={item.icon} size={15} />
                        <span>{item.label}</span>
                    </button>
                ))}
            </nav>

            <div className="settings-group" role="tabpanel" aria-label="ظاهر و خواندن" hidden={tab !== 'appearance'}>
                <section className="settings-section">
                    <h3 className="settings-section__title">
                        <Icon name="palette" size={16} /> ظاهر کتابخانه
                    </h3>

                    <div className="settings-block">
                        <div className="settings-block__row">
                            <span className="settings-block__label">پوسته</span>
                            <span className="settings-block__value">{themeLabel}</span>
                        </div>
                        <div className="theme-grid">
                            {THEME_OPTIONS.map((option) => (
                                <button
                                    key={option.value}
                                    type="button"
                                    className={cn('theme-option', theme === option.value && 'is-active')}
                                    onClick={() => onTheme(option.value)}
                                    aria-pressed={theme === option.value}
                                >
                                    <span className={`theme-option__swatch theme-option__swatch--${option.value}`} />
                                    <span className="theme-option__copy">
                                        <strong>{option.label}</strong>
                                        <small>{option.hint}</small>
                                    </span>
                                    {theme === option.value ? <Icon name="check" size={13} /> : null}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="settings-block">
                        <span className="settings-block__label">فونت برنامه</span>
                        <div className="font-options">
                            {FONT_OPTIONS.map((option) => (
                                <button
                                    key={option.value}
                                    type="button"
                                    className={cn('font-option', font === option.value && 'is-active')}
                                    style={{ fontFamily: option.stack }}
                                    onClick={() => onFont(option.value)}
                                    aria-pressed={font === option.value}
                                >
                                    {option.label}
                                </button>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="settings-section">
                    <h3 className="settings-section__title">
                        <Icon name="zoomIn" size={16} /> اندازه و چیدمان
                    </h3>

                    <div className="settings-block">
                        <div className="settings-block__row">
                            <span className="settings-block__label">بزرگ‌نمایی برنامه</span>
                            <span className="settings-block__value">{faNumber(zoom)}٪</span>
                        </div>
                        <div className="zoom-row">
                            <button type="button" onClick={() => onZoom(zoom - 5)} aria-label="کوچک‌تر">
                                <Icon name="zoomOut" size={17} />
                            </button>
                            <input
                                type="range"
                                min={80}
                                max={140}
                                step={5}
                                value={zoom}
                                onChange={(event) => onZoom(Number(event.target.value))}
                                aria-label="بزرگ‌نمایی برنامه"
                            />
                            <button type="button" onClick={() => onZoom(zoom + 5)} aria-label="بزرگ‌تر">
                                <Icon name="zoomIn" size={17} />
                            </button>
                        </div>
                    </div>

                    <div className="settings-block">
                        <div className="settings-block__row">
                            <span className="settings-block__label">گردی گوشهٔ پنل‌ها</span>
                            <span className="settings-block__value">{faNumber(cornerRadius)} پیکسل</span>
                        </div>
                        <input
                            type="range"
                            min={0}
                            max={36}
                            step={2}
                            value={cornerRadius}
                            onChange={(event) => onCornerRadius(Number(event.target.value))}
                            aria-label="گردی گوشه پنل‌ها"
                        />
                        <div className="radius-preview">پیش‌نمایش گوشه‌های پنل</div>
                    </div>

                    <div className="settings-block">
                        <div className="settings-block__row">
                            <span className="settings-block__label">نمایش کتاب‌های دوزبانه</span>
                            <button
                                type="button"
                                className="settings-inline-link"
                                onClick={() => setTab('translation')}
                            >
                                تنظیم رنگ و ظاهر ←
                            </button>
                        </div>
                        <div className="bilingual-segmented">
                            {BILINGUAL_DISPLAY_OPTIONS.map((option) => (
                                <button
                                    key={option.value}
                                    type="button"
                                    className={cn(
                                        'bilingual-segmented__btn',
                                        bilingual.display === option.value && 'is-active'
                                    )}
                                    onClick={() => onBilingual({ ...bilingual, display: option.value })}
                                    aria-pressed={bilingual.display === option.value}
                                >
                                    {option.label}
                                </button>
                            ))}
                        </div>
                    </div>
                </section>
            </div>

            <div className="settings-group" role="tabpanel" aria-label="کتابخانه و داده" hidden={tab !== 'library'}>
                <section className="settings-section library-hub" aria-label="مدیریت کتابخانه">
                    <div className="library-hub__head">
                        <div className="library-hub__title-group">
                            <span className="library-hub__icon">
                                <Icon name="books" size={18} />
                            </span>
                            <div>
                                <h3 className="library-hub__title">مدیریت کتابخانه</h3>
                                <p className="library-hub__subtitle">مسیر فعال کتاب‌ها، وضعیت مجموعه و سازمان‌دهی پوشه‌ها</p>
                            </div>
                        </div>
                        <span className="library-hub__status">
                            <span className="library-hub__status-dot" aria-hidden="true" />
                            متصل
                        </span>
                    </div>

                    <div className="library-facts">
                        <div className="library-fact-card">
                            <span className="library-fact-card__icon">
                                <Icon name="book" size={14} />
                            </span>
                            <strong>{faNumber(bookCount)}</strong>
                            <span>کتاب</span>
                        </div>
                        <div className="library-fact-card">
                            <span className="library-fact-card__icon">
                                <Icon name="folder" size={14} />
                            </span>
                            <strong>{faNumber(folders.length)}</strong>
                            <span>پوشه</span>
                        </div>
                        <div className="library-fact-card">
                            <span className="library-fact-card__icon">
                                <Icon name="layers" size={14} />
                            </span>
                            <strong>{faBytes(libraryBytes)}</strong>
                            <span>حجم کتابخانه</span>
                        </div>
                    </div>

                    <div className="library-folder-card">
                        <div className="library-folder-card__head">
                            <span className="library-folder-card__label">
                                <Icon name="folder" size={14} />
                                پوشهٔ فعال کتابخانه
                            </span>
                            <span className="library-folder-card__hint">تغییر آنی بدون نیاز به راه‌اندازی مجدد</span>
                        </div>
                        <div className="library-path" title={libraryDir}>
                            <Icon name="folder" size={14} />
                            <span dir="ltr">{libraryDir || '—'}</span>
                        </div>
                        <div className="library-folder-card__actions">
                            <Button
                                variant="primary"
                                size="sm"
                                icon="folder"
                                disabled={pickingFolder}
                                onClick={() => void handleBrowseLibraryFolder()}
                            >
                                {pickingFolder ? 'در حال باز کردن فایل منیجر…' : 'انتخاب پوشه از فایل منیجر'}
                            </Button>
                            <Button
                                variant="soft"
                                size="sm"
                                icon="external"
                                disabled={openingOs || !libraryDir}
                                onClick={() => void handleOpenInOs()}
                            >
                                {openingOs ? 'در حال باز کردن…' : 'باز کردن در فایل منیجر'}
                            </Button>
                        </div>
                    </div>

                    <div className="library-hub__actions">
                        <Button variant="soft" size="sm" icon="plus" onClick={onAddBook}>
                            افزودن کتاب
                        </Button>
                        <Button
                            variant={folderDrawerOpen ? 'primary' : 'soft'}
                            size="sm"
                            icon="folder"
                            onClick={() => setFolderDrawerOpen((open) => !open)}
                        >
                            {folderDrawerOpen ? 'بستن فرم پوشه' : 'ساخت زیرپوشهٔ تازه'}
                        </Button>
                    </div>

                    {folderDrawerOpen ? (
                        <div className="folder-create">
                            <Field label="محل ایجاد پوشه">
                                <select
                                    className="input select"
                                    value={folderParent}
                                    onChange={(event) => setFolderParent(event.target.value)}
                                >
                                    <option value="">قفسهٔ اصلی</option>
                                    {folders.map((folder) => (
                                        <option key={folder} value={folder}>
                                            {folder}
                                        </option>
                                    ))}
                                </select>
                            </Field>
                            <Field label="نام پوشهٔ جدید">
                                <TextInput
                                    value={folderName}
                                    maxLength={100}
                                    placeholder="مثلاً: تفسیر و علوم قرآنی"
                                    onChange={(event) => setFolderName(event.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter') void createFolder();
                                    }}
                                />
                            </Field>
                            <Button variant="primary" size="sm" icon="plus" disabled={busy} onClick={() => void createFolder()}>
                                ایجاد پوشه
                            </Button>
                        </div>
                    ) : null}

                    <FolderBrowserModal
                        open={fallbackBrowserOpen}
                        initialPath={libraryDir}
                        title="انتخاب پوشهٔ کتابخانه"
                        confirmLabel="انتخاب این پوشه"
                        onSelect={(selected) => void handleFallbackSelect(selected)}
                        onClose={() => setFallbackBrowserOpen(false)}
                        notify={notify}
                    />

                    <Modal
                        open={Boolean(pendingLibraryPath)}
                        title="تغییر پوشهٔ کتابخانه"
                        kicker="تأیید مسیر جدید"
                        icon="folder"
                        size="sm"
                        onClose={() => {
                            if (!switchBusy) setPendingLibraryPath(null);
                        }}
                        footer={
                            <>
                                <Button
                                    variant="soft"
                                    size="sm"
                                    disabled={switchBusy}
                                    onClick={() => setPendingLibraryPath(null)}
                                >
                                    انصراف
                                </Button>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    icon="check"
                                    disabled={switchBusy}
                                    onClick={() => void handleConfirmSwitch()}
                                >
                                    {switchBusy ? 'در حال اعمال…' : 'اعمال و بارگذاری کتابخانه'}
                                </Button>
                            </>
                        }
                    >
                        <div className="library-switch-preview">
                            <p className="confirm-text">
                                پوشهٔ کتابخانه به مسیر زیر تغییر خواهد کرد و کتاب‌های آن بلافاصله نمایش داده می‌شوند:
                            </p>
                            <div className="library-path" title={pendingLibraryPath || ''}>
                                <Icon name="folder" size={14} />
                                <span dir="ltr">{pendingLibraryPath || '—'}</span>
                            </div>
                            {pendingInspect ? (
                                <p className="library-switch-preview__stat">
                                    <Icon name="books" size={14} />
                                    <span>
                                        {pendingInspect.booksCount > 0
                                            ? `${faNumber(pendingInspect.booksCount)} کتاب Markdown در این پوشه یافت شد.`
                                            : 'این پوشه در حال حاضر کتابی ندارد.'}
                                    </span>
                                </p>
                            ) : null}
                            {bookCount > 0 && (!pendingInspect || pendingInspect.booksCount === 0) ? (
                                <Toggle
                                    checked={moveBooksOnSwitch}
                                    onChange={setMoveBooksOnSwitch}
                                    label="انتقال کتاب‌های فعلی به این پوشه"
                                    hint={`با روشن‌بودن، ${faNumber(bookCount)} کتاب فعلی به پوشهٔ جدید منتقل می‌شوند.`}
                                />
                            ) : null}
                        </div>
                    </Modal>
                </section>

                <section className="settings-section" aria-label="امبدسازی عکس‌های کتاب‌ها">
                    <h3 className="settings-section__title">
                        <Icon name="image" size={16} /> امبدسازی عکس‌های کتاب‌ها (Base64)
                    </h3>
                    <p className="settings-section__description">
                        اگر کتابی دارای لینک عکس خارجی باشد (مثل پیوندهای تصویر Markdown یا HTML) و هنوز در فایل کتاب
                        امبد نشده باشد، تصویر دانلود و به‌صورت Base64 در خود کتاب ذخیره می‌شود تا کتاب همیشه آفلاین و
                        کامل بماند.
                    </p>

                    <Toggle
                        checked={embedImages}
                        onChange={(checked) => void toggleEmbedImages(checked)}
                        label="امبدسازی عکس‌های لینک‌دار به صورت Base64"
                        hint={
                            embedImages
                                ? 'روشن: هنگام افزودن، ویرایش یا اجرای بررسی کتابخانه، لینک عکس‌ها به Base64 تبدیل و در خود کتاب امبد می‌شوند.'
                                : 'خاموش: هیچ امبدسازی انجام نمی‌شود و لینک عکس‌ها دست‌نخورده باقی می‌مانند.'
                        }
                    />

                    <div className="settings-actions">
                        <Button
                            variant="primary"
                            size="sm"
                            icon="image"
                            disabled={!embedImages || embedBusy || bookCount === 0}
                            onClick={() => void runLibraryImageEmbed()}
                        >
                            {embedBusy ? 'در حال دریافت و امبدسازی…' : 'امبدسازی عکس‌های کتاب‌های موجود'}
                        </Button>
                    </div>

                    {!embedImages ? (
                        <p className="data-folder__note" role="status">
                            <Icon name="info" size={14} />
                            <span>گزینهٔ امبدسازی خاموش است؛ برای امبدسازی کتاب‌ها ابتدا این گزینه را روشن کنید.</span>
                        </p>
                    ) : embedSummary ? (
                        <p className="data-folder__note" role="status">
                            <Icon name="check" size={14} />
                            <span>{embedSummary}</span>
                        </p>
                    ) : null}
                </section>

                <DataFolderSection notify={notify} />
            </div>

            <div className="settings-group" role="tabpanel" aria-label="ترجمه و مترجم" hidden={tab !== 'translation'}>
                <BilingualStyleSection
                    value={bilingual}
                    onChange={onBilingual}
                    onReset={onResetBilingual}
                />
                <TranslationSettingsSection notify={notify} />
            </div>

            <div className="settings-group" role="tabpanel" aria-label="درباره و میانبرها" hidden={tab !== 'about'}>
                <section className="settings-section dev-card" aria-label="دربارهٔ برنامه و توسعه‌دهنده">
                    <span className="dev-card__aurora dev-card__aurora--one" aria-hidden="true" />
                    <span className="dev-card__aurora dev-card__aurora--two" aria-hidden="true" />
                    <span className="dev-card__shine" aria-hidden="true" />

                    <div className="dev-card__head">
                        <div className="dev-avatar">
                            <span className="dev-avatar__glow" aria-hidden="true" />
                            <span className="dev-avatar__ring dev-avatar__ring--outer" aria-hidden="true" />
                            <span className="dev-avatar__ring dev-avatar__ring--inner" aria-hidden="true" />
                            <span className="dev-avatar__core">
                                <span className="dev-avatar__sheen" aria-hidden="true" />
                                <span className="dev-avatar__letter">م</span>
                            </span>
                            <span className="dev-avatar__dot dev-avatar__dot--a" aria-hidden="true" />
                            <span className="dev-avatar__dot dev-avatar__dot--b" aria-hidden="true" />
                        </div>
                        <div className="dev-identity">
                            <span className="dev-kicker">
                                <span className="dev-kicker__dot" aria-hidden="true" />
                                توسعه‌دهنده و پشتیبان فنی
                            </span>
                            <strong className="dev-name">محمد شعیب حبیبی</strong>
                            <p className="dev-role">ساخت، نگهداری و پشتیبانی فنی کتابخانهٔ فارسی MD</p>
                        </div>
                        <em className="dev-version">
                            <Icon name="sparkles" size={11} /> نسخهٔ ۲٫۰
                        </em>
                    </div>

                    <div className="dev-tags" aria-label="زمینه‌های فعالیت">
                        {['طراحی رابط کاربری', 'توسعهٔ وب', 'پشتیبانی فنی'].map((tag, index) => (
                            <span key={tag} className="dev-tag" style={{ animationDelay: `${0.16 + index * 0.08}s` }}>
                                {tag}
                            </span>
                        ))}
                    </div>

                    <div className="dev-app">
                        <span className="dev-app__icon">
                            <Icon name="books" size={15} />
                        </span>
                        <div>
                            <strong>کتابخانهٔ فارسی MD</strong>
                            <p>فضایی ساده و دلنشین برای نگهداری و مطالعهٔ کتاب‌های Markdown، آنلاین و آفلاین.</p>
                        </div>
                    </div>

                    <div className="dev-links">
                        <a
                            className="dev-link"
                            href="tel:0796146859"
                            aria-label="تماس تلفنی"
                            style={{ animationDelay: '0.26s' }}
                        >
                            <span className="dev-link__icon">
                                <Icon name="clock" size={15} />
                            </span>
                            <span className="dev-link__copy">
                                <small>تلفن</small>
                                <strong dir="ltr">0796 146 859</strong>
                            </span>
                            <span className="dev-link__arrow">
                                <Icon name="arrowLeft" size={13} />
                            </span>
                        </a>
                        <a
                            className="dev-link"
                            href="https://t.me/shoaib22011374"
                            target="_blank"
                            rel="noreferrer"
                            aria-label="تلگرام"
                            style={{ animationDelay: '0.34s' }}
                        >
                            <span className="dev-link__icon">
                                <Icon name="external" size={15} />
                            </span>
                            <span className="dev-link__copy">
                                <small>تلگرام</small>
                                <strong dir="ltr">@shoaib22011374</strong>
                            </span>
                            <span className="dev-link__arrow">
                                <Icon name="arrowLeft" size={13} />
                            </span>
                        </a>
                        <a
                            className="dev-link"
                            href="mailto:shoaibhabibi677@gmail.com"
                            aria-label="ایمیل"
                            style={{ animationDelay: '0.42s' }}
                        >
                            <span className="dev-link__icon">
                                <Icon name="link" size={15} />
                            </span>
                            <span className="dev-link__copy">
                                <small>ایمیل</small>
                                <strong dir="ltr">shoaibhabibi677@gmail.com</strong>
                            </span>
                            <span className="dev-link__arrow">
                                <Icon name="arrowLeft" size={13} />
                            </span>
                        </a>
                    </div>
                </section>

                <section className="settings-section">
                    <h3 className="settings-section__title">
                        <Icon name="bolt" size={16} /> کلیدهای میانبر
                    </h3>
                    <div className="shortcut-list">
                        {SHORTCUTS.map(([key, label]) => (
                            <div key={key} className="shortcut-row">
                                <kbd>{key}</kbd>
                                <span>{label}</span>
                            </div>
                        ))}
                    </div>
                </section>
            </div>
        </div>
    );
}
