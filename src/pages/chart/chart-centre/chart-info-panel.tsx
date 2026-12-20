import { localize } from '@deriv-com/translations';
import { formatPrice, formatTickTime, TChartLastTick, TChartMarket, timeframeLabel } from './chart-utils';

type TChartInfoPanel = {
    market?: TChartMarket;
    symbol?: string;
    granularity?: number;
    chart_type?: string;
    connection_label: string;
    connection_tone: string;
    data_text: string;
    last_tick: TChartLastTick | null;
};

const ChartInfoPanel = ({
    market,
    symbol,
    granularity,
    chart_type,
    connection_label,
    connection_tone,
    data_text,
    last_tick,
}: TChartInfoPanel) => (
    <section className='chart-info' aria-label={localize('Market information')}>
        <div className='chart-info__head'>
            <div>
                <h3>{market?.name ?? symbol ?? localize('No market')}</h3>
                <span>
                    {market ? `${market.symbol} · ${market.market_label}` : localize('Choose a market to start')}
                </span>
            </div>
            <span className={`chart-info__badge is-${connection_tone}`}>{connection_label}</span>
        </div>

        <dl className='chart-info__facts'>
            <div>
                <dt>{localize('Timeframe')}</dt>
                <dd>{timeframeLabel(granularity)}</dd>
            </div>
            <div>
                <dt>{localize('Chart type')}</dt>
                <dd>{chart_type ? chart_type[0].toUpperCase() + chart_type.slice(1) : '—'}</dd>
            </div>
            <div>
                <dt>{localize('Market status')}</dt>
                <dd>{market ? (market.is_open ? localize('Open') : localize('Closed')) : '—'}</dd>
            </div>
            <div>
                <dt>{localize('Last tick')}</dt>
                <dd>
                    {last_tick ? formatPrice(last_tick.price, market?.pip ?? 0) : '—'}
                    {last_tick && <small>{formatTickTime(last_tick.epoch)}</small>}
                </dd>
            </div>
        </dl>

        <p className='chart-info__note'>
            {last_tick
                ? data_text.startsWith('Live ticks')
                    ? localize('Last market update: the price and time above come from the live Deriv stream.')
                    : localize('Last market update: this tick is old and is not a live price. Wait for a fresh tick.')
                : localize('No tick is available for this selection. The chart shows only data that Deriv sends.')}
        </p>
        <p className={`chart-info__data is-${connection_tone}`}>{data_text}</p>
    </section>
);

export default ChartInfoPanel;
