import React from 'react';
import { localize } from '@deriv-com/translations';
import BulkTrader from './bulk-trader';
import ManualTrader from './manual-trader';
import RiskCalculator from './risk-calculator';
import { TOOL_TABS, TToolTab } from './trading-tools-utils';
import './trading-tools.scss';

const TradingTools = () => {
    const [active, setActive] = React.useState<TToolTab>('bulk');
    const active_tab = TOOL_TABS.find(item => item.id === active) ?? TOOL_TABS[0];

    return (
        <section className='trading-tools' aria-label={localize('Advanced trading tools')}>
            <header className='trading-tools__head'>
                <div className='trading-tools__titles'>
                    <h2>{localize('Advanced trading tools')}</h2>
                    <p>{active_tab.description}</p>
                </div>

                <div className='trading-tools__tabs' role='tablist' aria-label={localize('Trading tools')}>
                    {TOOL_TABS.map(item => (
                        <button
                            key={item.id}
                            type='button'
                            role='tab'
                            id={`tool-tab-${item.id}`}
                            aria-selected={active === item.id}
                            aria-controls={`tool-panel-${item.id}`}
                            className={`trading-tools__tab ${active === item.id ? 'is-active' : ''}`}
                            onClick={() => setActive(item.id)}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
            </header>

            <div className='trading-tools__safety' role='note'>
                {localize(
                    'Safety: no trade is sent without your explicit confirmation. Prices, payouts and balances always come from Deriv.'
                )}
            </div>

            <div className='trading-tools__body'>
                <div
                    role='tabpanel'
                    id='tool-panel-bulk'
                    aria-labelledby='tool-tab-bulk'
                    hidden={active !== 'bulk'}
                >
                    <BulkTrader />
                </div>
                <div
                    role='tabpanel'
                    id='tool-panel-risk'
                    aria-labelledby='tool-tab-risk'
                    hidden={active !== 'risk'}
                >
                    <RiskCalculator />
                </div>
                <div
                    role='tabpanel'
                    id='tool-panel-manual'
                    aria-labelledby='tool-tab-manual'
                    hidden={active !== 'manual'}
                >
                    <ManualTrader />
                </div>
            </div>
        </section>
    );
};

export default TradingTools;
