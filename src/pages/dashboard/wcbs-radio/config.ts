/**
 * WCBs Radio configuration.
 *
 * Set the real stream URL with either:
 *   - VITE_WCBS_RADIO_STREAM_URL at build time, or
 *   - window.__WCBS_RADIO_STREAM_URL__ before the app loads.
 *
 * No stream URL is invented here. Until a real URL is supplied, the player
 * stays in the OFFLINE state and never claims to be live.
 */

export type TWcbsProgramme = {
    /** Days of the week, 0 = Sunday and 6 = Saturday. */
    days: number[];
    /** Local start time in HH:MM (24-hour). */
    start: string;
    /** Local end time in HH:MM (24-hour). End before start means overnight. */
    end: string;
    title: string;
    presenter?: string;
};

export type TWcbsMetadata = {
    title?: string;
    presenter?: string;
    track?: string;
};

type TWcbsWindow = Window & {
    __WCBS_RADIO_STREAM_URL__?: string;
    __WCBS_RADIO_METADATA_URL__?: string;
};

const readEnv = (key: string): string => {
    try {
        const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
        return String(meta.env?.[key] ?? '').trim();
    } catch {
        return '';
    }
};

const cleanUrl = (value: unknown): string => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!/^https?:\/\/|^wss?:\/\//i.test(text)) return '';
    return text;
};

export const getWcbsStreamUrl = (): string => {
    try {
        if (typeof window !== 'undefined') {
            const injected = cleanUrl((window as TWcbsWindow).__WCBS_RADIO_STREAM_URL__);
            if (injected) return injected;
        }
    } catch {
        // The injected value is optional.
    }
    return cleanUrl(readEnv('VITE_WCBS_RADIO_STREAM_URL')) || cleanUrl(readEnv('PUBLIC_WCBS_RADIO_STREAM_URL'));
};

/** Optional JSON endpoint with { title, presenter, track } for real stream metadata. */
export const getWcbsMetadataUrl = (): string => {
    try {
        if (typeof window !== 'undefined') {
            const injected = cleanUrl((window as TWcbsWindow).__WCBS_RADIO_METADATA_URL__);
            if (injected) return injected;
        }
    } catch {
        // The injected value is optional.
    }
    return cleanUrl(readEnv('VITE_WCBS_RADIO_METADATA_URL'));
};

/**
 * Editable programme schedule. Add real shows here, for example:
 * [{ days: [1, 2, 3, 4, 5], start: '08:00', end: '10:00', title: 'Morning Drive', presenter: 'Host name' }]
 * Empty means the ticker uses the honest fallback text.
 */
export const WCBS_RADIO_SCHEDULE: TWcbsProgramme[] = [];
