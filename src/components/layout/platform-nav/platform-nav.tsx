import { useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useLocation, useNavigate } from 'react-router-dom';
import { useStore } from '@/hooks/useStore';
import { useDevice } from '@deriv-com/ui';
import './platform-nav.scss';

const NAV_COLLAPSED_KEY = 'davies-nav-collapsed';

type TNavItem = {
    id: string;
    label: string;
    tab?: number;
    path?: string;
    action?: 'appearance';
    icon: React.ReactNode;
};

type TNavGroup = {
    label: string;
    items: TNavItem[];
};

const Icon = ({ children }: { children: React.ReactNode }) => (
    <svg viewBox='0 0 24 24' width='20' height='20' aria-hidden='true' focusable='false' fill='none'>
        {children}
    </svg>
);

const DashboardIcon = (
    <Icon>
        <rect x='3' y='3' width='8' height='8' rx='2' stroke='currentColor' strokeWidth='1.8' />
        <rect x='13' y='3' width='8' height='5' rx='2' stroke='currentColor' strokeWidth='1.8' />
        <rect x='13' y='10' width='8' height='11' rx='2' stroke='currentColor' strokeWidth='1.8' />
        <rect x='3' y='13' width='8' height='8' rx='2' stroke='currentColor' strokeWidth='1.8' />
    </Icon>
);

const BuilderIcon = (
    <Icon>
        <path
            d='M10 4h4v3.2a2 2 0 1 0 3.8 1.2H21v4h-3.2a2 2 0 1 0-1.2 3.8V20h-4v-3.8A2 2 0 1 0 8.8 16H5v-4h3.8A2 2 0 1 0 10 7.2V4Z'
            stroke='currentColor'
            strokeWidth='1.6'
            strokeLinejoin='round'
        />
    </Icon>
);

const BotsIcon = (
    <Icon>
        <rect x='4' y='7' width='16' height='12' rx='3' stroke='currentColor' strokeWidth='1.7' />
        <path d='M12 3v4M9 13h.01M15 13h.01M9 16.5h6' stroke='currentColor' strokeWidth='1.7' strokeLinecap='round' />
    </Icon>
);

const HedgeIcon = (
    <Icon>
        <path d='M12 4v16M5 8h14M5 16h14' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' />
        <path d='m8.5 5.5-2.5 2.5 2.5 2.5M15.5 13.5l2.5 2.5-2.5 2.5' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round' />
    </Icon>
);

const SpeedIcon = (
    <Icon>
        <path d='M4 13a8 8 0 0 1 16 0' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' />
        <path d='m12 13 3.6-3.6' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' />
        <path d='M6 17h2M11 17h2M16 17h2' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' />
    </Icon>
);

const AdaptiveIcon = (
    <Icon>
        <path d='M12 3.5 4.5 7.5v5c0 4.3 3.1 7 7.5 8 4.4-1 7.5-3.7 7.5-8v-5L12 3.5Z' stroke='currentColor' strokeWidth='1.7' strokeLinejoin='round' />
        <path d='M8.6 12.2 11 14.6l4.4-4.6' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round' />
    </Icon>
);

const ScanIcon = (
    <Icon>
        <circle cx='11' cy='11' r='6.2' stroke='currentColor' strokeWidth='1.8' />
        <path d='m20 20-3.6-3.6M8 11h6M11 8v6' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' />
    </Icon>
);

const ChartIcon = (
    <Icon>
        <path d='M4 19V5M4 19h16' stroke='currentColor' strokeWidth='1.7' strokeLinecap='round' />
        <path d='m7 14 3.5-4 3 2.5L18 7' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round' />
    </Icon>
);

const ToolsIcon = (
    <Icon>
        <rect x='5' y='3' width='14' height='18' rx='2.5' stroke='currentColor' strokeWidth='1.7' />
        <path d='M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01' stroke='currentColor' strokeWidth='1.7' strokeLinecap='round' />
    </Icon>
);

const JournalIcon = (
    <Icon>
        <path d='M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z' stroke='currentColor' strokeWidth='1.7' strokeLinejoin='round' />
        <path d='M8.5 8h7M8.5 12h7M8.5 16h4' stroke='currentColor' strokeWidth='1.7' strokeLinecap='round' />
    </Icon>
);

const GuideIcon = (
    <Icon>
        <path d='M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5V5.5Z' stroke='currentColor' strokeWidth='1.7' strokeLinejoin='round' />
        <path d='M8 7h8M8 11h6' stroke='currentColor' strokeWidth='1.7' strokeLinecap='round' />
    </Icon>
);

