import {
    contractDisplayLabel,
    contractNeedsBarrier,
    digitConfirmsContract,
    evaluateKforceSignal,
    extractLastDigit,
    normaliseContractType,
    normalisePipDecimals,
} from '../kforce-filter';

describe('K-FORCE contract-type filter', () => {
    describe('digit helpers', () => {
        it('reads the last digit with the Bot Builder rounding rule', () => {
            expect(extractLastDigit(1234.56, 2)).toBe(6);
            expect(extractLastDigit(1234.5, 2)).toBe(0);
            expect(extractLastDigit(2998.9945, 4)).toBe(5);
            expect(extractLastDigit(6401.23, 2)).toBe(3);
            expect(extractLastDigit(2999, 0)).toBe(9);
        });

        it('normalises both decimal counts and place values', () => {
            expect(normalisePipDecimals(2)).toBe(2);
            expect(normalisePipDecimals(4)).toBe(4);
            expect(normalisePipDecimals(0)).toBe(0);
            expect(normalisePipDecimals(0.01)).toBe(2);
            expect(normalisePipDecimals(0.0001)).toBe(4);
            expect(normalisePipDecimals(undefined)).toBe(2);
            expect(normalisePipDecimals(NaN)).toBe(2);
        });

        it('normalises contract type names', () => {
            expect(normaliseContractType(' digiteven ')).toBe('DIGITEVEN');
            expect(normaliseContractType(undefined)).toBe('');
        });
    });

    describe('digit confirmation per contract type', () => {
        it('EVEN accepts only even digits and skips odd digits', () => {
            [0, 2, 4, 6, 8].forEach(digit => expect(digitConfirmsContract('DIGITEVEN', digit)).toBe(true));
            [1, 3, 5, 7, 9].forEach(digit => expect(digitConfirmsContract('DIGITEVEN', digit)).toBe(false));
        });

        it('ODD accepts only odd digits', () => {
            [1, 3, 5, 7, 9].forEach(digit => expect(digitConfirmsContract('DIGITODD', digit)).toBe(true));
            [0, 2, 4, 6, 8].forEach(digit => expect(digitConfirmsContract('DIGITODD', digit)).toBe(false));
        });

        it('OVER n accepts digits above the barrier only', () => {
            expect(digitConfirmsContract('DIGITOVER', 6, 5)).toBe(true);
            expect(digitConfirmsContract('DIGITOVER', 5, 5)).toBe(false);
            expect(digitConfirmsContract('DIGITOVER', 4, 5)).toBe(false);
            expect(digitConfirmsContract('DIGITOVER', 6, null)).toBe(false);
        });

        it('UNDER n accepts digits below the barrier only', () => {
            expect(digitConfirmsContract('DIGITUNDER', 2, 3)).toBe(true);
            expect(digitConfirmsContract('DIGITUNDER', 3, 3)).toBe(false);
            expect(digitConfirmsContract('DIGITUNDER', 9, 3)).toBe(false);
        });

        it('MATCH n accepts exactly the barrier', () => {
            expect(digitConfirmsContract('DIGITMATCH', 7, 7)).toBe(true);
            expect(digitConfirmsContract('DIGITMATCH', 8, 7)).toBe(false);
        });

        it('DIFF n accepts every digit except the barrier', () => {
            expect(digitConfirmsContract('DIGITDIFF', 7, 7)).toBe(false);
            expect(digitConfirmsContract('DIGITDIFF', 0, 7)).toBe(true);
        });

        it('rejects unsupported contract types and invalid digits', () => {
            expect(digitConfirmsContract('CALL', 5)).toBe(false);
            expect(digitConfirmsContract('DIGITEVEN', 10)).toBe(false);
            expect(digitConfirmsContract('DIGITEVEN', -1)).toBe(false);
            expect(contractNeedsBarrier('DIGITOVER')).toBe(true);
            expect(contractNeedsBarrier('DIGITEVEN')).toBe(false);
            expect(contractDisplayLabel('DIGITUNDER', 3)).toBe('Under 3');
            expect(contractDisplayLabel('DIGITEVEN')).toBe('Even');
        });
    });

    describe('evaluateKforceSignal', () => {
        it('accepts an EVEN signal on an even digit when EVEN is selected', () => {
            const result = evaluateKforceSignal({
                selected_contract_type: 'DIGITEVEN',
                signal_contract_type: 'DIGITEVEN',
                digit: 4,
                barrier: null,
            });
            expect(result.eligible).toBe(true);
            expect(result.reason_code).toBe('digit_confirmed');
        });

        it('skips an ODD signal when EVEN is selected (contract mismatch)', () => {
            const result = evaluateKforceSignal({
                selected_contract_type: 'DIGITEVEN',
                signal_contract_type: 'DIGITODD',
                digit: 3,
                barrier: null,
            });
            expect(result.eligible).toBe(false);
            expect(result.reason_code).toBe('contract_mismatch');
            expect(result.reason).toContain('DIGITODD');
            expect(result.reason).toContain('DIGITEVEN');
        });

        it('skips an EVEN signal whose digit does not confirm EVEN', () => {
            const result = evaluateKforceSignal({
                selected_contract_type: 'DIGITEVEN',
                signal_contract_type: 'DIGITEVEN',
                digit: 3,
                barrier: null,
            });
            expect(result.eligible).toBe(false);
            expect(result.reason_code).toBe('digit_mismatch');
            expect(result.reason).toContain('Digit 3 does not confirm Even');
        });

        it('never buys without a digit', () => {
            const result = evaluateKforceSignal({
                selected_contract_type: 'DIGITEVEN',
                signal_contract_type: 'DIGITEVEN',
                digit: null,
                barrier: null,
            });
            expect(result.eligible).toBe(false);
            expect(result.reason_code).toBe('digit_unavailable');
        });

        it('checks the barrier for OVER and UNDER', () => {
            expect(
                evaluateKforceSignal({
                    selected_contract_type: 'DIGITOVER',
                    signal_contract_type: 'DIGITOVER',
                    digit: 7,
                    barrier: 5,
                }).eligible
            ).toBe(true);
            const equal = evaluateKforceSignal({
                selected_contract_type: 'DIGITOVER',
                signal_contract_type: 'DIGITOVER',
                digit: 5,
                barrier: 5,
            });
            expect(equal.eligible).toBe(false);
            expect(equal.reason_code).toBe('digit_mismatch');
            expect(equal.reason).toContain('Over 5');
            const missing = evaluateKforceSignal({
                selected_contract_type: 'DIGITUNDER',
                signal_contract_type: 'DIGITUNDER',
                digit: 2,
                barrier: null,
            });
            expect(missing.eligible).toBe(false);
            expect(missing.reason_code).toBe('barrier_missing');
        });

        it('requires a supported selected contract type', () => {
            expect(
                evaluateKforceSignal({ selected_contract_type: '', signal_contract_type: 'DIGITEVEN', digit: 2, barrier: null })
                    .reason_code
            ).toBe('no_selected_contract');
            expect(
                evaluateKforceSignal({ selected_contract_type: 'CALL', signal_contract_type: 'CALL', digit: 2, barrier: null })
                    .reason_code
            ).toBe('unsupported_selected_contract');
        });

        it('applies the MATCH and DIFF rules through the same entry point', () => {
            expect(
                evaluateKforceSignal({ selected_contract_type: 'DIGITMATCH', signal_contract_type: 'DIGITMATCH', digit: 2, barrier: 2 })
                    .eligible
            ).toBe(true);
            expect(
                evaluateKforceSignal({ selected_contract_type: 'DIGITMATCH', signal_contract_type: 'DIGITMATCH', digit: 4, barrier: 2 })
                    .reason_code
            ).toBe('digit_mismatch');
            expect(
                evaluateKforceSignal({ selected_contract_type: 'DIGITDIFF', signal_contract_type: 'DIGITDIFF', digit: 2, barrier: 2 })
                    .reason_code
            ).toBe('digit_mismatch');
            expect(
                evaluateKforceSignal({ selected_contract_type: 'DIGITDIFF', signal_contract_type: 'DIGITDIFF', digit: 7, barrier: 2 })
                    .eligible
            ).toBe(true);
        });
    });
});
