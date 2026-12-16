import React from 'react';
import { localize } from '@deriv-com/translations';
import './chats.scss';

const openLiveChat = () => {
    const widget = (window as unknown as { LiveChatWidget?: { call?: (method: string) => void } }).LiveChatWidget;
    if (typeof widget?.call === 'function') {
        widget.call('maximize');
        return;
    }
    window.open('https://deriv.com/contact-us', '_blank', 'noopener,noreferrer');
};

const Chats = () => (
    <section className='chats-page' aria-label={localize('Chats')}>
        <header className='chats-page__head'>
            <div className='chats-page__titles'>
                <h2>{localize('Chats')}</h2>
                <p>
                    {localize(
                        'Talk to the Deriv support team or open the help channels. This page never starts a trade.'
                    )}
                </p>
            </div>
        </header>

        <div className='chats-page__body'>
            <div className='chats-grid'>
                <article className='chats-card'>
                    <div className='chats-card__icon' aria-hidden='true'>
                        💬
                    </div>
                    <h3>{localize('Support live chat')}</h3>
                    <p>
                        {localize(
                            'Open the live chat when the support widget is available. It opens the Deriv contact page when the widget is not loaded.'
                        )}
                    </p>
                    <div className='chats-card__actions'>
                        <button type='button' className='chats-button' onClick={openLiveChat}>
                            {localize('Open live chat')}
                        </button>
                    </div>
                </article>

                <article className='chats-card'>
                    <div className='chats-card__icon' aria-hidden='true'>
                        📚
                    </div>
                    <h3>{localize('Help centre')}</h3>
                    <p>
                        {localize('Read answers about accounts, deposits, withdrawals and trading. It opens in a new tab.')}
                    </p>
                    <div className='chats-card__actions'>
                        <a
                            className='chats-button chats-button--ghost'
                            href='https://deriv.com/help-centre'
                            target='_blank'
                            rel='noopener noreferrer'
                        >
                            {localize('Open help centre')}
                        </a>
                    </div>
                </article>

                <article className='chats-card'>
                    <div className='chats-card__icon' aria-hidden='true'>
                        👥
                    </div>
                    <h3>{localize('Deriv community')}</h3>
                    <p>
                        {localize('Ask questions and read community guides. It opens in a new tab.')}
                    </p>
                    <div className='chats-card__actions'>
                        <a
                            className='chats-button chats-button--ghost'
                            href='https://community.deriv.com'
                            target='_blank'
                            rel='noopener noreferrer'
                        >
                            {localize('Open community')}
                        </a>
                    </div>
                </article>
            </div>

            <p className='chats-page__note'>
                {localize(
                    'Support chats are handled by Deriv. Never share your password, one-time password or full card number in a chat.'
                )}
            </p>
        </div>
    </section>
);

export default Chats;
