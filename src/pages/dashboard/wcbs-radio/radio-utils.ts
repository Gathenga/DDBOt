import type { TWcbsMetadata, TWcbsProgramme } from './config';

const toMinutes = (value: string): number | null => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) return null;
    return hours * 60 + minutes;
};

export const getCurrentProgramme = (
    schedule: TWcbsProgramme[],
    date: Date = new Date()
): TWcbsProgramme | null => {
    if (!Array.isArray(schedule) || !schedule.length) return null;
    const day = date.getDay();
    const minute_of_day = date.getHours() * 60 + date.getMinutes();
    for (const programme of schedule) {
        if (!programme?.title) continue;
        const start = toMinutes(programme.start);
        const end = toMinutes(programme.end);
        if (start === null || end === null) continue;
        if (start === end) continue;
        if (start < end) {
            if (programme.days.includes(day) && minute_of_day >= start && minute_of_day < end) return programme;
        } else {
            // Overnight programme: after start on a listed day, or before end on the next day.
            if (programme.days.includes(day) && minute_of_day >= start) return programme;
            const previous_day = (day + 6) % 7;
            if (programme.days.includes(previous_day) && minute_of_day < end) return programme;
        }
    }
    return null;
};

const cleanText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export const normaliseMetadata = (input: unknown): TWcbsMetadata | null => {
    if (!input || typeof input !== 'object') return null;
    const record = input as Record<string, unknown>;
    const raw_track = record.track;
    let track = '';
    if (typeof raw_track === 'string') track = raw_track.trim();
    else if (raw_track && typeof raw_track === 'object') {
        const artist = cleanText((raw_track as Record<string, unknown>).artist);
        const title = cleanText((raw_track as Record<string, unknown>).title);
        track = [artist, title].filter(Boolean).join(' — ');
    }
    if (!track) {
        const artist = cleanText(record.artist);
        const song = cleanText(record.song ?? record.title_track);
        track = [artist, song].filter(Boolean).join(' — ');
    }
    const metadata: TWcbsMetadata = {
        title: cleanText(record.title ?? record.show ?? record.programme) || undefined,
        presenter: cleanText(record.presenter ?? record.dj ?? record.host) || undefined,
        track: track || undefined,
    };
    if (!metadata.title && !metadata.presenter && !metadata.track) return null;
    return metadata;
};

export const buildTickerContent = (
    programme: { title?: string; presenter?: string } | null,
    metadata: TWcbsMetadata | null
): { title: string; detail: string; line: string } => {
    const title = metadata?.title || programme?.title || 'WCBs Radio — Broadcasting Live';
    const presenter = metadata?.presenter || programme?.presenter || '';
    const track = metadata?.track || '';
    const parts = [title];
    if (presenter) parts.push(`Presenter: ${presenter}`);
    if (track) parts.push(`Now playing: ${track}`);
    return {
        title,
        detail: [presenter ? `Presenter: ${presenter}` : '', track ? `Now playing: ${track}` : '']
            .filter(Boolean)
            .join(' · '),
        line: parts.join(' · '),
    };
};

export type TWcbsPlaybackState = 'offline' | 'standby' | 'connecting' | 'playing' | 'paused' | 'error';

export const getWcbsBadge = (
    state: TWcbsPlaybackState,
    has_stream_url: boolean
): { label: 'LIVE' | 'OFFLINE' | 'STANDBY' | 'CONNECTING'; tone: string } => {
    if (!has_stream_url || state === 'offline' || state === 'error') {
        return { label: 'OFFLINE', tone: 'is-offline' };
    }
    if (state === 'playing') return { label: 'LIVE', tone: 'is-live' };
    if (state === 'connecting') return { label: 'CONNECTING', tone: 'is-connecting' };
    return { label: 'STANDBY', tone: 'is-standby' };
};
