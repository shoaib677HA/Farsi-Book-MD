import { cn } from '../../lib/format';
import type { ThemeName } from '../../types';
import { Icon, type IconName } from '../icons';
import { IconButton } from '../ui/Controls';

interface TopBarProps {
    theme: ThemeName;
    workspace: 'books' | 'audio' | 'notes';
    filterCount: number;
    audioCount: number;
    notesCount?: number;
    audioPlaying: boolean;
    loading: boolean;
    searchOpen: boolean;
    hasSearchQuery: boolean;
    onSearch: () => void;
    onCycleTheme: () => void;
    onSwitchWorkspace: (mode: 'books' | 'audio' | 'notes') => void;
    onFilter: () => void;
    onSettings: () => void;
    onReport: () => void;
    onBatch: () => void;
    onBackups: () => void;
    onAssistant: () => void;
    onAdd: () => void;
    onAddAudio: () => void;
    onRefresh: () => void;
    onHome: () => void;
}

interface NavActionProps {
    icon: IconName;
    label: string;
    onClick: () => void;
    badge?: number;
    primary?: boolean;
    active?: boolean;
}

function NavAction({ icon, label, onClick, badge, primary, active }: NavActionProps) {
    return (
        <button
            type="button"
            className={cn('nav-action', primary && 'nav-action--primary', active && 'is-active')}
            onClick={onClick}
            title={label}
        >
            <Icon name={icon} size={17} />
            <span>{label}</span>
            {badge ? <em className="nav-action__badge">{badge}</em> : null}
        </button>
    );
}

export function TopBar({
    theme,
    workspace,
    filterCount,
    audioCount,
    notesCount,
    audioPlaying,
    loading,
    searchOpen,
    hasSearchQuery,
    onSearch,
    onCycleTheme,
    onSwitchWorkspace,
    onFilter,
    onSettings,
    onReport,
    onBatch,
    onBackups,
    onAssistant,
    onAdd,
    onAddAudio,
    onRefresh,
    onHome
}: TopBarProps) {
    return (
        <header className="topbar">
            <div className="topbar__inner">
                <button type="button" className="brand" onClick={onHome} aria-label="خانهٔ کتابخانه">
                    <span className="brand__mark">
                        <Icon name="books" size={21} />
                    </span>
                    <span className="brand__text">
                        کتابخانه<b>MD</b>
                        <small>خانهٔ دانایی</small>
                    </span>
                </button>

                <nav className="topbar__nav" aria-label="دسترسی سریع">
                    <NavAction
                        icon="books"
                        label="کتابخانه"
                        active={workspace === 'books'}
                        onClick={() => {
                            onSwitchWorkspace('books');
                            onHome();
                        }}
                    />
                    <NavAction
                        icon="headphones"
                        label={audioPlaying ? 'صوتی (در حال پخش)' : 'کتابخانهٔ صوتی'}
                        active={workspace === 'audio'}
                        badge={audioCount || undefined}
                        onClick={() => onSwitchWorkspace('audio')}
                    />
                    <NavAction
                        icon="quote"
                        label="یادداشت‌ها"
                        active={workspace === 'notes'}
                        badge={notesCount || undefined}
                        onClick={() => onSwitchWorkspace('notes')}
                    />
                    <NavAction icon="filter" label="فیلترها" onClick={onFilter} badge={filterCount} />
                    <NavAction icon="chart" label="گزارش" onClick={onReport} />
                    <NavAction icon="tools" label="ابزارهای گروهی" onClick={onBatch} />
                    <NavAction icon="shield" label="پشتیبان‌ها" onClick={onBackups} />
                    <NavAction icon="chat" label="دستیار هوش مصنوعی" onClick={onAssistant} primary />
                </nav>

                <div className="topbar__actions">
                    <IconButton
                        icon="search"
                        label="جست‌وجو در کتابخانه (Ctrl+K یا /)"
                        active={searchOpen || hasSearchQuery}
                        onClick={onSearch}
                        className="topbar__search-btn"
                    />
                    <IconButton
                        icon="refresh"
                        label="تازه‌سازی کتابخانه"
                        onClick={onRefresh}
                        className={cn(loading && 'is-spinning')}
                    />
                    <IconButton
                        icon={theme === 'light' ? 'sun' : theme === 'sepia' ? 'book' : 'moon'}
                        label="تغییر پوسته"
                        onClick={onCycleTheme}
                    />
                    <IconButton icon="settings" label="تنظیمات" onClick={onSettings} />
                    <button
                        type="button"
                        className="btn btn--primary btn--sm topbar__add"
                        onClick={workspace === 'audio' ? onAddAudio : onAdd}
                    >
                        <Icon name="plus" size={16} />
                        <span>{workspace === 'audio' ? 'افزودن صوتی' : 'افزودن کتاب'}</span>
                    </button>
                </div>
            </div>
        </header>
    );
}
