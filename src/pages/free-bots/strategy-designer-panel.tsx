import React from 'react';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { addBot, getLibraryScope } from '@/pages/bot-builder/my-bots/bot-library';
import { createPersonalBot, isPersonalLibrarySignedIn } from '@/pages/bot-builder/my-bots/personal-bot-api';
import { saveXmlFile } from './marketplace-api';
import type { TXmlPreviewValidation } from './marketplace-shared';
import {
    buildStrategyXml,
    parseStrategyText,
    STRATEGY_CATEGORIES,
    STRATEGY_MARKETS,
    strategySummary,
    validateStrategy,
    type TExecutionSpeedMode,
    type TStrategyDesign,
    type TStrategySide,
} from './strategy-designer';
import './strategy-designer.scss';

const EXAMPLE_TEXT = `Bot name: SUPER OVER/UNDER BOT
Initial trade: OVER 2.
If the trade wins, continue with the configured strategy.
If the trade loses, recover using UNDER 7.
Market: Volatility 75 Index.
Duration: 1 tick. Stake: 1. Take profit: 5. Stop loss: 5.
Martingale multiplier: 2. Max recovery steps: 3. Max consecutive losses: 3. Session: 60 minutes.`;

type TStrategyApplyPayload = {
    name: string;
    description: string;
    category: string;
    markets: string[];
    contract_types: string[];
    risk: string;
    version: string;
    changelog: string;
    license: string;
    redistribution: string;
    price_type: string;
    price: string;
    stake: string;
    duration: string;
    xml: string;
    xml_name: string;
    validation: TXmlPreviewValidation | null;
};

type TStrategyDesignerCardProps = {
    signed_in: boolean;
    loginid?: string;
    validateXml: (xml: string, file_name: string) => TXmlPreviewValidation;
    onNotify: (text: string, tone?: 'ok' | 'error' | 'info') => void;
    onApplyToPublish: (payload: TStrategyApplyPayload) => void;
};

const defaultDesign = (): TStrategyDesign => {
    const base = parseStrategyText(EXAMPLE_TEXT.replace(/^Bot name:.*$/m, ''));
    return { ...base, name: 'SUPER OVER/UNDER BOT' };
};

