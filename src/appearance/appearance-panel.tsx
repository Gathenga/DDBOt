import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '@/hooks/useStore';
import { DISPLAY_CURRENCIES, DISPLAY_CURRENCY_LABELS, setDisplayCurrency, useDisplayCurrency } from '@/utils/display-currency';
import { getOAuthConfig } from '@/utils/oauth-config';
import { getSoundSettings, playTradeSound, playUiSound, setSoundSettings, TSoundSettings } from '@/utils/trade-sounds';
import { AccentName, InterfaceMode, THEME_META, ThemeMode, ThemeName, THEMES } from './appearance-store';
import useAppearance from './use-appearance';
import './appearance.scss';

const THEME_OPTIONS: { id: ThemeName; name: string; description: string }[] = THEMES.map(id => ({
    id,
    ...THEME_META[id],
}));

const THEME_PREVIEW: Record<ThemeName, { accent: string; accent2: string; dark: string; light: string }> = {
    rubellite: { accent: '#f0507a', accent2: '#ff9db5', dark: '#12060b', light: '#fdf4f6' },
    amethyst: { accent: '#a855f7', accent2: '#22d3ee', dark: '#0d0715', light: '#f8f4fd' },
    arctic: { accent: '#22d3ee', accent2: '#2dd4bf', dark: '#04121f', light: '#f2faff' },
    emerald: { accent: '#22e39a', accent2: '#6ee7b7', dark: '#04130d', light: '#f0fbf5' },
    'solar-flare': { accent: '#f59e0b', accent2: '#fb923c', dark: '#170d05', light: '#fdf7ee' },
    obsidian: { accent: '#cbd5e1', accent2: '#94a3b8', dark: '#050507', light: '#f6f7f9' },
    'midnight-dark': { accent: '#3b82f6', accent2: '#60a5fa', dark: '#05070f', light: '#f4f7fd' },
    'cyber-cyan': { accent: '#22d3ee', accent2: '#06b6d4', dark: '#04070a', light: '#effbfd' },
    'purple-galaxy': { accent: '#a855f7', accent2: '#3b82f6', dark: '#080414', light: '#f7f4fe' },
    'emerald-pro': { accent: '#10b981', accent2: '#6ee7b7', dark: '#030d0a', light: '#f0fbf6' },
    'crimson-night': { accent: '#ef4444', accent2: '#f97316', dark: '#0e0506', light: '#fdf5f5' },
    'ocean-blue': { accent: '#0ea5e9', accent2: '#1d4ed8', dark: '#030a16', light: '#f2f8fd' },
    'arctic-light': { accent: '#0284c7', accent2: '#38bdf8', dark: '#071320', light: '#fbfdff' },
    'neon-fusion': { accent: '#22d3ee', accent2: '#a855f7', dark: '#050510', light: '#f6f7ff' },
};

const MODE_OPTIONS: { id: ThemeMode; name: string; description: string }[] = [
    { id: 'dark', name: 'Dark', description: 'Low light for long trading sessions.' },
    { id: 'light', name: 'Light', description: 'Bright panels with dark text.' },
];

const INTERFACE_OPTIONS: { id: InterfaceMode; name: string; description: string }[] = [
    { id: 'normal', name: 'Normal', description: 'Solid panels. Best for long reading.' },
    { id: 'glass', name: 'Glass', description: 'See-through panels with blur.' },
];

const ACCENT_OPTIONS: { id: AccentName; name: string; color: string }[] = [
    { id: 'auto', name: 'Follow theme', color: 'var(--theme-accent)' },
    { id: 'cyan', name: 'Cyan', color: '#22d3ee' },
    { id: 'purple', name: 'Purple', color: '#a855f7' },
    { id: 'emerald', name: 'Emerald', color: '#10b981' },
    { id: 'gold', name: 'Gold', color: '#f5b73d' },
    { id: 'red', name: 'Red', color: '#ff5b64' },
];

