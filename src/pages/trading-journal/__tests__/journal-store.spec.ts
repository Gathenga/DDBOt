import {
    addManualEntry,
    applyContractUpdate,
    deleteManualEntry,
    endJournalSession,
    getActiveSession,
    getJournalKey,
    loadJournal,
    recordDerivPurchase,
    startJournalSession,
    TManualEntryInput,
    updateManualEntry,
    updateTradeNotes,
    validateManualEntry,
} from '../journal-store';
import { findActiveSession } from '../journal-utils';

const scope = 'CR123';

const manual = (overrides: Partial<TManualEntryInput> = {}): TManualEntryInput => ({
    symbol: '1HZ100V',
    contract_type: 'Rise',
    buy_price: '10',
    payout: '19',
    profit: '9',
    entry_at: '2026-12-01T10:00',
    exit_at: '2026-12-01T10:05',
    outcome: 'won',
    notes: 'my own trade',
    tags: 'test, outside',
    ...overrides,
});

const purchase = (contract_id = 5001) =>
    recordDerivPurchase(scope, {
        account: scope,
        currency: 'USD',
        contract_id,
        symbol: '1HZ100V',
        contract_type: 'CALL',
        buy_price: 10,
        payout: 19,
        source: 'manual-trader',
        now: Date.parse('2026-12-01T10:00:00Z'),
    });

beforeEach(() => {
    window.localStorage.clear();
});

describe('journal sessions in the store', () => {
    it('starts a session and saves it', () => {
        const result = startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 1000,
            starting_balance_source: 'deriv',
        });
        expect(result.ok).toBe(true);
        expect(loadJournal(scope).sessions).toHaveLength(1);
        expect(getActiveSession(scope)?.starting_balance).toBe(1000);
    });

    it('persists across a reload', () => {
        startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 1000,
            starting_balance_source: 'deriv',
        });
        // A new read has no memory of the first call.
        const reloaded = loadJournal(scope);
        expect(reloaded.sessions[0].status).toBe('active');
        expect(window.localStorage.getItem(getJournalKey(scope))).toContain('sessions');
    });

    it('refuses a second active session for the same account', () => {
        startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 1000,
            starting_balance_source: 'deriv',
        });
        const second = startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 500,
            starting_balance_source: 'manual',
        });
        expect(second.ok).toBe(false);
        if (!second.ok) expect(second.error).toContain('already has an active session');
        expect(loadJournal(scope).sessions).toHaveLength(1);
    });

    it('refuses a Deriv balance that is missing', () => {
        const result = startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: null,
            starting_balance_source: 'deriv',
        });
        expect(result.ok).toBe(false);
    });

    it('allows a session with an unknown starting balance', () => {
        const result = startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: null,
            starting_balance_source: 'unavailable',
        });
        expect(result.ok).toBe(true);
        expect(getActiveSession(scope)?.starting_balance).toBeNull();
    });

    it('ends the session and keeps it in history', () => {
        startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 1000,
            starting_balance_source: 'deriv',
        });
        const ended = endJournalSession(scope, { ending_balance: 1100, ending_balance_source: 'deriv', now: 2000 });
        expect(ended.ok).toBe(true);
        expect(getActiveSession(scope)).toBeNull();
        expect(loadJournal(scope).sessions[0]).toMatchObject({ status: 'completed', ending_balance: 1100 });
    });

    it('allows a closing balance to stay unavailable', () => {
        startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 1000,
            starting_balance_source: 'deriv',
        });
        endJournalSession(scope, { ending_balance: null, ending_balance_source: 'unavailable' });
        const saved = loadJournal(scope).sessions[0];
        expect(saved.ending_balance).toBeNull();
        expect(saved.ending_balance_source).toBe('unavailable');
    });

    it('does not end a session that does not exist', () => {
        const result = endJournalSession(scope, { ending_balance: 10, ending_balance_source: 'manual' });
        expect(result.ok).toBe(false);
    });

    it('keeps accounts apart', () => {
        startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 1000,
            starting_balance_source: 'deriv',
        });
        expect(loadJournal('CR999').sessions).toHaveLength(0);
        expect(findActiveSession(loadJournal('CR999').sessions, 'CR999')).toBeNull();
    });

    it('survives broken stored text', () => {
        window.localStorage.setItem(getJournalKey(scope), '{"sessions": [oops');
        expect(loadJournal(scope).sessions).toEqual([]);
        const result = startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 10,
            starting_balance_source: 'manual',
        });
        expect(result.ok).toBe(true);
    });
});

