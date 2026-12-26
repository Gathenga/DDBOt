import React from 'react';
import {
    CELEBRATION_SOUND_EVENT,
    getCelebrationSoundSettings,
    previewCelebrationSound,
    setCelebrationSoundSettings,
    type TCelebrationSoundSettings,
} from './trade-celebration';
import './trade-celebration.scss';

/**
 * Settings block for win, Take Profit and loss celebration sounds, animations,
 * volume and duration. All sounds start OFF until the user enables them.
 */
const CelebrationSoundSettings = () => {
    const [settings, setSettings] = React.useState<TCelebrationSoundSettings>(() => getCelebrationSoundSettings());

    React.useEffect(() => {
        const on_change = (event: Event) => {
            const detail = (event as CustomEvent<TCelebrationSoundSettings>).detail;
            if (detail) setSettings(detail);
            else setSettings(getCelebrationSoundSettings());
        };
        window.addEventListener(CELEBRATION_SOUND_EVENT, on_change);
        return () => window.removeEventListener(CELEBRATION_SOUND_EVENT, on_change);
    }, []);

    const update = (patch: Partial<TCelebrationSoundSettings>) => setSettings(setCelebrationSoundSettings(patch));
    const preview_name = settings.win_sound
        ? 'win'
        : settings.take_profit_sound
          ? 'take_profit'
          : settings.loss_sound
            ? 'loss'
            : null;

    return (
        <div className='tcel-settings' data-testid='celebration-sound-settings'>
            <div className='tcel-settings__row'>
                <div>
                    <span className='tcel-settings__title'>Win sound</span>
                    <span className='tcel-settings__note'>A short chime after a confirmed win.</span>
                </div>
                <button
                    type='button'
                    role='switch'
                    className='tcel-switch'
                    aria-checked={settings.win_sound}
                    aria-label='Win sound'
                    data-on={settings.win_sound}
                    data-testid='celebrate-win-sound-toggle'
                    onClick={() => update({ win_sound: !settings.win_sound })}
                >
                    <span className='tcel-switch__knob' />
                </button>
            </div>
            <div className='tcel-settings__row'>
                <div>
                    <span className='tcel-settings__title'>Take Profit sound</span>
                    <span className='tcel-settings__note'>A special jackpot fanfare when the session target is reached.</span>
                </div>
                <button
                    type='button'
                    role='switch'
                    className='tcel-switch'
                    aria-checked={settings.take_profit_sound}
                    aria-label='Take Profit sound'
                    data-on={settings.take_profit_sound}
                    data-testid='celebrate-take-profit-sound-toggle'
                    onClick={() => update({ take_profit_sound: !settings.take_profit_sound })}
                >
                    <span className='tcel-switch__knob' />
                </button>
            </div>
            <div className='tcel-settings__row'>
                <div>
                    <span className='tcel-settings__title'>Loss notification sound</span>
                    <span className='tcel-settings__note'>A soft tone after a confirmed loss.</span>
                </div>
                <button
                    type='button'
                    role='switch'
                    className='tcel-switch'
                    aria-checked={settings.loss_sound}
                    aria-label='Loss notification sound'
                    data-on={settings.loss_sound}
                    data-testid='celebrate-loss-sound-toggle'
                    onClick={() => update({ loss_sound: !settings.loss_sound })}
                >
                    <span className='tcel-switch__knob' />
                </button>
            </div>
            <div className='tcel-settings__row'>
                <div>
                    <span className='tcel-settings__title'>Animations</span>
                    <span className='tcel-settings__note'>Trophy motion, particles and confetti. Turn off for a calm view.</span>
                </div>
                <button
                    type='button'
                    role='switch'
                    className='tcel-switch'
                    aria-checked={settings.animations}
                    aria-label='Celebration animations'
                    data-on={settings.animations}
                    data-testid='celebrate-animations-toggle'
                    onClick={() => update({ animations: !settings.animations })}
                >
                    <span className='tcel-switch__knob' />
                </button>
            </div>
            <label className='tcel-settings__volume'>
                <span>
                    Notification volume <strong>{Math.round(settings.volume * 100)}%</strong>
                </span>
                <input
                    type='range'
                    min='0'
                    max='100'
                    step='5'
                    value={Math.round(settings.volume * 100)}
                    onChange={event => update({ volume: Number(event.target.value) / 100 })}
                    data-testid='celebrate-volume'
                />
            </label>
            <label className='tcel-settings__volume'>
                <span>
                    Notification duration <strong>{settings.duration} s</strong>
                </span>
                <input
                    type='range'
                    min='2'
                    max='20'
                    step='1'
                    value={settings.duration}
                    onChange={event => update({ duration: Number(event.target.value) })}
                    data-testid='celebrate-duration'
                />
            </label>
            <div className='tcel-settings__foot'>
                <span>Sounds stay off until you turn them on.</span>
                <button
                    type='button'
                    className='tcel-settings__test'
                    disabled={!preview_name}
                    onClick={() => preview_name && previewCelebrationSound(preview_name)}
                >
                    Play test
                </button>
            </div>
        </div>
    );
};

export default CelebrationSoundSettings;