const GearIcon = () => (
    <svg viewBox='0 0 24 24' width='20' height='20' aria-hidden='true' focusable='false'>
        <path
            d='M12 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2Zm0 5.6a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z'
            fill='currentColor'
        />
        <path
            d='M20.3 13.2a8.5 8.5 0 0 0 0-2.4l1.5-1.2-1.7-3-1.9.6a8.4 8.4 0 0 0-2.1-1.2L15.7 4h-3.4L12 6a8.4 8.4 0 0 0-2.1 1.2l-1.9-.6-1.7 3 1.5 1.2a8.5 8.5 0 0 0 0 2.4L6.3 14.4l1.7 3 1.9-.6a8.4 8.4 0 0 0 2.1 1.2l.4 2h3.4l.4-2a8.4 8.4 0 0 0 2.1-1.2l1.9.6 1.7-3-1.6-1.2Zm-2 3.1-.2.7-.7-.2-1.3-.5-1.1.8a6.7 6.7 0 0 1-1.7 1l-1.2.5-.2 1.3h-1.1l-.2-1.3-1.2-.5a6.7 6.7 0 0 1-1.7-1l-1.1-.8-1.3.5-.7.2-.2-.7-.4-1.3-1.2-.7.5-1.2.2-.7-.5-.6-.8-1 .5-1 .5-.6-.2-.7-.5-1.2 1.2-.7.4-1.3.2-.7.7.2 1.3.5 1.1-.8a6.7 6.7 0 0 1 1.7-1l1.2-.5.2-1.3h1.1l.2 1.3 1.2.5a6.7 6.7 0 0 1 1.7 1l1.1.8 1.3-.5.7-.2.2.7.4 1.3 1.2.7-.5 1.2-.2.7.5.6.8 1-.5 1-.4.6.2.7.5 1.2-1.2.7-.5 1.3Z'
            fill='currentColor'
        />
    </svg>
);

const CloseIcon = () => (
    <svg viewBox='0 0 24 24' width='18' height='18' aria-hidden='true' focusable='false'>
        <path
            d='m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z'
            fill='currentColor'
        />
    </svg>
);