describe('journal automatic trade capture', () => {
    it('records a real purchase once', () => {
        const first = purchase();
        expect(first?.verified).toBe(true);
        expect(first?.outcome).toBe('open');
        expect(first?.profit).toBeNull();

        const second = purchase();
        expect(second?.id).toBe(first?.id);
        expect(loadJournal(scope).trades).toHaveLength(1);
    });

    it('attaches a purchase to the active session', () => {
        startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 1000,
            starting_balance_source: 'deriv',
        });
        const trade = purchase();
        expect(trade?.session_id).toBe(getActiveSession(scope)?.id);
    });

    it('does not create a win before Deriv settles the contract', () => {
        purchase();
        applyContractUpdate(scope, { contract_id: 5001, is_sold: false, status: 'open', profit: 4 }, 3000);
        const saved = loadJournal(scope).trades[0];
        expect(saved.outcome).toBe('open');
        expect(saved.profit).toBeNull();
        expect(saved.exit_at).toBeNull();
    });

    it('stores the real result when the contract settles', () => {
        purchase();
        applyContractUpdate(
            scope,
            { contract_id: 5001, is_sold: true, status: 'won', profit: 9, sell_time: 1764580000 },
            4000
        );
        const saved = loadJournal(scope).trades[0];
        expect(saved.outcome).toBe('won');
        expect(saved.profit).toBe(9);
        expect(saved.exit_at).toBe(1764580000000);
    });

    it('ignores a duplicate contract update', () => {
        purchase();
        const message = { contract_id: 5001, is_sold: true, status: 'lost', profit: -10, sell_time: 1764580000 };
        expect(applyContractUpdate(scope, message, 5000)).toBe(true);
        expect(applyContractUpdate(scope, message, 6000)).toBe(false);
        expect(loadJournal(scope).trades[0].profit).toBe(-10);
    });

    it('ignores a contract that the journal does not own', () => {
        expect(applyContractUpdate(scope, { contract_id: 999, is_sold: true, status: 'won', profit: 1 })).toBe(false);
    });

    it('keeps a settled result when a late open message arrives', () => {
        purchase();
        applyContractUpdate(scope, { contract_id: 5001, is_sold: true, status: 'won', profit: 9, sell_time: 1764580000 });
        applyContractUpdate(scope, { contract_id: 5001, is_sold: false, status: 'open' }, 9000);
        expect(loadJournal(scope).trades[0].outcome).toBe('won');
    });

    it('writes only one record for a repeated purchase event', () => {
        purchase(7001);
        purchase(7001);
        purchase(7001);
        expect(loadJournal(scope).trades.filter(trade => trade.contract_id === 7001)).toHaveLength(1);
    });
});

describe('journal manual entries', () => {
    it('validates the entry fields', () => {
        expect(validateManualEntry(manual())).toEqual([]);
        expect(validateManualEntry(manual({ symbol: '' }))).toContain('Enter the market or symbol.');
        expect(validateManualEntry(manual({ outcome: 'won', profit: '-2' }))).toContain(
            'A winning trade needs a profit above zero.'
        );
        expect(validateManualEntry(manual({ outcome: 'lost', profit: '2' }))).toContain(
            'A losing trade needs a profit below zero.'
        );
        expect(validateManualEntry(manual({ exit_at: '2026-11-01T10:00' }))).toContain(
            'The exit time cannot be before the entry time.'
        );
    });

    it('adds a manual entry that is clearly not verified', () => {
        const result = addManualEntry(scope, manual(), 'USD');
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.verified).toBe(false);
            expect(result.value.source).toBe('manual-entry');
            expect(result.value.tags).toEqual(['test', 'outside']);
        }
        expect(loadJournal(scope).trades).toHaveLength(1);
    });

    it('refuses an invalid manual entry', () => {
        const result = addManualEntry(scope, manual({ symbol: '   ' }), 'USD');
        expect(result.ok).toBe(false);
        expect(loadJournal(scope).trades).toHaveLength(0);
    });

    it('edits and deletes a manual entry', () => {
        const added = addManualEntry(scope, manual(), 'USD');
        if (!added.ok) throw new Error('entry was not added');

        const edited = updateManualEntry(scope, added.value.id, manual({ profit: '12', notes: 'changed' }));
        expect(edited.ok).toBe(true);
        expect(loadJournal(scope).trades[0].profit).toBe(12);
        expect(loadJournal(scope).trades[0].notes).toBe('changed');

        expect(deleteManualEntry(scope, added.value.id).ok).toBe(true);
        expect(loadJournal(scope).trades).toHaveLength(0);
    });

    it('protects a real Deriv trade from edits and deletion', () => {
        const trade = purchase();
        expect(trade).not.toBeNull();
        const verified_id = loadJournal(scope).trades[0].id;

        const edited = updateManualEntry(scope, verified_id, manual({ profit: '500' }));
        expect(edited.ok).toBe(false);
        const removed = deleteManualEntry(scope, verified_id);
        expect(removed.ok).toBe(false);
        expect(loadJournal(scope).trades).toHaveLength(1);
    });

    it('still allows notes and tags on a real Deriv trade', () => {
        purchase();
        const id = loadJournal(scope).trades[0].id;
        expect(updateTradeNotes(scope, id, 'watched the trend', 'trend, calm')).toBe(true);
        expect(loadJournal(scope).trades[0]).toMatchObject({
            notes: 'watched the trend',
            tags: ['trend', 'calm'],
        });
    });

    it('attaches a manual entry to the active session', () => {
        startJournalSession(scope, {
            account: scope,
            currency: 'USD',
            starting_balance: 100,
            starting_balance_source: 'manual',
        });
        addManualEntry(scope, manual(), 'USD');
        expect(loadJournal(scope).trades[0].session_id).toBe(getActiveSession(scope)?.id);
    });

    it('keeps the guest journal apart from an account journal', () => {
        addManualEntry('guest', manual(), 'USD');
        expect(loadJournal(scope).trades).toHaveLength(0);
        expect(loadJournal('guest').trades).toHaveLength(1);
    });
});