const ChatIcon = (
    <Icon>
        <path
            d='M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7A2.5 2.5 0 0 1 17.5 16H11l-4.5 3.2V16H6.5A2.5 2.5 0 0 1 4 13.5v-7Z'
            stroke='currentColor'
            strokeWidth='1.7'
            strokeLinejoin='round'
        />
        <path d='M8 9h8M8 12h5' stroke='currentColor' strokeWidth='1.7' strokeLinecap='round' />
    </Icon>
);

const SettingsIcon = (
    <Icon>
        <circle cx='12' cy='12' r='3.2' stroke='currentColor' strokeWidth='1.7' />
        <path
            d='M19 12a7 7 0 0 0-.1-1.1l2-1.5-2-3.4-2.3.8a7 7 0 0 0-1.9-1.1L14.3 3h-4.6l-.4 2.7A7 7 0 0 0 7.4 6.8L5.1 6l-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .7.1 1.1l-2 1.5 2 3.4 2.3-.8a7 7 0 0 0 1.9 1.1l.4 2.7h4.6l.4-2.7a7 7 0 0 0 1.9-1.1l2.3.8 2-3.4-2-1.5c.1-.4.1-.7.1-1.1Z'
            stroke='currentColor'
            strokeWidth='1.5'
            strokeLinejoin='round'
        />
    </Icon>
);

const PLATFORM_NAV: TNavGroup[] = [
    {
        label: 'Trading',
        items: [
            { id: 'dashboard', label: 'Dashboard', tab: 0, icon: DashboardIcon },
            { id: 'bot-builder', label: 'Bot Builder', tab: 1, icon: BuilderIcon },
            { id: 'trading-bots', label: 'Trading Bots', tab: 4, icon: BotsIcon },
            { id: 'auto-hedger', label: 'Auto Hedger', path: '/auto-hedger', icon: HedgeIcon },
            { id: 'speed-bot', label: 'Speed Bot', path: '/speed-bot', icon: SpeedIcon },
            { id: 'adaptive-hedge-ai', label: 'Adaptive Hedge AI', path: '/adaptive-hedge-ai', icon: AdaptiveIcon },
        ],
    },
    {
        label: 'Intelligence',
        items: [
            { id: 'analysis-tool', label: 'Analysis Tool', tab: 5, icon: ScanIcon },
            { id: 'trading-tools', label: 'Trading Tools', tab: 6, icon: ToolsIcon },
        ],
    },
    {
        label: 'Performance',
        items: [
            { id: 'charts', label: 'Charts', tab: 2, icon: ChartIcon },
            { id: 'journal', label: 'Trading Journal', tab: 7, icon: JournalIcon },
        ],
    },
    {
        label: 'Resources',
        items: [
            { id: 'tutorials', label: 'Tutorials', tab: 3, icon: GuideIcon },
            { id: 'chats', label: 'Chats', tab: 8, icon: ChatIcon },
            { id: 'settings', label: 'Settings', action: 'appearance', icon: SettingsIcon },
        ],
    },
];

const readCollapsed = () => {
    try {
        return window.localStorage.getItem(NAV_COLLAPSED_KEY) === 'true';
    } catch {
        return false;
    }
};

// Same order as the tab hash list in src/pages/main/main.tsx.
const TAB_HASHES = [
    'dashboard',
    'bot_builder',
    'chart',
    'tutorial',
    'free_bots',
    'analysis_tool',
    'trading_tools',
    'journal',
    'chats',
];

const CollapseIcon = ({ collapsed }: { collapsed: boolean }) => (
    <svg viewBox='0 0 24 24' width='18' height='18' aria-hidden='true' focusable='false' fill='none'>
        <path
            d='M14.5 7 9.5 12l5 5'
            stroke='currentColor'
            strokeWidth='2'
            strokeLinecap='round'
            strokeLinejoin='round'
            transform={collapsed ? 'rotate(180 12 12)' : undefined}
        />
        <path d='M18.5 7 13.5 12l5 5' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' opacity='0.45' transform={collapsed ? 'rotate(180 12 12)' : undefined} />
    </svg>
);

const BrandMark = () => (
    <span className='platform-nav__brand-mark' aria-hidden='true'>
        <svg viewBox='0 0 24 24' width='20' height='20' fill='none'>
            <path d='M4 18V9l5 4 3-7 3 7 5-4v9' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' />
        </svg>
    </span>
);