const StrategyDesignerCard = ({ signed_in, loginid, validateXml, onNotify, onApplyToPublish }: TStrategyDesignerCardProps) => {
    const [plain, setPlain] = React.useState(EXAMPLE_TEXT);
    const [design, setDesign] = React.useState<TStrategyDesign>(defaultDesign);
    const [status, setStatus] = React.useState('');
    const [busy, setBusy] = React.useState('');

    const validation = React.useMemo(() => validateStrategy(design), [design]);
    const summary = React.useMemo(() => strategySummary(design), [design]);
    const xml = React.useMemo(() => buildStrategyXml(design, 'USD'), [design]);

    const setField = <K extends keyof TStrategyDesign>(key: K, value: TStrategyDesign[K]) =>
        setDesign(current => ({ ...current, [key]: value }));

    const parse = () => {
        const parsed = parseStrategyText(plain, {
            name: design.name,
            description: design.description || plain,
            category: design.category,
            version: design.version,
            changelog: design.changelog,
            license: design.license,
            redistribution: design.redistribution,
            price_type: design.price_type,
            price: design.price,
            risk: design.risk,
        });
        // Keep the explicit bot name line if the text has one.
        const name_match = /^bot\s*name\s*[:-]\s*(.+)$/im.exec(plain)?.[1]?.trim();
        setDesign({ ...parsed, name: (name_match || parsed.name).slice(0, 80) });
        setStatus('Strategy text parsed into editable rules. Review every rule before you save or publish.');
    };

    const makePayload = (): TStrategyApplyPayload => {
        const prepared = validateXml(xml, `${design.name || 'strategy-bot'}.xml`);
        return {
            name: design.name,
            description: design.description,
            category: design.category,
            markets: design.markets,
            contract_types: design.contract_types,
            risk: design.risk,
            version: design.version,
            changelog: design.changelog,
            license: design.license,
            redistribution: design.redistribution,
            price_type: design.price_type,
            price: design.price,
            stake: String(design.stake),
            duration: `${design.duration_ticks} tick${design.duration_ticks === 1 ? '' : 's'}`,
            xml,
            xml_name: `${design.name.replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '-') || 'strategy-bot'}.xml`,
            validation: prepared,
        };
    };

    const saveDraft = async () => {
        if (!validation.ok) {
            onNotify(validation.errors[0], 'error');
            return;
        }
        setBusy('draft');
        try {
            if (signed_in && loginid && isPersonalLibrarySignedIn()) {
                await createPersonalBot({
                    name: design.name,
                    xml,
                    description: design.description,
                    category: design.category,
                    folder: 'Drafts',
                    source: 'strategy-designer',
                });
                setStatus('Saved as a private draft in My Bot Library (folder: Drafts). It is NOT published.');
                botNotification('Draft saved privately. It is not published.', undefined, { type: 'success', autoClose: 4000 });
            } else {
                const saved = addBot(getLibraryScope(loginid), {
                    name: design.name,
                    xml,
                    description: design.description,
                    category: design.category,
                });
                if (!saved) throw new Error('The draft could not be saved on this device.');
                setStatus('Saved as a private draft on this device only. Sign in to sync drafts to your account.');
            }
            onNotify('Private draft saved. Publishing is a separate action.', 'ok');
        } catch (error) {
            onNotify((error as Error)?.message || 'The draft could not be saved.', 'error');
        } finally {
            setBusy('');
        }
    };

    const applyToPublish = () => {
        if (!validation.ok) {
            onNotify(validation.errors[0], 'error');
            return;
        }
        const payload = makePayload();
        if (payload.validation && !payload.validation.ok) {
            onNotify(payload.validation.errors[0] || 'The generated XML did not pass validation.', 'error');
            return;
        }
        onApplyToPublish(payload);
        setStatus('Copied into the Publish Bot form. Check the details, then press Publish bot to make it public.');
        onNotify('Strategy copied to the Publish Bot form. Nothing is published until you press Publish bot.', 'ok');
    };

    return (
        <section className='sd-card' data-testid='strategy-designer'>
            <div className='sd-card__head'>
                <div>
                    <span className='sd-card__kicker'>NEW · CREATE AND DESIGN A TRADING BOT</span>
                    <h2>Describe the strategy in plain English</h2>
                    <p>
                        The text is converted into editable trading rules and a real Deriv XML file. The strategy is
                        stored as structured data, not only as text. All existing Publish Bot options below stay the same.
                    </p>
                </div>
            </div>

            <div className='sd-step'>
                <h3>1. Strategy text</h3>
                <textarea
                    className='sd-textarea'
                    rows={7}
                    value={plain}
                    onChange={event => setPlain(event.target.value)}
                    aria-label='Plain English strategy'
                    data-testid='sd-plain-text'
                />
                <div className='sd-actions'>
                    <button type='button' className='mk-btn mk-btn--primary' onClick={parse} data-testid='sd-parse'>
                        Translate into trading rules
                    </button>
                    <span className='sd-muted'>Example: initial OVER 2, recover after a loss with UNDER 7. You can edit every rule after parsing.</span>
                </div>
            </div>

            <div className='sd-step'>
                <h3>2. Bot identity and publishing details</h3>
                <div className='mk-form__grid sd-grid'>
                    <label>
                        Bot name *
                        <input value={design.name} onChange={event => setField('name', event.target.value)} maxLength={80} data-testid='sd-name' />
                    </label>
                    <label>
                        Trading category *
                        <select value={design.category} onChange={event => setField('category', event.target.value)}>
                            {STRATEGY_CATEGORIES.map(item => (
                                <option key={item} value={item}>
                                    {item}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className='mk-form__full'>
                        Description *
                        <textarea
                            rows={3}
                            value={design.description}
                            onChange={event => setField('description', event.target.value)}
                            maxLength={2000}
                            placeholder='Explain the strategy and its risks (at least 20 characters).'
                        />
                    </label>
                    <label>
                        Risk classification *
                        <select value={design.risk} onChange={event => setField('risk', event.target.value as TStrategyDesign['risk'])}>
                            <option value='Low'>Low risk</option>
                            <option value='Medium'>Medium risk</option>
                            <option value='High'>High risk</option>
                        </select>
                    </label>
                    <label>
                        Version *
                        <input value={design.version} onChange={event => setField('version', event.target.value)} maxLength={20} />
                    </label>
                    <label>
                        Licence *
                        <select value={design.license} onChange={event => setField('license', event.target.value)}>
                            {['MIT', 'Apache-2.0', 'GPL-3.0', 'CC-BY-4.0', 'All rights reserved', 'Custom'].map(item => (
                                <option key={item} value={item}>
                                    {item}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        Redistribution *
                        <select value={design.redistribution} onChange={event => setField('redistribution', event.target.value)}>
                            <option value='allowed'>Others may share this bot</option>
                            <option value='allowed_with_attribution'>Others may share it with creator credit</option>
                            <option value='not_allowed'>Others may not redistribute this bot</option>
                        </select>
                    </label>
                    <label>
                        Publishing preference *
                        <select
                            value={design.price_type}
                            onChange={event => setField('price_type', event.target.value as TStrategyDesign['price_type'])}
                        >
                            <option value='free'>Free</option>
                            <option value='paid'>Paid (payments not enabled yet)</option>
                        </select>
                    </label>
                    {design.price_type === 'paid' && (
                        <label>
                            Price (USD) *
                            <input value={design.price} onChange={event => setField('price', event.target.value)} inputMode='decimal' placeholder='25' />
                        </label>
                    )}
                    <label className='mk-form__full'>
                        Changelog
                        <textarea rows={2} value={design.changelog} onChange={event => setField('changelog', event.target.value)} maxLength={2000} />
                    </label>
                </div>
            </div>

            <div className='sd-step'>
                <h3>3. Structured trading rules</h3>
                <div className='mk-form__grid sd-grid'>
                    <label>
                        Market *
                        <select
                            value={design.market.symbol}
                            onChange={event => {
                                const market = STRATEGY_MARKETS.find(item => item.symbol === event.target.value) ?? STRATEGY_MARKETS[0];
                                setDesign(current => ({ ...current, market, markets: [market.name] }));
                            }}
                            data-testid='sd-market'
                        >
                            {STRATEGY_MARKETS.map(market => (
                                <option key={market.symbol} value={market.symbol}>
                                    {market.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        Contract type *
                        <input
                            value={design.initial.side === 'over' ? 'DIGITOVER' : 'DIGITUNDER'}
                            readOnly
                            aria-readonly='true'
                            title='The contract type follows the initial OVER or UNDER rule.'
                        />
                    </label>
                    <label>
                        Initial trade side *
                        <select
                            value={design.initial.side}
                            onChange={event =>
                                setDesign(current => {
                                    const side = event.target.value as TStrategySide;
                                    const contract = side === 'over' ? 'DIGITOVER' : 'DIGITUNDER';
                                    return {
                                        ...current,
                                        initial: { ...current.initial, side },
                                        contract_types: [contract],
                                    };
                                })
                            }
                            data-testid='sd-initial-side'
                        >
                            <option value='over'>OVER</option>
                            <option value='under'>UNDER</option>
                        </select>
                    </label>
                    <label>
                        Initial barrier (digit) *
                        <input
                            type='number'
                            min='0'
                            max='9'
                            step='1'
                            value={design.initial.barrier}
                            onChange={event => setField('initial', { ...design.initial, barrier: Number(event.target.value) })}
                            data-testid='sd-initial-barrier'
                        />
                    </label>
                    <label>
                        Recovery rule
                        <select
                            value={design.recovery ? 'on' : 'off'}
                            onChange={event =>
                                setDesign(current => ({
                                    ...current,
                                    recovery: event.target.value === 'on' ? current.recovery ?? { side: 'under', barrier: 7 } : null,
                                }))
                            }
                        >
                            <option value='on'>Recover after losses</option>
                            <option value='off'>No recovery rule</option>
                        </select>
                    </label>
                    {design.recovery && (
                        <>
                            <label>
                                Recovery side *
                                <select
                                    value={design.recovery.side}
                                    onChange={event => setField('recovery', { ...design.recovery!, side: event.target.value as TStrategySide })}
                                    data-testid='sd-recovery-side'
                                >
                                    <option value='over'>OVER</option>
                                    <option value='under'>UNDER</option>
                                </select>
                            </label>
                            <label>
                                Recovery barrier (digit) *
                                <input
                                    type='number'
                                    min='0'
                                    max='9'
                                    step='1'
                                    value={design.recovery.barrier}
                                    onChange={event => setField('recovery', { ...design.recovery!, barrier: Number(event.target.value) })}
                                    data-testid='sd-recovery-barrier'
                                />
                            </label>
                            <label>
                                Start recovery after N losses
                                <input
                                    type='number'
                                    min='1'
                                    max='20'
                                    step='1'
                                    value={design.recovery_after_losses}
                                    onChange={event => setField('recovery_after_losses', Number(event.target.value))}
                                />
                            </label>
                        </>
                    )}
                    <label>
                        Duration (ticks) *
                        <input
                            type='number'
                            min='1'
                            max='10'
                            step='1'
                            value={design.duration_ticks}
                            onChange={event => setField('duration_ticks', Number(event.target.value))}
                            data-testid='sd-duration'
                        />
                    </label>
                    <label>
                        Initial stake *
                        <input
                            type='number'
                            min='0.01'
                            step='0.01'
                            value={design.stake}
                            onChange={event => setField('stake', Number(event.target.value))}
                            data-testid='sd-stake'
                        />
                    </label>
                    <label>
                        Take profit (account currency)
                        <input type='number' min='0' step='0.01' value={design.take_profit} onChange={event => setField('take_profit', Number(event.target.value))} />
                    </label>
                    <label>
                        Stop loss (account currency)
                        <input type='number' min='0' step='0.01' value={design.stop_loss} onChange={event => setField('stop_loss', Number(event.target.value))} />
                    </label>
                    <label>
                        Martingale multiplier *
                        <input
                            type='number'
                            min='1.01'
                            max='3'
                            step='0.01'
                            value={design.martingale_multiplier}
                            onChange={event => setField('martingale_multiplier', Number(event.target.value))}
                            data-testid='sd-multiplier'
                        />
                    </label>
                    <label>
                        Maximum recovery steps *
                        <input
                            type='number'
                            min='1'
                            max='10'
                            step='1'
                            value={design.max_recovery_steps}
                            onChange={event => setField('max_recovery_steps', Number(event.target.value))}
                            data-testid='sd-max-recovery'
                        />
                    </label>
                    <label>
                        Maximum consecutive losses *
                        <input
                            type='number'
                            min='1'
                            max='50'
                            step='1'
                            value={design.max_consecutive_losses}
                            onChange={event => setField('max_consecutive_losses', Number(event.target.value))}
                        />
                    </label>
                    <label>
                        Maximum stake *
                        <input type='number' min='0.01' step='0.01' value={design.max_stake} onChange={event => setField('max_stake', Number(event.target.value))} />
                    </label>
                    <label>
                        Maximum total exposure *
                        <input
                            type='number'
                            min='0.01'
                            step='0.01'
                            value={design.max_total_exposure}
                            onChange={event => setField('max_total_exposure', Number(event.target.value))}
                        />
                    </label>
                    <label>
                        Session limit (minutes) *
                        <input type='number' min='1' max='1440' step='1' value={design.session_minutes} onChange={event => setField('session_minutes', Number(event.target.value))} />
                    </label>
                    <label>
                        Execution speed *
                        <select
                            value={design.execution_speed}
                            onChange={event => setField('execution_speed', event.target.value as TExecutionSpeedMode)}
                            data-testid='sd-speed'
                        >
                            <option value='fast'>FAST — earliest valid purchase after a signal</option>
                            <option value='balanced'>BALANCED — validation and reliability</option>
                            <option value='conservative'>CONSERVATIVE — extra validation before purchase</option>
                        </select>
                    </label>
                </div>
                <p className='sd-muted'>
                    Supported contract types: DIGITOVER and DIGITUNDER only. Supported markets: synthetic volatility
                    indices. Martingale increases the stake after a loss and can lose your balance quickly. No strategy
                    can guarantee a win.
                </p>
            </div>

            <div className='sd-step'>
                <h3>4. Validation and strategy preview</h3>
                <div className='sd-preview' data-testid='sd-preview'>
                    <ul className='sd-summary'>
                        {summary.map(line => (
                            <li key={line}>{line}</li>
                        ))}
                    </ul>
                    {validation.errors.length > 0 && (
                        <div className='mk-alert mk-alert--error' role='alert' data-testid='sd-errors'>
                            <strong>Fix these before saving or publishing:</strong>
                            <ul className='sd-list'>
                                {validation.errors.map(item => (
                                    <li key={item}>{item}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {validation.warnings.length > 0 && (
                        <div className='mk-alert mk-alert--warn' data-testid='sd-warnings'>
                            <strong>Warnings:</strong>
                            <ul className='sd-list'>
                                {validation.warnings.map(item => (
                                    <li key={item}>{item}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {validation.ok && (
                        <div className='mk-alert mk-alert--ok' data-testid='sd-valid'>
                            Strategy is valid. The XML is compatible with the Bot Builder.
                        </div>
                    )}
                </div>
                <div className='sd-actions'>
                    <button type='button' className='mk-btn' onClick={saveDraft} disabled={!validation.ok || busy === 'draft'} data-testid='sd-save-draft'>
                        {busy === 'draft' ? 'Saving…' : 'Save as private draft'}
                    </button>
                    <button
                        type='button'
                        className='mk-btn'
                        onClick={() => saveXmlFile(`${design.name.replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '-') || 'strategy-bot'}.xml`, xml)}
                        disabled={!validation.ok}
                        data-testid='sd-export-xml'
                    >
                        Export XML
                    </button>
                    <button type='button' className='mk-btn mk-btn--primary' onClick={applyToPublish} disabled={!validation.ok} data-testid='sd-apply-publish'>
                        Copy to Publish Bot form
                    </button>
                </div>
                <details className='sd-xml'>
                    <summary>Inspect generated XML and structured manifest</summary>
                    <pre>{xml}</pre>
                </details>
                {status && (
                    <p className='sd-status' role='status'>
                        {status}
                    </p>
                )}
            </div>
        </section>
    );
};

export default StrategyDesignerCard;