const AppearancePanel = () => {
    const { settings, setTheme, update, setInterfaceMode, setAnimations, setAccent, setGlow, reset } = useAppearance();
    const store = useStore();
    const client = store?.client;
    const { currency: display_currency, rates } = useDisplayCurrency();
    const active_currency = String(client?.currency || '').toUpperCase();
    const [sound, setSound] = useState<TSoundSettings>(() => getSoundSettings());
    const updateSound = (patch: Partial<TSoundSettings>) => setSound(setSoundSettings(patch));
    const oauth = getOAuthConfig();
    const [is_open, setIsOpen] = useState(false);
    const trigger_ref = useRef<HTMLButtonElement>(null);
    const close_ref = useRef<HTMLButtonElement>(null);

    const close = useCallback(() => {
        setIsOpen(false);
        trigger_ref.current?.focus();
    }, []);

    // Other pages can ask the panel to open, for example the dashboard
    // "Appearance" shortcut and the platform navigation.
    useEffect(() => {
        const open_panel = () => setIsOpen(true);
        window.addEventListener('davies:open-appearance', open_panel);
        return () => window.removeEventListener('davies:open-appearance', open_panel);
    }, []);

    useEffect(() => {
        if (!is_open) return;

        close_ref.current?.focus();

        const on_key_down = (event: KeyboardEvent) => {
            if (event.key === 'Escape') close();
        };
        const previous_overflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        document.addEventListener('keydown', on_key_down);

        return () => {
            document.removeEventListener('keydown', on_key_down);
            document.body.style.overflow = previous_overflow;
        };
    }, [is_open, close]);

    const prefers_reduced_motion =
        typeof window !== 'undefined' && window.matchMedia
            ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
            : false;

    return (
        <>
            <button
                ref={trigger_ref}
                type='button'
                className='appearance-fab'
                aria-label='Appearance settings'
                aria-expanded={is_open}
                aria-haspopup='dialog'
                title='Appearance'
                onClick={() => setIsOpen(true)}
            >
                <GearIcon />
            </button>

            {is_open && (
                <div
                    className='appearance-overlay'
                    onMouseDown={event => event.target === event.currentTarget && close()}
                >
                    <section
                        className='appearance-panel'
                        role='dialog'
                        aria-modal='true'
                        aria-labelledby='appearance-panel-title'
                    >
                        <header className='appearance-panel__header'>
                            <div>
                                <h2 className='appearance-panel__title' id='appearance-panel-title'>
                                    Appearance
                                </h2>
                                <p className='appearance-panel__hint'>
                                    Changes apply at once and are saved on this device.
                                </p>
                            </div>
                            <button
                                ref={close_ref}
                                type='button'
                                className='appearance-panel__close'
                                aria-label='Close appearance settings'
                                onClick={close}
                            >
                                <CloseIcon />
                            </button>
                        </header>

                        <div className='appearance-panel__body'>
                            <fieldset className='appearance-panel__group'>
                                <legend className='appearance-panel__legend'>Mode</legend>
                                <div className='appearance-segmented' role='group' aria-label='Light or dark mode'>
                                    {MODE_OPTIONS.map(option => (
                                        <button
                                            key={option.id}
                                            type='button'
                                            className='appearance-segmented__button'
                                            aria-pressed={settings.mode === option.id}
                                            data-selected={settings.mode === option.id}
                                            onClick={() => update({ mode: option.id })}
                                        >
                                            <span className='appearance-segmented__name'>{option.name}</span>
                                            <span className='appearance-segmented__description'>
                                                {option.description}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </fieldset>

                            <fieldset className='appearance-panel__group'>
                                <legend className='appearance-panel__legend'>Theme</legend>
                                <div className='appearance-panel__themes'>
                                    {THEME_OPTIONS.map(option => {
                                        const is_selected = settings.theme === option.id;
                                        const preview = THEME_PREVIEW[option.id];
                                        const preview_style = {
                                            '--preview-accent': preview.accent,
                                            '--preview-accent-2': preview.accent2,
                                            '--preview-bg': settings.mode === 'dark' ? preview.dark : preview.light,
                                        } as React.CSSProperties;
                                        return (
                                            <button
                                                key={option.id}
                                                type='button'
                                                className='appearance-theme'
                                                aria-pressed={is_selected}
                                                data-selected={is_selected}
                                                onClick={() => setTheme(option.id)}
                                            >
                                                <span
                                                    className='appearance-theme__preview'
                                                    data-preview={option.id}
                                                    data-mode={settings.mode}
                                                    style={preview_style}
                                                    aria-hidden='true'
                                                >
                                                    <span className='appearance-theme__preview-bar' />
                                                    <span className='appearance-theme__preview-card' />
                                                    <span className='appearance-theme__preview-card appearance-theme__preview-card--short' />
                                                </span>
                                                <span className='appearance-theme__text'>
                                                    <span className='appearance-theme__name'>{option.name}</span>
                                                    <span className='appearance-theme__description'>
                                                        {option.description}
                                                    </span>
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </fieldset>

                            <fieldset className='appearance-panel__group'>
                                <legend className='appearance-panel__legend'>Interface</legend>
                                <div className='appearance-segmented' role='group' aria-label='Interface style'>
                                    {INTERFACE_OPTIONS.map(option => (
                                        <button
                                            key={option.id}
                                            type='button'
                                            className='appearance-segmented__button'
                                            aria-pressed={settings.interface_mode === option.id}
                                            data-selected={settings.interface_mode === option.id}
                                            onClick={() => setInterfaceMode(option.id)}
                                        >
                                            <span className='appearance-segmented__name'>{option.name}</span>
                                            <span className='appearance-segmented__description'>
                                                {option.description}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </fieldset>

                            <fieldset className='appearance-panel__group'>
                                <legend className='appearance-panel__legend'>Display currency</legend>
                                <p className='appearance-panel__subhint'>
                                    This only converts amounts on screen. It does not switch your Deriv account
                                    or change stakes, trades or payouts.
                                </p>
                                <select
                                    className='appearance-select'
                                    aria-label='Display currency'
                                    value={display_currency}
                                    onChange={event =>
                                        setDisplayCurrency(
                                            event.target.value as (typeof DISPLAY_CURRENCIES)[number]
                                        )
                                    }
                                >
                                    {DISPLAY_CURRENCIES.map(code => (
                                        <option key={code} value={code}>
                                            {DISPLAY_CURRENCY_LABELS[code]} — {DISPLAY_CURRENCY_LABELS[code] === code ? 'convert displayed amounts' : 'display only'}
                                        </option>
                                    ))}
                                </select>
                                <p className='appearance-panel__subhint'>
                                    {client?.is_logged_in
                                        ? `Deriv account currency: ${active_currency || '—'}. Trades always use ${active_currency || 'the account currency'}.`
                                        : 'Sign in with Deriv to load your account balance. The display choice still applies.'}
                                </p>
                                <p className='appearance-panel__subhint'>
                                    {rates
                                        ? `${rates.cached ? 'Cached rate' : 'Live rates'} from ${rates.source}, updated ${new Date(
                                              rates.updated_at ?? Date.now()
                                          ).toLocaleTimeString()}.`
                                        : 'Loading exchange rates for the display conversion…'}
                                </p>
                            </fieldset>

                            <fieldset className='appearance-panel__group'>
                                <legend className='appearance-panel__legend'>Sound effects</legend>
                                <div className='appearance-panel__row'>
                                    <div>
                                        <span className='appearance-panel__row-title'>Interface sounds</span>
                                        <span className='appearance-panel__row-note'>
                                            A soft click on navigation and buttons. It plays only after you interact
                                            with the page.
                                        </span>
                                    </div>
                                    <button
                                        type='button'
                                        role='switch'
                                        className='appearance-switch'
                                        aria-checked={sound.ui_enabled}
                                        aria-label='Interface sounds'
                                        data-on={sound.ui_enabled}
                                        onClick={() => updateSound({ ui_enabled: !sound.ui_enabled })}
                                    >
                                        <span className='appearance-switch__knob' />
                                    </button>
                                </div>
                                <div className='appearance-panel__row'>
                                    <div>
                                        <span className='appearance-panel__row-title'>Trade sounds</span>
                                        <span className='appearance-panel__row-note'>
                                            A short sound for a purchase, a win and a loss. It plays only after Deriv
                                            reports the real result.
                                        </span>
                                    </div>
                                    <button
                                        type='button'
                                        role='switch'
                                        className='appearance-switch'
                                        aria-checked={sound.enabled}
                                        aria-label='Trade sounds'
                                        data-on={sound.enabled}
                                        onClick={() => updateSound({ enabled: !sound.enabled })}
                                    >
                                        <span className='appearance-switch__knob' />
                                    </button>
                                </div>
                                <label className='appearance-panel__legend' htmlFor='appearance-volume'>
                                    Master volume: {Math.round(sound.volume * 100)}%
                                </label>
                                <input
                                    id='appearance-volume'
                                    className='appearance-glow'
                                    type='range'
                                    min='0'
                                    max='100'
                                    step='5'
                                    value={Math.round(sound.volume * 100)}
                                    onChange={event => updateSound({ volume: Number(event.target.value) / 100 })}
                                />
                                <button
                                    type='button'
                                    className='appearance-panel__reset'
                                    onClick={() => {
                                        playUiSound(true);
                                        playTradeSound('win');
                                    }}
                                    disabled={!sound.enabled && !sound.ui_enabled}
                                >
                                    Play a test sound
                                </button>
                            </fieldset>

                            <fieldset className='appearance-panel__group'>
                                <legend className='appearance-panel__legend'>Account and login</legend>
                                <p className='appearance-panel__subhint'>
                                    Deriv OAuth is{' '}
                                    {oauth.configured ? 'configured for this build.' : 'not configured for this build.'}
                                </p>
                                <p className='appearance-panel__subhint'>
                                    Application type:{' '}
                                    {oauth.is_legacy_app ? 'legacy Deriv OIDC app' : 'Deriv API OAuth 2.0 app (PKCE)'}
                                </p>
                                <p className='appearance-panel__subhint'>Callback URL: {oauth.redirect_uri}</p>
                                {oauth.problems.map(problem => (
                                    <p className='appearance-panel__notice' key={problem}>
                                        {problem}
                                    </p>
                                ))}
                                {oauth.warnings.map(warning => (
                                    <p className='appearance-panel__notice' key={warning}>
                                        {warning}
                                    </p>
                                ))}
                                <p className='appearance-panel__subhint'>
                                    This panel never shows or saves a login token. See the implementation document for
                                    the Deriv application setup.
                                </p>
                            </fieldset>

                            <div className='appearance-panel__row'>
                                <div>
                                    <span className='appearance-panel__row-title'>Animated background</span>
                                    <span className='appearance-panel__row-note'>
                                        Slow ambient objects and soft light. It turns off by itself for reduced motion.
                                    </span>
                                </div>
                                <button
                                    type='button'
                                    role='switch'
                                    className='appearance-switch'
                                    aria-checked={settings.animations}
                                    aria-label='Animated background'
                                    data-on={settings.animations}
                                    onClick={() => setAnimations(!settings.animations)}
                                >
                                    <span className='appearance-switch__knob' />
                                </button>
                            </div>

                            <fieldset className='appearance-panel__group'>
                                <legend className='appearance-panel__legend'>Navigation accent</legend>
                                <p className='appearance-panel__subhint'>
                                    This changes the navigation only, not the whole app.
                                </p>
                                <div className='appearance-accents' role='group' aria-label='Navigation accent colour'>
                                    {ACCENT_OPTIONS.map(option => (
                                        <button
                                            key={option.id}
                                            type='button'
                                            className='appearance-accent'
                                            aria-pressed={settings.accent === option.id}
                                            data-selected={settings.accent === option.id}
                                            onClick={() => setAccent(option.id)}
                                        >
                                            <span
                                                className='appearance-accent__dot'
                                                style={{ backgroundColor: option.color }}
                                                aria-hidden='true'
                                            />
                                            <span className='appearance-accent__name'>{option.name}</span>
                                        </button>
                                    ))}
                                </div>
                            </fieldset>

                            <div className='appearance-panel__group'>
                                <label className='appearance-panel__legend' htmlFor='appearance-glow'>
                                    Ambient glow: {settings.glow}%
                                </label>
                                <input
                                    id='appearance-glow'
                                    className='appearance-glow'
                                    type='range'
                                    min='0'
                                    max='100'
                                    step='5'
                                    value={settings.glow}
                                    onChange={event => setGlow(Number(event.target.value))}
                                />
                                <p className='appearance-panel__subhint'>
                                    Lower it to reduce the light around the navigation and glass edges.
                                </p>
                            </div>

                            {prefers_reduced_motion && (
                                <p className='appearance-panel__notice'>
                                    Your device asks for reduced motion. Background movement is paused.
                                </p>
                            )}
                        </div>

                        <footer className='appearance-panel__footer'>
                            <button type='button' className='appearance-panel__reset' onClick={reset}>
                                Restore defaults
                            </button>
                            <button type='button' className='appearance-panel__done' onClick={close}>
                                Done
                            </button>
                        </footer>
                    </section>
                </div>
            )}
        </>
    );
};

export default AppearancePanel;
