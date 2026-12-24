import { initSurvicate } from '../public-path';
import { lazy, Suspense } from 'react';
import React from 'react';
import { createBrowserRouter, createRoutesFromElements, Navigate, Route, RouterProvider } from 'react-router-dom';
import AppearanceBackground from '@/appearance/appearance-background';
import AppearancePanel from '@/appearance/appearance-panel';
import ChunkLoader from '@/components/loader/chunk-loader';
import RoutePromptDialog from '@/components/route-prompt-dialog';
import { crypto_currencies_display_order, fiat_currencies_display_order } from '@/components/shared';
import { TradeCelebrationHost } from '@/components/trade-celebration';
import { useInvalidTokenHandler } from '@/hooks/useInvalidTokenHandler';
import { useOfflineDetection } from '@/hooks/useOfflineDetection';
import { StoreProvider } from '@/hooks/useStore';
import CallbackPage from '@/pages/callback';
import Endpoint from '@/pages/endpoint';
import { initJournalCapture } from '@/pages/trading-journal/journal-capture';
import { TAuthData } from '@/types/api-types';
import { getOAuthConfig } from '@/utils/oauth-config';
import { playUiSound } from '@/utils/trade-sounds';
import { initializeI18n, localize, TranslationProvider } from '@deriv-com/translations';
import CoreStoreProvider from './CoreStoreProvider';
import './app-root.scss';

const Layout = lazy(() => import('../components/layout'));
const AppRoot = lazy(() => import('./app-root'));
const FreeBots = lazy(() => import('../pages/free-bots'));
const AnalysisTool = lazy(() => import('../pages/analysis-centre'));
const NexusTradingCentre = lazy(() => import('../pages/nexus'));
const Chats = lazy(() => import('../pages/chats'));

const { TRANSLATIONS_CDN_URL, R2_PROJECT_NAME, CROWDIN_BRANCH_NAME } = process.env;
const i18nInstance = initializeI18n({
    cdnUrl: `${TRANSLATIONS_CDN_URL}/${R2_PROJECT_NAME}/${CROWDIN_BRANCH_NAME}`,
});

// Simple Suspense wrapper without timeout that causes dark landing page
const SuspenseWrapper = ({ children }: { children: React.ReactNode }) => {
    const { isOnline } = useOfflineDetection();

    const getLoadingMessage = () => {
        if (!isOnline) return localize('Loading offline dashboard...');
        return localize('Please wait while we connect to the server...');
    };

    return <Suspense fallback={<ChunkLoader message={getLoadingMessage()} />}>{children}</Suspense>;
};

const router = createBrowserRouter(
    createRoutesFromElements(
        <Route
            path='/'
            element={
                <SuspenseWrapper>
                    <TranslationProvider defaultLang='EN' i18nInstance={i18nInstance}>
                        <StoreProvider>
                            <RoutePromptDialog />
                            <CoreStoreProvider>
                                <Layout />
                            </CoreStoreProvider>
                        </StoreProvider>
                    </TranslationProvider>
                </SuspenseWrapper>
            }
        >
            {/* All child routes will be passed as children to Layout */}
            <Route index element={<AppRoot />} />
            <Route path='endpoint' element={<Endpoint />} />
            <Route path='callback' element={<CallbackPage />} />
            <Route path='free-bots' element={<FreeBots />} />
            <Route path='analysis-tool' element={<AnalysisTool />} />
            <Route path='nexus' element={<NexusTradingCentre />} />
            {/* K-FORCE runs inside the app shell so the real Bot Builder (its
                workspace, interpreter and Run Bot process) stays mounted. */}
            <Route path='k-force' element={<AppRoot />} />
            {/* Old ASTRA links open the new NEXUS AI workspace. */}
            <Route path='astra' element={<Navigate to='/nexus' replace />} />
            <Route path='chats' element={<Chats />} />
        </Route>
    )
);

function App() {
    // Listen for InvalidToken events from the API layer and start the
    // configured sign-in again. The handler never stores or logs a token.
    useInvalidTokenHandler();

    React.useEffect(() => {
        // One journal capture for the app. It reuses the existing Deriv socket.
        initJournalCapture();
    }, []);

    React.useEffect(() => {
        // Optional interface sounds. They start only after a real user click.
        const on_click = (event: MouseEvent) => {
            const target = event.target as Element | null;
            if (!target || typeof target.closest !== 'function') return;
            const control = target.closest(
                'button, .platform-nav__item, .dc-tabs__item, [role="tab"], a.dc-tabs__item'
            ) as HTMLButtonElement | null;
            if (!control) return;
            if ((control as HTMLButtonElement).disabled) return;
            if (control.closest('[data-sound="off"]')) return;
            playUiSound();
        };
        document.addEventListener('click', on_click, true);
        return () => document.removeEventListener('click', on_click, true);
    }, []);

    React.useEffect(() => {
        // Use the invalid token handler hook to automatically retrigger OIDC authentication
        // when an invalid token is detected and the cookie logged state is true

        initSurvicate();
        window?.dataLayer?.push({ event: 'page_load' });
        return () => {
            // Clean up the invalid token handler when the component unmounts
            const survicate_box = document.getElementById('survicate-box');
            if (survicate_box) {
                survicate_box.style.display = 'none';
            }
        };
    }, []);

    React.useEffect(() => {
        // The new OAuth flow keeps its session in sessionStorage and writes
        // no token to local accountsList/clientAccounts. Skip this legacy step.
        if (!getOAuthConfig().is_legacy_app) return;
        const accounts_list = localStorage.getItem('accountsList');
        const client_accounts = localStorage.getItem('clientAccounts');
        const url_params = new URLSearchParams(window.location.search);
        const account_currency = url_params.get('account');
        const validCurrencies = [...fiat_currencies_display_order, ...crypto_currencies_display_order];

        const is_valid_currency = account_currency && validCurrencies.includes(account_currency?.toUpperCase());

        if (!accounts_list || !client_accounts) return;

        try {
            const parsed_accounts = JSON.parse(accounts_list);
            const parsed_client_accounts = JSON.parse(client_accounts) as TAuthData['account_list'];

            const updateLocalStorage = (token: string, loginid: string) => {
                localStorage.setItem('authToken', token);
                localStorage.setItem('active_loginid', loginid);
            };

            // Handle demo account
            if (account_currency?.toUpperCase() === 'DEMO') {
                const demo_account = Object.entries(parsed_accounts).find(([key]) => key.startsWith('VR'));

                if (demo_account) {
                    const [loginid, token] = demo_account;
                    updateLocalStorage(String(token), loginid);
                    return;
                }
            }

            // Handle real account with valid currency
            if (account_currency?.toUpperCase() !== 'DEMO' && is_valid_currency) {
                const real_account = Object.entries(parsed_client_accounts).find(
                    ([loginid, account]) =>
                        !loginid.startsWith('VR') && account.currency.toUpperCase() === account_currency?.toUpperCase()
                );

                if (real_account) {
                    const [loginid, account] = real_account;
                    if ('token' in account) {
                        updateLocalStorage(String(account?.token), loginid);
                    }
                    return;
                }
            }
        } catch (e) {
            console.warn('Error', e); // eslint-disable-line no-console
        }
    }, []);

    return (
        <>
            <AppearanceBackground />
            <RouterProvider router={router} />
            <TradeCelebrationHost />
            <AppearancePanel />
        </>
    );
}

export default App;
