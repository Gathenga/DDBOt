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
 * Small settings block for win/loss celebration sounds and volume.
 * Both sounds start OFF until the user enables them.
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
            <div className='tcel-settings__foot'>
                <span>Sounds stay off until you turn them on.</span>
                <button
                    type='button'
                    className='tcel-settings__test'
                    disabled={!settings.win_sound && !settings.loss_sound}
                    onClick={() => previewCelebrationSound(settings.win_sound ? 'win' : 'loss')}
                >
                    Play test
                </button>
            </div>
        </div>
    );
};

export default CelebrationSoundSettings;
