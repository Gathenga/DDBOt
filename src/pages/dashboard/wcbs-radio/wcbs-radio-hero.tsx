import React from 'react';
import {
    getWcbsMetadataUrl,
    getWcbsStreamUrl,
    type TWcbsMetadata,
    WCBS_RADIO_SCHEDULE,
} from './config';
import {
    buildTickerContent,
    getCurrentProgramme,
    getWcbsBadge,
    normaliseMetadata,
    type TWcbsPlaybackState,
} from './radio-utils';
import './wcbs-radio-hero.scss';

let shared_audio: HTMLAudioElement | null = null;

const WcbsEmblem = () => (
    <svg
        className='wcr-emblem'
        viewBox='0 0 120 120'
        role='img'
        aria-label='WCBs Radio emblem: a glowing W monogram with broadcast waves'
    >
        <defs>
            <linearGradient id='wcr-emblem-glass' x1='14' y1='8' x2='106' y2='112' gradientUnits='userSpaceOnUse'>
                <stop offset='0' stopColor='#dff8ff' stopOpacity='0.28' />
                <stop offset='0.5' stopColor='#8b5cf6' stopOpacity='0.18' />
                <stop offset='1' stopColor='#1d4ed8' stopOpacity='0.32' />
            </linearGradient>
            <linearGradient id='wcr-emblem-line' x1='22' y1='20' x2='100' y2='102' gradientUnits='userSpaceOnUse'>
                <stop offset='0' stopColor='#67e8f9' />
                <stop offset='0.48' stopColor='#60a5fa' />
                <stop offset='1' stopColor='#c084fc' />
            </linearGradient>
            <linearGradient id='wcr-emblem-w' x1='40' y1='42' x2='82' y2='78' gradientUnits='userSpaceOnUse'>
                <stop offset='0' stopColor='#a5f3fc' />
                <stop offset='0.5' stopColor='#f0abfc' />
                <stop offset='1' stopColor='#fde68a' />
            </linearGradient>
            <radialGradient id='wcr-emblem-core' cx='0' cy='0' r='1' gradientUnits='userSpaceOnUse' gradientTransform='translate(60 60) rotate(90) scale(36)'>
                <stop offset='0' stopColor='#67e8f9' stopOpacity='0.32' />
                <stop offset='0.55' stopColor='#7c3aed' stopOpacity='0.18' />
                <stop offset='1' stopColor='#0f172a' stopOpacity='0' />
            </radialGradient>
            <filter id='wcr-emblem-glow' x='-40%' y='-40%' width='180%' height='180%'>
                <feGaussianBlur stdDeviation='2.4' result='blur' />
                <feMerge>
                    <feMergeNode in='blur' />
                    <feMergeNode in='SourceGraphic' />
                </feMerge>
            </filter>
        </defs>

        <rect x='9' y='9' width='102' height='102' rx='31' fill='url(#wcr-emblem-glass)' />
        <rect
            x='9.8'
            y='9.8'
            width='100.4'
            height='100.4'
            rx='30.2'
            fill='none'
            stroke='url(#wcr-emblem-line)'
            strokeWidth='1.6'
            opacity='0.9'
        />
        <path
            d='M24 26C35 14 57 10 75 14C92 18 106 31 109 49'
            fill='none'
            stroke='#e0f2fe'
            strokeWidth='1.2'
            strokeLinecap='round'
            opacity='0.42'
        />
        <circle cx='60' cy='60' r='35' fill='url(#wcr-emblem-core)' />
        <circle cx='60' cy='60' r='29.5' fill='none' stroke='#a5f3fc' strokeOpacity='0.2' strokeWidth='1' />

        {/* Broadcast waves on both sides of the central mark. */}
        <g
            fill='none'
            stroke='url(#wcr-emblem-line)'
            strokeWidth='3'
            strokeLinecap='round'
            filter='url(#wcr-emblem-glow)'
        >
            <path d='M34 47A18 18 0 0 0 34 73' opacity='0.95' />
            <path d='M27 41A27 27 0 0 0 27 79' opacity='0.65' />
            <path d='M20 35A36 36 0 0 0 20 85' opacity='0.34' />
            <path d='M86 47A18 18 0 0 1 86 73' opacity='0.95' />
            <path d='M93 41A27 27 0 0 1 93 79' opacity='0.65' />
            <path d='M100 35A36 36 0 0 1 100 85' opacity='0.34' />
        </g>

        {/* Central W monogram with a small live-signal crown. */}
        <g filter='url(#wcr-emblem-glow)'>
            <path
                d='M43 47L50.5 73L60 54L69.5 73L77 47'
                fill='none'
                stroke='url(#wcr-emblem-w)'
                strokeWidth='5.2'
                strokeLinecap='round'
                strokeLinejoin='round'
            />
            <circle cx='60' cy='38.5' r='3.1' fill='#fca5a5' />
            <path d='M54 33.5C57 31 63 31 66 33.5' fill='none' stroke='#fda4af' strokeWidth='2' strokeLinecap='round' />
        </g>

        {/* Small glass reflection. */}
        <path
            d='M23 42C26 30 35 21 47 18'
            fill='none'
            stroke='#ffffff'
            strokeOpacity='0.36'
            strokeWidth='2'
            strokeLinecap='round'
        />
        <circle cx='91' cy='87' r='2.4' fill='#67e8f9' opacity='0.8' />
        <circle cx='82' cy='94' r='1.4' fill='#c084fc' opacity='0.7' />
    </svg>
);

