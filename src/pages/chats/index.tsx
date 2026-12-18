import React from 'react';
import { localize } from '@deriv-com/translations';
import './chats.scss';

type TChannelId = 'live' | 'help' | 'community';

type TChannel = {
    id: TChannelId;
    title: string;
    icon: string;
    summary: string;
    action: string;
};

type TChatMessage = {
    id: string;
    channel: TChannelId;
    text: string;
    at: number;
};

const HISTORY_KEY = 'davies-chat-history-v1';
const MAX_MESSAGES = 50;

const CHANNELS: TChannel[] = [
    {
        id: 'live',
        title: 'Support live chat',
        icon: '💬',
        summary: 'Talk to the Deriv support team in the live chat widget.',
        action: 'Open live chat',
    },
    {
        id: 'help',
        title: 'Help centre',
        icon: '📚',
        summary: 'Read answers about accounts, deposits, withdrawals and trading.',
        action: 'Open help centre',
    },
    {
        id: 'community',
        title: 'Deriv community',
        icon: '👥',
        summary: 'Ask questions and read community guides.',
        action: 'Open community',
    },
];

const openLiveChat = () => {
    const widget = (window as unknown as { LiveChatWidget?: { call?: (method: string) => void } }).LiveChatWidget;
    if (typeof widget?.call === 'function') {
        widget.call('maximize');
        return;
    }
    window.open('https://deriv.com/contact-us', '_blank', 'noopener,noreferrer');
};

const loadHistory = (): TChatMessage[] => {
    try {
        const raw = window.localStorage.getItem(HISTORY_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter(
                (item): item is TChatMessage =>
                    !!item &&
                    typeof item === 'object' &&
                    typeof (item as TChatMessage).text === 'string' &&
                    typeof (item as TChatMessage).at === 'number' &&
                    ['live', 'help', 'community'].includes((item as TChatMessage).channel)
            )
            .slice(0, MAX_MESSAGES);
    } catch {
        return [];
    }
};

const saveHistory = (messages: TChatMessage[]) => {
    try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(messages.slice(0, MAX_MESSAGES)));
    } catch {
        // History still works for this page view.
    }
};

const formatWhen = (at: number) =>
    new Date(at).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });

