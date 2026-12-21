import {
    CELEBRATION_SOUND_KEY,
    DEFAULT_CELEBRATION_SOUND,
    dismissCelebration,
    getCelebrationSnapshot,
    getCelebrationSoundSettings,
    notifyBulkSummary,
    notifyContractSettled,
    resetCelebrationState,
    setCelebrationSoundSettings,
} from '../trade-celebration';

const getLatest = () => getCelebrationSnapshot().current;

describe('trade celebration store', () => {
    beforeEach(() => {
        window.localStorage.clear();
        resetCelebrationState();
    });

    it('keeps both celebration sounds disabled by default', () => {
        expect(getCelebrationSoundSettings()).toEqual(DEFAULT_CELEBRATION_SOUND);
        expect(getCelebrationSoundSettings().win_sound).toBe(false);
        expect(getCelebrationSoundSettings().loss_sound).toBe(false);
    });

    it('saves toggles and clamps the volume', () => {
        setCelebrationSoundSettings({ win_sound: true, loss_sound: true, volume: 4 });
        expect(getCelebrationSoundSettings()).toEqual({ win_sound: true, loss_sound: true, volume: 1 });
        expect(window.localStorage.getItem(CELEBRATION_SOUND_KEY)).toContain('"win_sound":true');
        expect(setCelebrationSoundSettings({ volume: -1 }).volume).toBe(0);
    });

    it('ignores open, unknown and duplicate contracts', () => {
        expect(notifyContractSettled({ contract_id: 101, outcome: 'open', profit: null, currency: 'USD' })).toBe(false);
        expect(notifyContractSettled({ contract_id: 102, outcome: 'unknown', profit: 0, currency: 'USD' })).toBe(false);
        expect(notifyContractSettled({ contract_id: 103, outcome: 'won', profit: 9.5, currency: 'USD' })).toBe(true);
        // The same contract settling again must not trigger another celebration.
        expect(notifyContractSettled({ contract_id: 103, outcome: 'won', profit: 9.5, currency: 'USD' })).toBe(false);
    });

    it('uses the actual contract profit and currency for win and loss', () => {
        notifyContractSettled({ contract_id: 201, outcome: 'won', profit: 12.34, currency: 'KES' });
        expect(getLatest()).toMatchObject({
            kind: 'result',
            contract_id: 201,
            outcome: 'won',
            profit: 12.34,
            currency: 'KES',
        });
        dismissCelebration();
        notifyContractSettled({ contract_id: 202, outcome: 'lost', profit: -1.5, currency: 'USD' });
        expect(getLatest()).toMatchObject({
            kind: 'result',
            contract_id: 202,
            outcome: 'lost',
            profit: -1.5,
            currency: 'USD',
        });
    });

    it('queues several confirmed settlements independently and never duplicates one', () => {
        expect(notifyContractSettled({ contract_id: 301, outcome: 'won', profit: 1.2, currency: 'USD' })).toBe(true);
        expect(notifyContractSettled({ contract_id: 302, outcome: 'lost', profit: -1, currency: 'USD' })).toBe(true);
        expect(notifyContractSettled({ contract_id: 302, outcome: 'lost', profit: -1, currency: 'USD' })).toBe(false);
        expect(getLatest()).toMatchObject({ contract_id: 301 });
        dismissCelebration();
        expect(getLatest()).toMatchObject({ contract_id: 302, outcome: 'lost', profit: -1 });
        dismissCelebration();
        expect(getLatest()).toBeNull();
    });

    it('shows one final bulk summary per batch', () => {
        const summary = {
            batch_id: 'batch-1',
            won: 2,
            lost: 1,
            settled: 3,
            total_profit: 1.9,
            currency: 'USD',
        };
        expect(notifyBulkSummary(summary)).toBe(true);
        expect(notifyBulkSummary(summary)).toBe(false);
        expect(getLatest()).toMatchObject({ kind: 'bulk_summary', ...summary });
        // A settled count of zero is never a summary.
        expect(
            notifyBulkSummary({
                batch_id: 'batch-2',
                won: 0,
                lost: 0,
                settled: 0,
                total_profit: 0,
                currency: 'USD',
            })
        ).toBe(false);
    });
});