const WaveGlyph = ({ variant = 0 }: { variant?: number }) => (
    <svg viewBox='0 0 120 60' fill='none' aria-hidden='true'>
        {variant % 2 === 0 ? (
            <>
                <path d='M4 30C16 8 28 8 40 30C52 52 64 52 76 30C88 8 100 8 116 30' />
                <path d='M12 30C21 17 29 17 38 30C47 43 55 43 64 30' opacity='0.55' />
            </>
        ) : (
            <>
                <path d='M8 30C20 14 32 14 44 30C56 46 68 46 80 30C90 17 102 17 114 30' />
                <circle cx='60' cy='30' r='9' />
                <circle cx='60' cy='30' r='3' fill='currentColor' stroke='none' />
            </>
        )}
    </svg>
);

const RadioIcon = ({ kind }: { kind: 'mic' | 'note' | 'tower' }) => (
    <svg viewBox='0 0 48 48' fill='none' aria-hidden='true'>
        {kind === 'mic' && (
            <>
                <rect x='18' y='8' width='12' height='21' rx='6' />
                <path d='M12 23C12 30 17 35 24 35C31 35 36 30 36 23M24 35V42M17 42H31' />
            </>
        )}
        {kind === 'note' && (
            <>
                <path d='M19 34V13L36 9V29' />
                <ellipse cx='14' cy='35' rx='6' ry='4.5' />
                <ellipse cx='31' cy='30' rx='6' ry='4.5' />
            </>
        )}
        {kind === 'tower' && (
            <>
                <circle cx='24' cy='13' r='4' />
                <path d='M24 17V40M15 40H33M18 40L24 22L30 40M10 18C12 12 15 9 19 7M38 18C36 12 33 9 29 7' />
            </>
        )}
    </svg>
);

const PARTICLES = Array.from({ length: 16 }, (_, index) => ({
    left: `${(index * 37 + 11) % 100}%`,
    top: `${(index * 53 + 7) % 100}%`,
    delay: `${(index * 0.73) % 8}s`,
    duration: `${9 + (index % 5) * 1.8}s`,
    size: `${2 + (index % 3)}px`,
}));

