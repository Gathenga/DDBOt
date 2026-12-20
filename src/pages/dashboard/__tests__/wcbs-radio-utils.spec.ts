import type { TWcbsProgramme } from '../wcbs-radio/config';
import {
    buildTickerContent,
    getCurrentProgramme,
    getWcbsBadge,
    normaliseMetadata,
} from '../wcbs-radio/radio-utils';

const schedule: TWcbsProgramme[] = [
    { days: [1, 2, 3, 4, 5], start: '08:00', end: '10:00', title: 'Morning Show', presenter: 'Alex' },
    { days: [6], start: '22:00', end: '02:00', title: 'Late Frequency', presenter: 'Sam' },
];

describe('WCBs Radio helpers', () => {
    it('returns the current scheduled programme within its local window', () => {
        const monday_morning = new Date(2026, 11, 21, 9, 15, 0);
        expect(getCurrentProgramme(schedule, monday_morning)?.title).toBe('Morning Show');
        const monday_afternoon = new Date(2026, 11, 21, 12, 0, 0);
        expect(getCurrentProgramme(schedule, monday_afternoon)).toBeNull();
    });

    it('supports an overnight programme ending on the next day', () => {
        const saturday_late = new Date(2026, 11, 19, 23, 30, 0);
        const sunday_early = new Date(2026, 11, 20, 1, 15, 0);
        expect(getCurrentProgramme(schedule, saturday_late)?.title).toBe('Late Frequency');
        expect(getCurrentProgramme(schedule, sunday_early)?.title).toBe('Late Frequency');
    });

    it('uses the honest fallback text when no schedule or metadata exists', () => {
        const ticker = buildTickerContent(null, null);
        expect(ticker.title).toBe('WCBs Radio — Broadcasting Live');
        expect(ticker.line).toBe('WCBs Radio — Broadcasting Live');
    });

    it('normalises real metadata without inventing missing fields', () => {
        expect(normaliseMetadata({ title: 'Drive Time', presenter: 'Jo', track: { artist: 'Artist', title: 'Song' } })).toEqual(
            {
                title: 'Drive Time',
                presenter: 'Jo',
                track: 'Artist — Song',
            }
        );
        expect(normaliseMetadata({})).toBeNull();
        expect(normaliseMetadata(null)).toBeNull();
        const ticker = buildTickerContent(null, { title: 'Drive Time', presenter: 'Jo', track: 'Artist — Song' });
        expect(ticker.line).toBe('Drive Time · Presenter: Jo · Now playing: Artist — Song');
    });

    it('shows LIVE only while audio is actually playing', () => {
        expect(getWcbsBadge('playing', true)).toEqual({ label: 'LIVE', tone: 'is-live' });
        expect(getWcbsBadge('standby', true).label).toBe('STANDBY');
        expect(getWcbsBadge('connecting', true).label).toBe('CONNECTING');
        expect(getWcbsBadge('error', true).label).toBe('OFFLINE');
        expect(getWcbsBadge('playing', false).label).toBe('OFFLINE');
        expect(getWcbsBadge('offline', true).label).toBe('OFFLINE');
    });
});