const Chats = () => {
    const [channel_id, setChannel] = React.useState<TChannelId>('live');
    const [messages, setMessages] = React.useState<TChatMessage[]>(() => loadHistory());
    const [draft, setDraft] = React.useState('');
    const [notice, setNotice] = React.useState('');
    const channel = CHANNELS.find(item => item.id === channel_id) ?? CHANNELS[0];
    const channel_messages = React.useMemo(
        () => messages.filter(item => item.channel === channel_id).sort((a, b) => a.at - b.at),
        [messages, channel_id]
    );

    const openChannel = () => {
        if (channel_id === 'live') {
            openLiveChat();
            return;
        }
        const url = channel_id === 'help' ? 'https://deriv.com/help-centre' : 'https://community.deriv.com';
        window.open(url, '_blank', 'noopener,noreferrer');
    };

    const sendMessage = async () => {
        const text = draft.trim();
        if (!text) return;
        const message: TChatMessage = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            channel: channel_id,
            text,
            at: Date.now(),
        };
        const next = [message, ...messages].slice(0, MAX_MESSAGES);
        setMessages(next);
        saveHistory(next);
        setDraft('');
        setNotice(
            channel_id === 'live'
                ? localize('Message saved in this browser. Live chat is open: paste the message there to send it.')
                : localize('Message saved in this browser. Copy it into the channel you open.')
        );
        try {
            await navigator.clipboard?.writeText(text);
            if (channel_id === 'live') setNotice(prev => `${prev} ${localize('It is also copied to your clipboard.')}`);
        } catch {
            // Clipboard access can be blocked. The message stays in the local history.
        }
        if (channel_id === 'live') openLiveChat();
    };

    const clearChannel = () => {
        const next = messages.filter(item => item.channel !== channel_id);
        setMessages(next);
        saveHistory(next);
        setNotice(localize('Local message history cleared for this channel.'));
    };

    return (
        <section className='chats-page' aria-label={localize('Chats')}>
            <header className='chats-page__head'>
                <div className='chats-page__titles'>
                    <h2>{localize('Chats')}</h2>
                    <p>
                        {localize(
                            'Choose a support channel, write a message, and open the channel to send it. Messages written here are saved in this browser only.'
                        )}
                    </p>
                </div>
            </header>

            <div className='chats-page__body'>
                <div className='chats-layout'>
                    <aside className='chats-conversations' aria-label={localize('Conversations')}>
                        <h3>{localize('Conversations')}</h3>
                        <div className='chats-conversations__list' role='tablist' aria-orientation='vertical'>
                            {CHANNELS.map(item => {
                                const last = messages
                                    .filter(message => message.channel === item.id)
                                    .sort((a, b) => b.at - a.at)[0];
                                const active = item.id === channel_id;
                                return (
                                    <button
                                        key={item.id}
                                        type='button'
                                        role='tab'
                                        aria-selected={active}
                                        className={`chats-conversation${active ? ' is-active' : ''}`}
                                        onClick={() => {
                                            setChannel(item.id);
                                            setNotice('');
                                        }}
                                    >
                                        <span className='chats-conversation__icon' aria-hidden='true'>
                                            {item.icon}
                                        </span>
                                        <span className='chats-conversation__main'>
                                            <strong>{localize(item.title)}</strong>
                                            <span className='chats-conversation__preview'>
                                                {last ? last.text : localize(item.summary)}
                                            </span>
                                        </span>
                                        {last && <time className='chats-conversation__time'>{formatWhen(last.at)}</time>}
                                    </button>
                                );
                            })}
                        </div>
                    </aside>

                    <section className='chats-thread' aria-label={channel.title}>
                        <header className='chats-thread__head'>
                            <div>
                                <h3>
                                    <span aria-hidden='true'>{channel.icon}</span> {localize(channel.title)}
                                </h3>
                                <p>{localize(channel.summary)}</p>
                            </div>
                            <button type='button' className='chats-button' onClick={openChannel}>
                                {localize(channel.action)}
                            </button>
                        </header>

                        <div className='chats-thread__history' role='log' aria-live='polite'>
                            {channel_messages.length === 0 ? (
                                <div className='chats-thread__empty'>
                                    <strong>{localize('No messages yet')}</strong>
                                    <p>
                                        {localize(
                                            'Messages you write below are saved here with their time. This page does not send messages to Deriv by itself.'
                                        )}
                                    </p>
                                </div>
                            ) : (
                                channel_messages.map(message => (
                                    <article className='chats-message' key={message.id}>
                                        <header>
                                            <strong>{localize('You')}</strong>
                                            <time>{formatWhen(message.at)}</time>
                                        </header>
                                        <p>{message.text}</p>
                                    </article>
                                ))
                            )}
                        </div>

                        <div className='chats-composer'>
                            {notice && (
                                <p className='chats-composer__notice' role='status'>
                                    {notice}
                                </p>
                            )}
                            <label className='chats-composer__field'>
                                <span>{localize('Message')}</span>
                                <textarea
                                    rows={3}
                                    value={draft}
                                    placeholder={localize('Write your message for support…')}
                                    onChange={event => setDraft(event.target.value)}
                                    onKeyDown={event => {
                                        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                                            event.preventDefault();
                                            void sendMessage();
                                        }
                                    }}
                                />
                            </label>
                            <div className='chats-composer__actions'>
                                <button
                                    type='button'
                                    className='chats-button chats-button--ghost'
                                    onClick={clearChannel}
                                    disabled={!channel_messages.length}
                                >
                                    {localize('Clear history')}
                                </button>
                                <button
                                    type='button'
                                    className='chats-button'
                                    onClick={() => void sendMessage()}
                                    disabled={!draft.trim()}
                                >
                                    {localize('Save message & open channel')}
                                </button>
                            </div>
                            <p className='chats-page__note'>
                                {localize(
                                    'Never share your password, one-time password or full card number in a chat.'
                                )}
                            </p>
                        </div>
                    </section>
                </div>
            </div>
        </section>
    );
};

export default Chats;
