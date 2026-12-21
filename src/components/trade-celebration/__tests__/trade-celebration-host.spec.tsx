import React from 'react';
import { act, render, screen } from '@testing-library/react';
import {
    dismissCelebration,
    notifyBulkSummary,
    notifyContractSettled,
    resetCelebrationState,
    setCelebrationSoundSettings,
} from '../trade-celebration';

jest.mock('@/utils/display-currency', () => ({
    formatNativeAmount: (amount: number) => `${amount.toFixed(2)} USD`,
    useDisplayMoney: () => ({
        display_currency: 'USD',
        formatSignedInDisplay: (amount: number) =>
            `${amount > 0 ? '+' : amount < 0 ? '−' : ''}$${Math.abs(amount).toFixed(2)}`,
        formatNative: (amount: number | null | undefined) =>
            amount === null || amount === undefined ? '—' : `${amount.toFixed(2)} USD`,
    }),
}));

import TradeCelebrationHost from '../trade-celebration-host';

describe('TradeCelebrationHost', () => {
    beforeEach(() => {
        window.localStorage.clear();
        resetCelebrationState();
        setCelebrationSoundSettings({ win_sound: false, loss_sound: false, volume: 0.6 });
    });

    it('shows a win with the actual confirmed profit, trophy and golden confetti', () => {
        render(<TradeCelebrationHost />);
        act(() => {
            notifyContractSettled({
                contract_id: 9001,
                outcome: 'won',
                profit: 10,
                currency: 'USD',
                market_name: 'Volatility 10 Index',
                rule_label: 'OVER 2',
            });
        });
        const card = screen.getByTestId('trade-celebration');
        expect(card).toHaveAttribute('data-outcome', 'won');
        expect(card).toHaveClass('tcel__card--win');
        expect(screen.getByText('WIN!')).toBeInTheDocument();
        expect(screen.getByTestId('trade-celebration-amount')).toHaveTextContent('+$10.00');
        expect(screen.getByText('TRADE RESULT: WON')).toBeInTheDocument();
        expect(card.querySelector('.tcel__emblem--trophy')).not.toBeNull();
        expect(card.querySelectorAll('.tcel__confetti i').length).toBeGreaterThan(0);
        expect(screen.getByText(/Contract 9001/)).toBeInTheDocument();
    });

    it('shows a separate loss notification with the real loss and no confetti', () => {
        render(<TradeCelebrationHost />);
        act(() => {
            notifyContractSettled({ contract_id: 9002, outcome: 'lost', profit: -1.5, currency: 'USD' });
        });
        const card = screen.getByTestId('trade-celebration');
        expect(card).toHaveAttribute('data-outcome', 'lost');
        expect(card).toHaveClass('tcel__card--loss');
        expect(screen.getByText('LOSS')).toBeInTheDocument();
        expect(screen.getByTestId('trade-celebration-amount')).toHaveTextContent('−$1.50');
        expect(screen.getByText('TRADE RESULT: LOST')).toBeInTheDocument();
        expect(card.querySelector('.tcel__emblem--loss')).not.toBeNull();
        expect(card.querySelectorAll('.tcel__confetti i').length).toBe(0);
    });

    it('moves to the next queued settlement independently and then clears', () => {
        render(<TradeCelebrationHost />);
        act(() => {
            notifyContractSettled({ contract_id: 9003, outcome: 'won', profit: 1.2, currency: 'USD' });
            notifyContractSettled({ contract_id: 9004, outcome: 'lost', profit: -1, currency: 'USD' });
            // Duplicate settlement of contract 9003 must not be queued again.
            notifyContractSettled({ contract_id: 9003, outcome: 'won', profit: 1.2, currency: 'USD' });
        });
        expect(screen.getByTestId('trade-celebration')).toHaveAttribute('data-outcome', 'won');
        act(() => dismissCelebration());
        expect(screen.getByTestId('trade-celebration')).toHaveAttribute('data-outcome', 'lost');
        expect(screen.getByTestId('trade-celebration-amount')).toHaveTextContent('−$1.00');
        act(() => dismissCelebration());
        expect(screen.queryByTestId('trade-celebration')).toBeNull();
    });

    it('shows the final bulk summary with correct counts and net profit', () => {
        render(<TradeCelebrationHost />);
        act(() => {
            notifyBulkSummary({
                batch_id: 'bulk-test-1',
                won: 2,
                lost: 1,
                settled: 3,
                total_profit: 1.9,
                currency: 'USD',
            });
        });
        const summary = screen.getByTestId('trade-celebration-summary');
        expect(summary).toHaveTextContent('BULK TRADE SUMMARY');
        expect(summary).toHaveTextContent('+$1.90');
        expect(summary).toHaveTextContent('All 3 contracts settled');
    });
});