const WcbsRadioHero = () => {
    const stream_url = React.useMemo(() => getWcbsStreamUrl(), []);
    const metadata_url = React.useMemo(() => getWcbsMetadataUrl(), []);
    const has_stream = Boolean(stream_url);

    const [state, setState] = React.useState<TWcbsPlaybackState>(has_stream ? 'standby' : 'offline');
    const [message, setMessage] = React.useState(
        has_stream
            ? 'Ready to play the live stream.'
            : 'Add the WCBs Radio stream URL in the site configuration to go live.'
    );
    const [volume, setVolume] = React.useState(0.8);
    const [metadata, setMetadata] = React.useState<TWcbsMetadata | null>(null);
    const [now, setNow] = React.useState(() => Date.now());

    const audio_ref = React.useRef<HTMLAudioElement | null>(null);
    const mounted_ref = React.useRef(true);
    const volume_ref = React.useRef(0.8);
    const cors_fallback_ref = React.useRef(false);
    const canvas_ref = React.useRef<HTMLCanvasElement | null>(null);
    const audio_ctx_ref = React.useRef<AudioContext | null>(null);
    const analyser_ref = React.useRef<AnalyserNode | null>(null);
    const source_ref = React.useRef<MediaElementAudioSourceNode | null>(null);
    const raf_ref = React.useRef<number | null>(null);
    const last_draw_ref = React.useRef(0);

    const badge = getWcbsBadge(state, has_stream);
    const programme = React.useMemo(() => getCurrentProgramme(WCBS_RADIO_SCHEDULE, new Date(now)), [now]);
    const ticker = React.useMemo(() => buildTickerContent(programme, metadata), [programme, metadata]);

    const resizeCanvas = React.useCallback(() => {
        const canvas = canvas_ref.current;
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) return null;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const width = Math.round(rect.width * dpr);
        const height = Math.round(rect.height * dpr);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return { ctx, width: rect.width, height: rect.height };
    }, []);

    const drawIdle = React.useCallback(() => {
        const setup = resizeCanvas();
        if (!setup) return;
        const { ctx, width, height } = setup;
        ctx.clearRect(0, 0, width, height);
        const bar_count = 44;
        const gap = 4;
        const bar_width = Math.max(2, (width - gap * (bar_count - 1)) / bar_count);
        const gradient = ctx.createLinearGradient(0, height, 0, 0);
        gradient.addColorStop(0, 'rgba(34, 211, 238, 0.12)');
        gradient.addColorStop(1, 'rgba(139, 92, 246, 0.08)');
        ctx.fillStyle = gradient;
        for (let index = 0; index < bar_count; index += 1) {
            const wave = Math.sin(index * 0.55) * 2;
            const bar_height = Math.max(2, height * 0.08 + wave);
            const x = index * (bar_width + gap);
            ctx.beginPath();
            ctx.roundRect(x, (height - bar_height) / 2, bar_width, bar_height, bar_width / 2);
            ctx.fill();
        }
    }, [resizeCanvas]);

    const stopVisualizer = React.useCallback(() => {
        if (raf_ref.current !== null) cancelAnimationFrame(raf_ref.current);
        raf_ref.current = null;
        drawIdle();
    }, [drawIdle]);

    const drawFrame = React.useCallback(
        (timestamp: number) => {
            if (!mounted_ref.current) return;
            raf_ref.current = requestAnimationFrame(drawFrame);
            if (timestamp - last_draw_ref.current < 33) return;
            last_draw_ref.current = timestamp;
            const analyser = analyser_ref.current;
            const setup = resizeCanvas();
            if (!analyser || !setup) return;
            const { ctx, width, height } = setup;
            const data = new Uint8Array(analyser.frequencyBinCount);
            analyser.getByteFrequencyData(data);
            ctx.clearRect(0, 0, width, height);
            const bar_count = 44;
            const gap = 4;
            const bar_width = Math.max(2, (width - gap * (bar_count - 1)) / bar_count);
            const gradient = ctx.createLinearGradient(0, height, 0, 0);
            gradient.addColorStop(0, 'rgba(34, 211, 238, 0.82)');
            gradient.addColorStop(0.48, 'rgba(96, 165, 250, 0.78)');
            gradient.addColorStop(0.78, 'rgba(168, 85, 247, 0.76)');
            gradient.addColorStop(1, 'rgba(244, 114, 182, 0.68)');
            ctx.fillStyle = gradient;
            ctx.shadowColor = 'rgba(96, 165, 250, 0.45)';
            ctx.shadowBlur = 8;
            for (let index = 0; index < bar_count; index += 1) {
                const data_index = Math.min(data.length - 1, Math.floor((index / bar_count) * data.length * 0.72));
                const level = data[data_index] / 255;
                const eased = Math.pow(level, 1.45);
                const bar_height = Math.max(3, height * (0.06 + eased * 0.88));
                const x = index * (bar_width + gap);
                ctx.beginPath();
                ctx.roundRect(x, height - bar_height, bar_width, bar_height, bar_width / 2);
                ctx.fill();
            }
            ctx.shadowBlur = 0;
        },
        [resizeCanvas]
    );

    const startVisualizer = React.useCallback(() => {
        if (raf_ref.current !== null) cancelAnimationFrame(raf_ref.current);
        last_draw_ref.current = 0;
        raf_ref.current = requestAnimationFrame(drawFrame);
    }, [drawFrame]);

    const setupVisualizer = React.useCallback(
        async (audio: HTMLAudioElement) => {
            // Web Audio needs CORS access. If the stream does not allow it, keep
            // normal playback and leave the visualizer in its idle state.
            if (audio.crossOrigin !== 'anonymous') {
                stopVisualizer();
                return;
            }
            try {
                const AudioCtx =
                    window.AudioContext ??
                    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
                if (!AudioCtx) return;
                if (!audio_ctx_ref.current) audio_ctx_ref.current = new AudioCtx();
                const ctx = audio_ctx_ref.current;
                if (ctx.state === 'suspended') await ctx.resume();
                if (!source_ref.current) {
                    const source = ctx.createMediaElementSource(audio);
                    const analyser = ctx.createAnalyser();
                    analyser.fftSize = 128;
                    analyser.smoothingTimeConstant = 0.82;
                    source.connect(analyser);
                    analyser.connect(ctx.destination);
                    source_ref.current = source;
                    analyser_ref.current = analyser;
                }
                if (mounted_ref.current && !audio.paused) startVisualizer();
            } catch {
                analyser_ref.current = null;
                stopVisualizer();
            }
        },
        [startVisualizer, stopVisualizer]
    );

    // One audio element for the lifetime of the mounted hero. Any old element is
    // stopped before a new one is created, so navigation cannot leave audio on.
    React.useEffect(() => {
        mounted_ref.current = true;
        if (shared_audio) {
            try {
                shared_audio.pause();
                shared_audio.removeAttribute('src');
                shared_audio.load();
            } catch {
                // The old element may already be closed.
            }
            shared_audio = null;
        }
        const audio = new Audio();
        audio.preload = 'none';
        audio.volume = volume_ref.current;
        shared_audio = audio;
        audio_ref.current = audio;

        const onPlaying = () => {
            if (!mounted_ref.current) return;
            setState('playing');
            setMessage('Playing live from WCBs Radio.');
            void setupVisualizer(audio);
        };
        const onPause = () => {
            if (!mounted_ref.current) return;
            setState(previous => (previous === 'offline' || previous === 'error' ? previous : 'paused'));
            setMessage('Paused. Tap play to reconnect to the live stream.');
            stopVisualizer();
        };
        const onWaiting = () => {
            if (!mounted_ref.current) return;
            setState(previous => (previous === 'playing' || previous === 'connecting' ? 'connecting' : previous));
            setMessage('Buffering the live stream…');
        };
        const onError = () => {
            if (!mounted_ref.current || cors_fallback_ref.current) return;
            setState('error');
            setMessage('WCBs Radio is unavailable right now. Check the stream URL or try again.');
            stopVisualizer();
        };
        const onVolumeChange = () => {
            if (audio.muted) audio.muted = false;
        };
        audio.addEventListener('playing', onPlaying);
        audio.addEventListener('pause', onPause);
        audio.addEventListener('waiting', onWaiting);
        audio.addEventListener('stalled', onWaiting);
        audio.addEventListener('error', onError);
        audio.addEventListener('volumechange', onVolumeChange);

        return () => {
            mounted_ref.current = false;
            if (raf_ref.current !== null) cancelAnimationFrame(raf_ref.current);
            raf_ref.current = null;
            audio.removeEventListener('playing', onPlaying);
            audio.removeEventListener('pause', onPause);
            audio.removeEventListener('waiting', onWaiting);
            audio.removeEventListener('stalled', onWaiting);
            audio.removeEventListener('error', onError);
            audio.removeEventListener('volumechange', onVolumeChange);
            try {
                audio.pause();
                audio.removeAttribute('src');
                audio.load();
            } catch {
                // Ignore cleanup errors on a closed stream.
            }
            try {
                source_ref.current?.disconnect();
                analyser_ref.current?.disconnect();
                void audio_ctx_ref.current?.close();
            } catch {
                // The audio context can already be closed.
            }
            source_ref.current = null;
            analyser_ref.current = null;
            audio_ctx_ref.current = null;
            audio_ref.current = null;
            if (shared_audio === audio) shared_audio = null;
        };
        // The audio element lives for the whole mount. The callbacks only read refs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Draw the static idle visualizer and keep it sharp when the card resizes.
    React.useEffect(() => {
        drawIdle();
        const canvas = canvas_ref.current;
        if (!canvas || typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', drawIdle);
            return () => window.removeEventListener('resize', drawIdle);
        }
        const observer = new ResizeObserver(() => {
            if (raf_ref.current === null) drawIdle();
        });
        observer.observe(canvas);
        return () => observer.disconnect();
    }, [drawIdle]);

    // Keep the pause button and visualizer in sync with real playback state.
    React.useEffect(() => {
        if (state === 'playing' && analyser_ref.current) startVisualizer();
        if (state !== 'playing') stopVisualizer();
    }, [state, startVisualizer, stopVisualizer]);

    // Read real programme data from a configured endpoint, or use the schedule.
    React.useEffect(() => {
        let cancelled = false;
        let timer: number | null = null;
        const loadMetadata = async () => {
            if (!metadata_url) return;
            try {
                const response = await fetch(metadata_url, { cache: 'no-store' });
                if (!response.ok) return;
                const next = normaliseMetadata(await response.json());
                if (!cancelled && next) setMetadata(next);
            } catch {
                // Keep the configured schedule or the fallback ticker text.
            }
        };
        if (metadata_url) {
            void loadMetadata();
            timer = window.setInterval(() => void loadMetadata(), 30000);
        }
        const clock = window.setInterval(() => setNow(Date.now()), 60000);
        return () => {
            cancelled = true;
            if (timer !== null) window.clearInterval(timer);
            window.clearInterval(clock);
        };
    }, [metadata_url]);

    const play = async () => {
        const audio = audio_ref.current;
        if (!stream_url || !audio) {
            setState('offline');
            setMessage('Add the WCBs Radio stream URL in the site configuration to go live.');
            return;
        }
        setState('connecting');
        setMessage('Connecting to WCBs Radio…');
        try {
            if (!cors_fallback_ref.current) audio.crossOrigin = 'anonymous';
            else audio.removeAttribute('crossorigin');
            audio.src = stream_url;
            audio.volume = volume_ref.current;
            audio.load();
            await audio.play();
            if (mounted_ref.current) {
                setState('playing');
                setMessage('Playing live from WCBs Radio.');
            }
        } catch {
            // If the stream has no CORS headers, retry normal playback once so
            // the listener still gets audio. The visualizer stays idle in that case.
            if (!cors_fallback_ref.current && audio.crossOrigin === 'anonymous') {
                cors_fallback_ref.current = true;
                audio.removeAttribute('crossorigin');
                try {
                    audio.src = stream_url;
                    audio.volume = volume_ref.current;
                    audio.load();
                    await audio.play();
                    if (mounted_ref.current) {
                        setState('playing');
                        setMessage('Playing live from WCBs Radio.');
                    }
                    return;
                } catch {
                    // Fall through to the error state below.
                }
            }
            if (mounted_ref.current) {
                setState('error');
                setMessage('WCBs Radio is unavailable right now. Check the stream URL or try again.');
            }
            stopVisualizer();
        }
    };

    const pause = () => {
        const audio = audio_ref.current;
        if (!audio) return;
        audio.pause();
        setState('paused');
        setMessage('Paused. Tap play to reconnect to the live stream.');
        stopVisualizer();
    };

    const state_label: Record<TWcbsPlaybackState, string> = {
        offline: 'Stream unavailable',
        standby: 'Ready to play',
        connecting: 'Connecting…',
        playing: 'On air now',
        paused: 'Paused',
        error: 'Stream unavailable',
    };

    return (
        <section className='wcr' data-testid='wcbs-radio-hero' aria-label='WCBs Radio live broadcasting'>
            <div className='wcr__background' aria-hidden='true'>
                <span className='wcr__orb wcr__orb--cyan' />
                <span className='wcr__orb wcr__orb--violet' />
                <span className='wcr__orb wcr__orb--blue' />
                <div className='wcr__wave wcr__wave--one'>
                    <WaveGlyph variant={0} />
                </div>
                <div className='wcr__wave wcr__wave--two'>
                    <WaveGlyph variant={1} />
                </div>
                <div className='wcr__wave wcr__wave--three'>
                    <WaveGlyph variant={0} />
                </div>
                <span className='wcr__drift wcr__drift--mic'>
                    <RadioIcon kind='mic' />
                </span>
                <span className='wcr__drift wcr__drift--note'>
                    <RadioIcon kind='note' />
                </span>
                <span className='wcr__drift wcr__drift--tower'>
                    <RadioIcon kind='tower' />
                </span>
                {PARTICLES.map((particle, index) => (
                    <span
                        key={index}
                        className='wcr__particle'
                        style={
                            {
                                '--wcr-left': particle.left,
                                '--wcr-top': particle.top,
                                '--wcr-delay': particle.delay,
                                '--wcr-duration': particle.duration,
                                '--wcr-size': particle.size,
                            } as React.CSSProperties
                        }
                    />
                ))}
                <span className='wcr__glass-reflection' />
            </div>

            <canvas ref={canvas_ref} className='wcr__visualizer' aria-hidden='true' />

            <div className='wcr__content'>
                <div className='wcr__brand'>
                    <div className='wcr__emblem-wrap'>
                        <WcbsEmblem />
                    </div>
                    <div className='wcr__heading'>
                        <div className='wcr__eyebrow'>
                            <span>WCBs Radio</span>
                            <span
                                className={`wcr__badge ${badge.tone}`}
                                data-testid='wcbs-live-badge'
                                data-state={badge.label.toLowerCase()}
                            >
                                <i aria-hidden='true' />
                                {badge.label}
                            </span>
                        </div>
                        <h2>
                            Welcome to <span>WCBs Radio</span>
                        </h2>
                        <p>
                            A premium digital broadcasting space. Listen live, follow the show, and feel every
                            frequency in motion.
                        </p>
                    </div>
                </div>

                <div className='wcr__player' data-testid='wcbs-player'>
                    <div className='wcr__player-controls'>
                        <button
                            type='button'
                            className='wcr__button wcr__button--play'
                            onClick={() => void play()}
                            disabled={!has_stream || state === 'playing' || state === 'connecting'}
                            data-testid='wcbs-play'
                            aria-label='Play WCBs Radio live stream'
                        >
                            <svg viewBox='0 0 20 20' aria-hidden='true'>
                                <path d='M6 3.8L16 10L6 16.2V3.8Z' fill='currentColor' />
                            </svg>
                            Play
                        </button>
                        <button
                            type='button'
                            className='wcr__button wcr__button--pause'
                            onClick={pause}
                            disabled={state !== 'playing' && state !== 'connecting'}
                            data-testid='wcbs-pause'
                            aria-label='Pause WCBs Radio stream'
                        >
                            <svg viewBox='0 0 20 20' aria-hidden='true'>
                                <rect x='5' y='4' width='3.6' height='12' rx='1' fill='currentColor' />
                                <rect x='11.4' y='4' width='3.6' height='12' rx='1' fill='currentColor' />
                            </svg>
                            Pause
                        </button>
                        {state === 'error' && has_stream && (
                            <button
                                type='button'
                                className='wcr__button wcr__button--retry'
                                onClick={() => void play()}
                                data-testid='wcbs-retry'
                            >
                                Retry
                            </button>
                        )}
                    </div>

                    <div className='wcr__player-status' aria-live='polite'>
                        <span className={`wcr__signal ${state === 'playing' ? 'is-active' : ''}`} aria-hidden='true'>
                            <i />
                            <i />
                            <i />
                        </span>
                        <div>
                            <strong data-testid='wcbs-playback-status'>{state_label[state]}</strong>
                            <small data-testid='wcbs-playback-message'>{message}</small>
                        </div>
                    </div>

                    <label className='wcr__volume' htmlFor='wcbs-volume'>
                        <span>Volume</span>
                        <input
                            id='wcbs-volume'
                            type='range'
                            min={0}
                            max={1}
                            step={0.01}
                            value={volume}
                            onChange={event => {
                                const next = Number(event.target.value);
                                setVolume(next);
                                volume_ref.current = next;
                                if (audio_ref.current) {
                                    audio_ref.current.muted = false;
                                    audio_ref.current.volume = next;
                                }
                            }}
                            data-testid='wcbs-volume'
                        />
                        <b>{Math.round(volume * 100)}%</b>
                    </label>
                </div>

                <div className='wcr__ticker' data-testid='wcbs-ticker'>
                    <span className='wcr__ticker-label'>
                        <i aria-hidden='true' />
                        NOW PLAYING
                    </span>
                    <div className='wcr__ticker-window'>
                        <div className='wcr__ticker-track'>
                            <span>{ticker.line}</span>
                            <span aria-hidden='true'>{ticker.line}</span>
                        </div>
                    </div>
                </div>
            </div>
        </section>
    );
};

export default WcbsRadioHero;
