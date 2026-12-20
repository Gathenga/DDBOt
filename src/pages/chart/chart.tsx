import { useCallback, useEffect, useRef, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import useAppearance from '@/appearance/use-appearance';
import chart_api from '@/external/bot-skeleton/services/api/chart-api';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import {
    ActiveSymbolsRequest,
    ServerTimeRequest,
    TicksHistoryResponse,
    TicksStreamRequest,
    TradingTimesRequest,
} from '@deriv/api-types';
import { ChartTitle, SmartChart } from '@deriv/deriv-charts';
import { useDevice } from '@deriv-com/ui';
import ToolbarWidgets from './toolbar-widgets';
import '@deriv/deriv-charts/dist/smartcharts.css';

type TError = null | {
    error?: {
        code?: string;
        message?: string;
    };
};

type TActiveStream = {
    id: string;
    symbol: string;
    granularity?: number;
    style?: string;
    unsubscribe?: () => void;
};

const Chart = observer(({ show_digits_stats }: { show_digits_stats: boolean }) => {
    const barriers: [] = [];
    const { common, ui } = useStore();
    const { chart_store, run_panel, dashboard } = useStore();
    const { connectionStatus } = useApiBase();
    const { settings: appearance } = useAppearance();
    const [isSafari, setIsSafari] = useState(false);
    // One chart owns exactly one live stream. The ref replaces the old global
    // subscription map, so streams can no longer pile up after chart mounts,
    // market switches or modal opens.
    const active_stream_ref = useRef<TActiveStream | null>(null);

    const {
        chart_type,
        getMarketsOrder,
        granularity,
        onSymbolChange,
        setChartStatus,
        symbol,
        updateChartType,
        updateGranularity,
        updateSymbol,
        setChartSubscriptionId,
    } = chart_store;
    const { isDesktop, isMobile } = useDevice();
    const { is_drawer_open } = run_panel;
    const { is_chart_modal_visible } = dashboard;
    const settings = {
        assetInformation: false,
        countdown: true,
        isHighestLowestMarkerEnabled: false,
        language: common.current_language.toLowerCase(),
        position: ui.is_chart_layout_default ? 'bottom' : 'left',
        theme: appearance.mode === 'light' ? 'light' : 'dark',
    };

    const forgetActiveStream = useCallback(() => {
        const stream = active_stream_ref.current;
        active_stream_ref.current = null;
        if (!stream) return;
        try {
            stream.unsubscribe?.();
        } catch {
            // The message listener may already be closed.
        }
        try {
            const api = chart_api.api as unknown as { forget?: (id: string) => Promise<unknown> } | null;
            if (stream.id && api?.forget) {
                Promise.resolve(api.forget(stream.id)).catch(() => undefined);
            }
        } catch {
            // The socket may be closed. The app connection reconnects.
        }
        setChartSubscriptionId('');
    }, [setChartSubscriptionId]);

    useEffect(() => {
        const isSafariBrowser = () => {
            const ua = navigator.userAgent.toLowerCase();
            return ua.indexOf('safari') !== -1 && ua.indexOf('chrome') === -1 && ua.indexOf('android') === -1;
        };

        setIsSafari(isSafariBrowser());

        return () => {
            forgetActiveStream();
        };
    }, [forgetActiveStream]);

    useEffect(() => {
        if (!symbol) updateSymbol();
    }, [symbol, updateSymbol]);

    // A market or timeframe change starts a fresh stream and drops the old one.
    useEffect(() => {
        forgetActiveStream();
    }, [symbol, granularity, is_chart_modal_visible, forgetActiveStream]);

    const requestAPI = (req: ServerTimeRequest | ActiveSymbolsRequest | TradingTimesRequest) => {
        const api = chart_api.api as unknown as { send: (request: unknown) => Promise<unknown> } | null;
        if (!api) return Promise.reject(new Error('Deriv is not connected.'));
        return api.send(req);
    };

    const requestForgetStream = (subscription_id: string) => {
        const stream = active_stream_ref.current;
        if (stream?.id === subscription_id) forgetActiveStream();
    };

    const requestSubscribe = async (req: TicksStreamRequest, callback: (data: any) => void) => {
        const api = chart_api.api as unknown as {
            send: (request: unknown) => Promise<any>;
            forget?: (id: string) => Promise<unknown>;
            onMessage?: () => {
                subscribe: (listener: (message: { data?: any }) => void) => { unsubscribe: () => void };
            };
        } | null;

        if (!api) {
            callback([]);
            return;
        }

        // Never keep a previous stream open when a new request arrives.
        forgetActiveStream();

        const stream_req = req as unknown as {
            ticks_history?: string;
            granularity?: number | string;
            subscribe?: number;
        };
        const expected_style = stream_req.granularity ? 'ohlc' : 'ticks';
        const requested_symbol = String(stream_req.ticks_history ?? '');
        const requested_granularity = stream_req.granularity ? Number(stream_req.granularity) : undefined;

        try {
            const history = await api.send(req);
            if (!history || history.error) {
                const code = history?.error?.code;
                if (code === 'MarketIsClosed' || code === 'InvalidSymbol') callback([]);
                else callback(history);
                return;
            }

            const subscription_id = history?.subscription?.id ? String(history.subscription.id) : '';
            if (subscription_id && Number(stream_req.subscribe) === 1 && typeof api.onMessage === 'function') {
                const listener = api.onMessage().subscribe(({ data }: { data?: TicksHistoryResponse }) => {
                    if (!data || !active_stream_ref.current || active_stream_ref.current.id !== subscription_id) return;
                    const message = data as unknown as {
                        msg_type?: string;
                        subscription?: { id?: string };
                        tick?: { symbol?: string };
                        ohlc?: { symbol?: string; granularity?: number };
                    };
                    // Drop messages from other markets, timeframes or old streams.
                    if (message.msg_type !== expected_style) return;
                    if (message.subscription?.id && String(message.subscription.id) !== subscription_id) return;
                    if (
                        expected_style === 'ticks' &&
                        message.tick?.symbol &&
                        message.tick.symbol !== requested_symbol
                    ) {
                        return;
                    }
                    if (expected_style === 'ohlc') {
                        if (message.ohlc?.symbol && message.ohlc.symbol !== requested_symbol) return;
                        if (
                            requested_granularity !== undefined &&
                            message.ohlc?.granularity !== undefined &&
                            Number(message.ohlc.granularity) !== requested_granularity
                        ) {
                            return;
                        }
                    }
                    callback(data);
                });
                active_stream_ref.current = {
                    id: subscription_id,
                    symbol: requested_symbol,
                    granularity: requested_granularity,
                    style: expected_style,
                    unsubscribe: () => listener?.unsubscribe?.(),
                };
                setChartSubscriptionId(subscription_id);
            }
            callback(history);
        } catch (e) {
            const error = e as TError;
            if (error?.error?.code === 'MarketIsClosed' || error?.error?.code === 'InvalidSymbol') callback([]);
            // eslint-disable-next-line no-console
            console.log(error?.error?.message);
        }
    };

    if (!symbol) return null;
    const is_connection_opened = connectionStatus === CONNECTION_STATUS.OPENED && !!chart_api.api;
    return (
        <div
            className={classNames('dashboard__chart-wrapper', {
                'dashboard__chart-wrapper--expanded': is_drawer_open && isDesktop,
                'dashboard__chart-wrapper--modal': is_chart_modal_visible && isDesktop,
                'dashboard__chart-wrapper--safari': isSafari,
            })}
            dir='ltr'
        >
            <SmartChart
                id='dbot'
                barriers={barriers}
                showLastDigitStats={show_digits_stats}
                chartControlsWidgets={null}
                enabledChartFooter={false}
                chartStatusListener={(v: boolean) => setChartStatus(!v)}
                toolbarWidget={() => (
                    <ToolbarWidgets
                        updateChartType={updateChartType}
                        updateGranularity={updateGranularity}
                        position={!isDesktop ? 'bottom' : 'top'}
                        isDesktop={isDesktop}
                    />
                )}
                chartType={chart_type}
                isMobile={isMobile}
                enabledNavigationWidget={isDesktop}
                granularity={granularity}
                requestAPI={requestAPI}
                requestForget={() => undefined}
                requestForgetStream={requestForgetStream}
                requestSubscribe={requestSubscribe}
                settings={settings}
                symbol={symbol}
                topWidgets={() => <ChartTitle onChange={onSymbolChange} />}
                isConnectionOpened={is_connection_opened}
                getMarketsOrder={getMarketsOrder}
                isLive
                leftMargin={80}
            />
        </div>
    );
});

export default Chart;
