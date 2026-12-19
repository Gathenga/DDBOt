import { api_base } from '@/external/bot-skeleton';
import { applyContractUpdate, getJournalScope } from '@/pages/trading-journal/journal-store';
import { fetchTicks } from './analysis-api';
import { revalidateSignal, type TSignal } from './signal-engine';

export type TExecutionSpeedMode = 'fast' | 'balanced' | 'conservative';

export type TSignalTradeSettings = {
    stake: string;
    take_profit: string;
    stop_loss: string;
    execution_speed: TExecutionSpeedMode;
    martingale_enabled: boolean;
    martingale_multiplier: string;
    martingale_max_progression: string;
    max_trades: string;
    max_consecutive_losses: string;
    max_consecutive_wins: string;
    continuous: boolean;
    expiry_handling: 'stop_now' | 'settle_open';
};

export const DEFAULT_SIGNAL_TRADE_SETTINGS: TSignalTradeSettings = {
    stake: '1',
    take_profit: '5',
    stop_loss: '5',
    execution_speed: 'balanced',
    martingale_enabled: false,
    martingale_multiplier: '2',
    martingale_max_progression: '3',
    max_trades: '5',
    max_consecutive_losses: '3',
    max_consecutive_wins: '3',
    continuous: true,
    expiry_handling: 'stop_now',
};

export type TValidatedSignalSettings = {
    stake: number;
    take_profit: number | null;
    stop_loss: number | null;
    execution_speed: TExecutionSpeedMode;
    martingale_enabled: boolean;
    martingale_multiplier: number;
    martingale_max_progression: number;
    max_trades: number;
    max_consecutive_losses: number;
    max_consecutive_wins: number;
    continuous: boolean;
    expiry_handling: 'stop_now' | 'settle_open';
    max_potential_stake: number;
};

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** Validate the popup settings. Stake is always in the Deriv account-native currency. */
export const validateSignalTradeSettings = (
    settings: TSignalTradeSettings,
    balance: number
): { ok: true; value: TValidatedSignalSettings } | { ok: false; errors: string[] } => {
    const errors: string[] = [];
    const stake = Number(settings.stake);
    const take_profit = settings.take_profit.trim() === '' ? null : Number(settings.take_profit);
    const stop_loss = settings.stop_loss.trim() === '' ? null : Number(settings.stop_loss);
    const multiplier = Number(settings.martingale_multiplier);
    const max_progression = Number(settings.martingale_max_progression);
    const max_trades = Number(settings.max_trades);
    const max_losses = Number(settings.max_consecutive_losses);
    const max_wins = Number(settings.max_consecutive_wins);

    if (!Number.isFinite(stake) || stake <= 0) errors.push('Enter a stake greater than 0.');
    else if (Math.round(stake * 100) !== stake * 100) errors.push('Use at most 2 decimal places for the stake.');
    else if (Number.isFinite(balance) && balance > 0 && stake > balance) {
        errors.push('The stake is more than the account balance.');
    }
    if (take_profit !== null && (!Number.isFinite(take_profit) || take_profit < 0)) {
        errors.push('Take profit must be 0 or more. Leave it empty to disable it.');
    }
    if (stop_loss !== null && (!Number.isFinite(stop_loss) || stop_loss < 0)) {
        errors.push('Stop loss must be 0 or more. Leave it empty to disable it.');
    }
    if (settings.martingale_enabled) {
        if (!Number.isFinite(multiplier) || multiplier <= 1)
            errors.push('Martingale multiplier must be greater than 1.');
        if (multiplier > 3) errors.push('Martingale multiplier cannot be more than 3.');
        if (!Number.isInteger(max_progression) || max_progression < 1 || max_progression > 10) {
            errors.push('Maximum martingale progression must be a whole number from 1 to 10.');
        }
    }
    if (!Number.isInteger(max_trades) || max_trades < 1 || max_trades > 50) {
        errors.push('Number of trades must be a whole number from 1 to 50.');
    }
    if (!Number.isInteger(max_losses) || max_losses < 1 || max_losses > 50) {
        errors.push('Maximum consecutive losses must be a whole number from 1 to 50.');
    }
    if (!Number.isInteger(max_wins) || max_wins < 1 || max_wins > 50) {
        errors.push('Maximum consecutive wins must be a whole number from 1 to 50.');
    }
    const speed: TExecutionSpeedMode =
        settings.execution_speed === 'fast' || settings.execution_speed === 'conservative'
            ? settings.execution_speed
            : 'balanced';

    let max_potential_stake = Number.isFinite(stake) ? stake : 0;
    if (
        settings.martingale_enabled &&
        Number.isFinite(stake) &&
        Number.isFinite(multiplier) &&
        Number.isInteger(max_progression)
    ) {
        max_potential_stake = round2(stake * multiplier ** Math.max(0, max_progression));
        if (!Number.isFinite(max_potential_stake)) {
            errors.push('The martingale settings produce an invalid stake.');
        } else if (Number.isFinite(balance) && balance > 0 && max_potential_stake > balance) {
            errors.push(
                `The maximum martingale stake (${max_potential_stake.toFixed(2)}) is more than the account balance.`
            );
        }
        // Stop loss limits the session profit/loss, not one stake. The execution
        // loop stops as soon as the settled total reaches the stop loss, so a
        // valid martingale is not rejected when the last step is above it.
    }

    if (errors.length) return { ok: false, errors };
    return {
        ok: true,
        value: {
            stake: round2(stake),
            take_profit: take_profit === null ? null : round2(take_profit),
            stop_loss: stop_loss === null ? null : round2(stop_loss),
            execution_speed: speed,
            martingale_enabled: settings.martingale_enabled,
            martingale_multiplier: multiplier,
            martingale_max_progression: max_progression,
            max_trades,
            max_consecutive_losses: max_losses,
            max_consecutive_wins: max_wins,
            continuous: settings.continuous,
            expiry_handling: settings.expiry_handling,
            max_potential_stake: round2(max_potential_stake),
        },
    };
};