const PlatformNav = observer(() => {
    // Layout renders before the store provider is ready on a cold start.
    const dashboard = useStore()?.dashboard;
    const navigate = useNavigate();
    const location = useLocation();
    const { isDesktop } = useDevice();
    const [is_collapsed, setIsCollapsed] = useState(readCollapsed);
    const [is_drawer_open, setIsDrawerOpen] = useState(false);

    useEffect(() => {
        try {
            window.localStorage.setItem(NAV_COLLAPSED_KEY, String(is_collapsed));
        } catch {
            // Storage can be blocked.
        }
    }, [is_collapsed]);

    useEffect(() => {
        if (!is_drawer_open) return;
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setIsDrawerOpen(false);
        };
        document.addEventListener('keydown', on_key);
        return () => {
            document.body.style.overflow = previous;
            document.removeEventListener('keydown', on_key);
        };
    }, [is_drawer_open]);

    const openItem = (item: TNavItem) => {
        if (item.action === 'appearance') {
            window.dispatchEvent(new CustomEvent('davies:open-appearance'));
        } else if (item.path) {
            navigate(item.path);
        } else if (typeof item.tab === 'number') {
            if (location.pathname !== '/') {
                // Open the right tab directly. Navigating to '/' without the
                // hash made the app reset to the Dashboard tab on mount.
                const hash = TAB_HASHES[item.tab];
                navigate(hash ? `/#${hash}` : '/');
            }
            dashboard?.setActiveTab(item.tab);
        }
        setIsDrawerOpen(false);
    };

    const on_dashboard = location.pathname === '/' || location.pathname === '';
    const renderItems = () =>
        PLATFORM_NAV.map(group => (
            <div className='platform-nav__group' key={group.label}>
                <div className='platform-nav__group-label'>{group.label}</div>
                {group.items.map(item => {
                    const is_active = item.path
                        ? location.pathname === item.path
                        : on_dashboard && typeof item.tab === 'number' && dashboard?.active_tab === item.tab;
                    return (
                        <button
                            key={item.id}
                            type='button'
                            className={`platform-nav__item ${is_active ? 'is-active' : ''}`}
                            aria-current={is_active ? 'page' : undefined}
                            aria-label={item.label}
                            title={is_collapsed ? item.label : undefined}
                            onClick={() => openItem(item)}
                        >
                            <span className='platform-nav__icon'>{item.icon}</span>
                            <span className='platform-nav__label'>{item.label}</span>
                            {is_active && <span className='platform-nav__active-dot' aria-hidden='true' />}
                        </button>
                    );
                })}
            </div>
        ));

    if (!isDesktop) {
        return (
            <>
                {!is_drawer_open && (
                    <button
                        type='button'
                        className='platform-nav__mobile-trigger'
                        aria-label='Open platform menu'
                        aria-expanded={is_drawer_open}
                        onClick={() => setIsDrawerOpen(true)}
                    >
                        <svg viewBox='0 0 24 24' width='20' height='20' aria-hidden='true' fill='none'>
                            <path d='M4 7h16M4 12h16M4 17h10' stroke='currentColor' strokeWidth='2' strokeLinecap='round' />
                        </svg>
                    </button>
                )}
                {is_drawer_open && (
                    <div
                        className='platform-nav__overlay'
                        onMouseDown={event => event.target === event.currentTarget && setIsDrawerOpen(false)}
                    >
                        <aside className='platform-nav__drawer' role='dialog' aria-modal='true' aria-label='Platform sections'>
                            <div className='platform-nav__drawer-head'>
                                <span className='platform-nav__brand'>
                                    <BrandMark />
                                    <span className='platform-nav__brand-text'>
                                        <strong>DAVIES</strong>
                                        <small>Trading Hub</small>
                                    </span>
                                </span>
                                <button
                                    type='button'
                                    className='platform-nav__close'
                                    aria-label='Close platform menu'
                                    onClick={() => setIsDrawerOpen(false)}
                                >
                                    <svg viewBox='0 0 24 24' width='16' height='16' aria-hidden='true' fill='none'>
                                        <path d='m6 6 12 12M18 6 6 18' stroke='currentColor' strokeWidth='2' strokeLinecap='round' />
                                    </svg>
                                </button>
                            </div>
                            <div className='platform-nav__items'>{renderItems()}</div>
                        </aside>
                    </div>
                )}
            </>
        );
    }

    return (
        <nav className={`platform-nav ${is_collapsed ? 'is-collapsed' : ''}`} aria-label='Platform sections'>
            <div className='platform-nav__head'>
                <span className='platform-nav__brand'>
                    <BrandMark />
                    <span className='platform-nav__brand-text'>
                        <strong>DAVIES</strong>
                        <small>Trading Hub</small>
                    </span>
                </span>
                <button
                    type='button'
                    className='platform-nav__collapse'
                    aria-label={is_collapsed ? 'Expand navigation' : 'Collapse navigation'}
                    aria-expanded={!is_collapsed}
                    title={is_collapsed ? 'Expand navigation' : 'Collapse navigation'}
                    onClick={() => setIsCollapsed(value => !value)}
                >
                    <CollapseIcon collapsed={is_collapsed} />
                </button>
            </div>
            <div className='platform-nav__items'>{renderItems()}</div>
            <div className='platform-nav__foot'>
                <span className='platform-nav__foot-dot' />
                <span>Deriv automated trading</span>
            </div>
        </nav>
    );
});

export default PlatformNav;
