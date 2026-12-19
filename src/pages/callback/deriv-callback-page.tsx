import { useCallback, useEffect, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import {
    formatAccountBalance,
    getOAuthSession,
    handleOAuthCallback,
    setActiveOAuthAccount,
    signOutDerivOAuth,
    startDerivOAuthLogin,
    TDerivOAuthAccount,
    TDerivOAuthSession,
} from '@/utils/deriv-oauth';
import { setDisplayCurrency } from '@/utils/display-currency';
import { isTradingCurrency } from '@/utils/trading-currency';
import './deriv-callback-page.scss';

type TStatus = 'working' | 'error' | 'success' | 'signed_out';

/** The saved display currency always follows the real active account currency. */
const syncDisplayCurrency = (session: TDerivOAuthSession) => {
    const active = session.accounts.find(account => account.account_id === session.active_account_id);
    const code = String(active?.currency || '').toUpperCase();
    if (isTradingCurrency(code)) setDisplayCurrency(code);
};

const DerivOAuthCallbackPage = () => {
    const started_ref = useRef(false);
    const [status, setStatus] = useState<TStatus>('working');
    const [message, setMessage] = useState('');
    const [session, setSession] = useState<TDerivOAuthSession | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (started_ref.current) return;
        started_ref.current = true;

        // A callback with ?code=...&state=... is a new sign-in response.
        // A plain visit to /callback shows an existing session when there is one.
        const params = new URLSearchParams(window.location.search);
        if (!params.has('code') && !params.has('state') && !params.has('error')) {
            const existing = getOAuthSession();
            if (existing) {
                setSession(existing);
                syncDisplayCurrency(existing);
                setStatus('success');
            } else {
                setStatus('signed_out');
            }
            return;
        }

        handleOAuthCallback(window.location.search).then(result => {
            if (result.ok) {
                setSession(result.session);
                syncDisplayCurrency(result.session);
                setStatus('success');
            } else {
                setMessage(result.message);
                setStatus('error');
            }
        });
    }, []);

    const retry = useCallback(async () => {
        setBusy(true);
        try {
            await startDerivOAuthLogin();
        } catch (error) {
            setMessage(error instanceof Error ? error.message : 'Could not start the Deriv sign-in.');
            setStatus('error');
            setBusy(false);
        }
    }, []);

    const signOut = useCallback(async () => {
        setBusy(true);
        await signOutDerivOAuth();
        setSession(null);
        setStatus('signed_out');
        setBusy(false);
    }, []);

    const selectAccount = useCallback((account: TDerivOAuthAccount) => {
        const next = setActiveOAuthAccount(account.account_id);
        if (next) {
            setSession(next);
            syncDisplayCurrency(next);
            // If the app connection is already open, move it to this account.
            if (api_base.api) api_base.init(true);
        }
    }, []);

    return (
        <main className='deriv-callback'>
            <section className='deriv-callback__card' aria-live='polite'>
                {status === 'working' && (
                    <>
                        <h1 className='deriv-callback__title'>Finishing Deriv sign-in</h1>
                        <p className='deriv-callback__text'>
                            The app is checking the response from Deriv. Do not close this tab.
                        </p>
                    </>
                )}

                {status === 'error' && (
                    <>
                        <h1 className='deriv-callback__title'>Deriv sign-in did not complete</h1>
                        <p className='deriv-callback__error' role='alert'>
                            {message}
                        </p>
                        <div className='deriv-callback__actions'>
                            <button
                                type='button'
                                className='deriv-callback__button deriv-callback__button--primary'
                                onClick={retry}
                                disabled={busy}
                            >
                                Try Deriv sign-in again
                            </button>
                            <a className='deriv-callback__button' href='/'>
                                Return to app
                            </a>
                        </div>
                    </>
                )}

                {status === 'success' && session && (
                    <>
                        <h1 className='deriv-callback__title'>Deriv sign-in complete</h1>
                        <p className='deriv-callback__text'>
                            These accounts come from your Deriv session. Choose the active account below.
                        </p>

                        <ul className='deriv-callback__accounts'>
                            {session.accounts.length === 0 && (
                                <li className='deriv-callback__empty'>Deriv returned no trading accounts.</li>
                            )}
                            {session.accounts.map(account => {
                                const is_active = account.account_id === session.active_account_id;
                                return (
                                    <li key={account.account_id}>
                                        <button
                                            type='button'
                                            className='deriv-callback__account'
                                            aria-pressed={is_active}
                                            data-active={is_active}
                                            onClick={() => selectAccount(account)}
                                        >
                                            <span className='deriv-callback__account-main'>
                                                <span className='deriv-callback__account-id'>
                                                    {account.account_id}
                                                </span>
                                                <span className='deriv-callback__account-meta'>
                                                    {account.account_type === 'demo' ? 'Demo' : 'Real'} ·{' '}
                                                    {account.currency} · {account.status}
                                                </span>
                                            </span>
                                            <span className='deriv-callback__account-balance'>
                                                {formatAccountBalance(account.balance, account.currency)}
                                            </span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>

                        <p className='deriv-callback__notice'>
                            This is a real Deriv sign-in. Open the app to connect the trading tools to your
                            selected account with Deriv&apos;s Options API. The app never places a trade without
                            your confirmation.
                        </p>

                        <div className='deriv-callback__actions'>
                            <a className='deriv-callback__button deriv-callback__button--primary' href='/'>
                                Open app
                            </a>
                            <button
                                type='button'
                                className='deriv-callback__button'
                                onClick={signOut}
                                disabled={busy}
                            >
                                Sign out
                            </button>
                        </div>
                    </>
                )}

                {status === 'signed_out' && (
                    <>
                        <h1 className='deriv-callback__title'>You are signed out</h1>
                        <p className='deriv-callback__text'>Sign in with Deriv to load your accounts.</p>
                        <div className='deriv-callback__actions'>
                            <button
                                type='button'
                                className='deriv-callback__button deriv-callback__button--primary'
                                onClick={retry}
                                disabled={busy}
                            >
                                Sign in with Deriv
                            </button>
                            <a className='deriv-callback__button' href='/'>
                                Return to app
                            </a>
                        </div>
                    </>
                )}
            </section>
        </main>
    );
};

export default DerivOAuthCallbackPage;