export const stakeForStep = (settings: TValidatedSignalSettings, step: number): number =>
    round2(settings.stake * (settings.martingale_enabled ? settings.martingale_multiplier ** step : 1));

/** Revalidate the selected signal with brand new real ticks. */
export const revalidateBeforeExecution = async (signal: TSignal) => {
    try {
        const fresh = await fetchTicks(signal.symbol, signal.window_size, true);
        return revalidateSignal(signal, fresh, Date.now());
    } catch (error) {
        return { ok: false as const, reason: (error as Error)?.message || 'Fresh live ticks could not be loaded.' };
    }
};

export type TSettledContract = {
    contract_id: number;
    status: string;
    outcome: 'won' | 'lost' | 'unknown';
    profit: number | null;
    payout: number | null;
    buy_price: number | null;
    entry_spot: number | null;
    exit_tick: number | null;
};

const readNumber = (value: unknown): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

/** Read the real Deriv balance for the active account. */
export const fetchLiveBalance = async (): Promise<number | null> => {
    const api = api_base.api;
    if (!api) return null;
    try {
        // The authorised socket is already bound to the active account.
        const response = (await api.send({ balance: 1 })) as {
            balance?: { balance?: unknown };
            error?: unknown;
        };
        if (response?.error) return null;
        return readNumber(response?.balance?.balance);
    } catch {
        return null;
    }
};

/**
 * Poll Deriv for the real contract settlement. Only a sold contract returns a
 * result. A timeout is reported as unknown, never as a win or loss.
 */
export const waitForContractSettlement = async (
    contract_id: number,
    account: string,
    timeout_ms = 180000
): Promise<{ ok: true; settlement: TSettledContract } | { ok: false; error: string }> => {
    const api = api_base.api;
    if (!api) return { ok: false, error: 'Deriv is not connected. The contract status cannot be checked.' };
    const started = Date.now();
    let last_status = 'open';

    while (Date.now() - started < timeout_ms) {
        try {
            const response = (await api.send({ proposal_open_contract: 1, contract_id })) as {
                proposal_open_contract?: Record<string, unknown>;
                error?: { message?: string };
            };
            if (response?.error) {
                return { ok: false, error: response.error.message || 'Deriv did not return the contract status.' };
            }
            const raw = response?.proposal_open_contract;
            if (!raw) return { ok: false, error: 'Deriv did not return the contract status.' };
            last_status = typeof raw.status === 'string' ? raw.status : last_status;
            const is_sold = raw.is_sold === true || raw.is_sold === 1 || ['won', 'lost', 'sold'].includes(last_status);
            if (is_sold) {
                const status = typeof raw.status === 'string' ? raw.status : last_status;
                const outcome = status === 'won' ? 'won' : status === 'lost' ? 'lost' : 'unknown';
                const profit = readNumber(raw.profit);
                const settlement: TSettledContract = {
                    contract_id,
                    status,
                    outcome,
                    profit,
                    payout: readNumber(raw.payout),
                    buy_price: readNumber(raw.buy_price),
                    entry_spot: readNumber(raw.entry_spot),
                    exit_tick: readNumber(raw.exit_tick),
                };
                applyContractUpdate(getJournalScope(account), raw);
                return { ok: true, settlement };
            }
        } catch {
            // A temporary request failure is retried until the timeout.
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
    }

    return {
        ok: false,
        error: `The contract did not settle within the wait time. Its last status was ${last_status}. Check the contract in Deriv.`,
    };
};
