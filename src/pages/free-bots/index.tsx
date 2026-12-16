import { useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { useStore } from '@/hooks/useStore';
import { loadXmlIntoBotBuilder } from '@/pages/bot-builder/load-xml-bot';
import { addBot, getLibraryScope } from '@/pages/bot-builder/my-bots/bot-library';
import './free-bots.scss';

type TDifficulty = 'Beginner' | 'Intermediate' | 'Advanced';

interface Bot {
    id: string;
    name: string;
    description: string;
    fileName: string;
    category: string;
    icon: string;
    contract_types: string[];
    markets: string[];
    difficulty: TDifficulty;
}

const BOTS: Bot[] = [
    {
        id: '1',
        name: 'Expert Speed Bot',
        description: 'Advanced speed trading bot with optimized entry and exit points for quick trades.',
        fileName: '2_2025_Updated_Expert_Speed_Bot_Version_📉📉📉📈📈📈_1_1_1765711647656.xml',
        category: 'Speed Trading',
        icon: '⚡',
        contract_types: ['Rise/Fall'],
        markets: ['Volatility indices'],
        difficulty: 'Advanced',
    },
    {
        id: '2',
        name: 'Candle Mine Bot',
        description: 'Analyzes candlestick patterns to identify trading opportunities.',
        fileName: '3_2025_Updated_Version_Of_Candle_Mine🇬🇧_1765711647657.xml',
        category: 'Pattern Analysis',
        icon: '🕯️',
        contract_types: ['Rise/Fall'],
        markets: ['Volatility indices', 'Forex'],
        difficulty: 'Intermediate',
    },
    {
        id: '3',
        name: 'Accumulators Pro Bot',
        description: 'Professional accumulator strategy bot for growth trading.',
        fileName: 'Accumulators_Pro_Bot_1765711647657.xml',
        category: 'Accumulators',
        icon: '📈',
        contract_types: ['Accumulators'],
        markets: ['Volatility indices'],
        difficulty: 'Advanced',
    },
    {
        id: '4',
        name: 'AI Entry Point Bot',
        description: 'Bot that looks for entry points with a fixed rule set.',
        fileName: 'AI_with_Entry_Point_1765711647658.xml',
        category: 'Entry Timing',
        icon: '🤖',
        contract_types: ['Rise/Fall'],
        markets: ['Volatility indices'],
        difficulty: 'Intermediate',
    },
    {
        id: '5',
        name: 'Alex Speed Bot EXPRO2',
        description: 'Speed trading bot with a fast entry and exit cycle.',
        fileName: 'ALEXSPEEDBOT__EXPRO2_(2)_(1)_1765711647659.xml',
        category: 'Speed Trading',
        icon: '🚀',
        contract_types: ['Rise/Fall'],
        markets: ['Volatility indices'],
        difficulty: 'Advanced',
    },
    {
        id: '6',
        name: 'Alpha AI Two Predictions',
        description: 'Two prediction rules for digit contracts.',
        fileName: 'Alpha_Ai_Two_Predictions__1765711647659.xml',
        category: 'Digits',
        icon: '🎯',
        contract_types: ['Matches/Differs'],
        markets: ['Volatility indices'],
        difficulty: 'Intermediate',
    },
    {
        id: '7',
        name: 'Auto C4 Volt Premium',
        description: 'Automated volatility bot with a fixed market rule set.',
        fileName: 'AUTO_C4_VOLT_🇬🇧_2_🇬🇧_AI_PREMIUM_ROBOT_(2)_(1)_1765711647660.xml',
        category: 'Premium',
        icon: '⚡',
        contract_types: ['Rise/Fall'],
        markets: ['Volatility indices'],
        difficulty: 'Advanced',
    },
    {
        id: '8',
        name: 'Binary Flipper AI Plus',
        description: 'Binary options bot with a flip strategy.',
        fileName: 'BINARY_FLIPPER_AI_ROBOT_PLUS_+_1765711647660.xml',
        category: 'Digits',
        icon: '🔄',
        contract_types: ['Even/Odd'],
        markets: ['Volatility indices'],
        difficulty: 'Intermediate',
    },
    {
        id: '9',
        name: 'Binarytool Wizard AI',
        description: 'Trading wizard with several strategy rules.',
        fileName: 'BINARYTOOL_WIZARD_AI_BOT_1765711647661.xml',
        category: 'Digits',
        icon: '🧙',
        contract_types: ['Matches/Differs'],
        markets: ['Volatility indices'],
        difficulty: 'Advanced',
    },
    {
        id: '10',
        name: 'Binarytool Differ V2.0',
        description: 'Differ bot with a simple digit rule.',
        fileName: 'BINARYTOOL@_DIFFER_V2.0_(1)_(1)_1765711647662.xml',
        category: 'Digits',
        icon: '📊',
        contract_types: ['Matches/Differs'],
        markets: ['Volatility indices'],
        difficulty: 'Beginner',
    },
    {
        id: '11',
        name: 'Even Odd Thunder AI Pro',
        description: 'Even and odd digit bot with a fast cycle.',
        fileName: 'BINARYTOOL@EVEN_ODD_THUNDER_AI_PRO_BOT_1765711647662.xml',
        category: 'Digits',
        icon: '⚡',
        contract_types: ['Even/Odd'],
        markets: ['Volatility indices'],
        difficulty: 'Intermediate',
    },
    {
        id: '12',
        name: 'Even & Odd AI Bot',
        description: 'Bot for even and odd digit contracts.',
        fileName: 'BINARYTOOL@EVEN&ODD_AI_BOT_(2)_(1)_1765711647663.xml',
        category: 'Digits',
        icon: '🎲',
        contract_types: ['Even/Odd'],
        markets: ['Volatility indices'],
        difficulty: 'Beginner',
    },
];

const EXTERNAL_SOURCES = [
    {
        name: 'Deriv',
        title: 'Official Deriv website',
        description: 'Account, platform and product information from Deriv.',
        url: 'https://deriv.com',
    },
    {
        name: 'Deriv API',
        title: 'Deriv API documentation',
        description: 'Official API reference for ticks, contracts and account calls.',
        url: 'https://api.deriv.com',
    },
    {
        name: 'Deriv on GitHub',
        title: 'Deriv open-source projects',
        description: 'Official Deriv repositories, including bot and API tools.',
        url: 'https://github.com/deriv-com',
    },
];

const FreeBots = observer(() => {
    const store = useStore();
    const dashboard = store?.dashboard;
    const client = store?.client;
    const [loadingBotId, setLoadingBotId] = useState<string | null>(null);
    const [savingBotId, setSavingBotId] = useState<string | null>(null);
    const [selectedCategory, setSelectedCategory] = useState('All');
    const [query, setQuery] = useState('');
    const [sort, setSort] = useState<'name' | 'category' | 'difficulty'>('name');
    const [tab, setTab] = useState<'library' | 'marketplace'>('library');
    const [message, setMessage] = useState('');

    const categories = useMemo(() => ['All', ...Array.from(new Set(BOTS.map(bot => bot.category)))], []);

    const filteredBots = useMemo(() => {
        const text = query.trim().toLowerCase();
        const list = BOTS.filter(bot => selectedCategory === 'All' || bot.category === selectedCategory).filter(
            bot =>
                !text ||
                bot.name.toLowerCase().includes(text) ||
                bot.description.toLowerCase().includes(text) ||
                bot.contract_types.join(' ').toLowerCase().includes(text) ||
                bot.markets.join(' ').toLowerCase().includes(text)
        );
        return [...list].sort((a, b) => {
            if (sort === 'category') return a.category.localeCompare(b.category) || a.name.localeCompare(b.name);
            if (sort === 'difficulty') {
                const order: Record<TDifficulty, number> = { Beginner: 0, Intermediate: 1, Advanced: 2 };
                return order[a.difficulty] - order[b.difficulty] || a.name.localeCompare(b.name);
            }
            return a.name.localeCompare(b.name);
        });
    }, [query, selectedCategory, sort]);

    const fetchXml = async (bot: Bot) => {
        const response = await fetch(`/bots/${encodeURIComponent(bot.fileName)}`);
        if (!response.ok) throw new Error('The bot file could not be read.');
        return response.text();
    };

    const loadBot = async (bot: Bot) => {
        try {
            setLoadingBotId(bot.id);
            setMessage('');
            const xmlContent = await fetchXml(bot);

            const result = await loadXmlIntoBotBuilder({
                xml: xmlContent,
                file_name: bot.fileName,
                display_name: bot.name,
            });
            if (!result.ok) {
                setMessage(result.error);
                botNotification(result.error, undefined, { type: 'error', autoClose: 5000 });
                return;
            }

            dashboard?.setActiveTab(1);
            if (window.location.hash !== '#bot_builder') window.location.hash = '#bot_builder';
            const success = `Loaded "${bot.name}" in the Bot Builder. It has not started.`;
            setMessage(success);
            botNotification(success, undefined, { type: 'success', autoClose: 4000 });
        } catch (error) {
            const message = (error as Error)?.message || 'The bot could not be loaded.';
            setMessage(message);
            botNotification(message, undefined, { type: 'error', autoClose: 5000 });
        } finally {
            setLoadingBotId(null);
        }
    };

    const saveBot = async (bot: Bot) => {
        try {
            setSavingBotId(bot.id);
            setMessage('');
            const xml = await fetchXml(bot);
            const saved = addBot(getLibraryScope(client?.loginid), {
                name: bot.name,
                xml,
                description: bot.description,
                category: bot.category,
            });
            if (saved) {
                const message = `Saved "${saved.name}" to My Bots.`;
                setMessage(message);
                botNotification(message, undefined, { type: 'success', autoClose: 4000 });
            } else {
                const message = 'The bot could not be saved. Device storage may be full.';
                setMessage(message);
                botNotification(message, undefined, { type: 'error', autoClose: 5000 });
            }
        } catch (error) {
            const message = (error as Error)?.message || 'The bot could not be saved.';
            setMessage(message);
            botNotification(message, undefined, { type: 'error', autoClose: 5000 });
        } finally {
            setSavingBotId(null);
        }
    };

    return (
        <div className='free-bots'>
            <div className='free-bots__header'>
                <div>
                    <h1 className='free-bots__title'>Free Trading Bots</h1>
                    <p className='free-bots__subtitle'>
                        Pre-built bots for the Bot Builder. Loading a bot never starts a trade.
                    </p>
                </div>
                <div className='free-bots__tabs' role='tablist' aria-label='Free bots sections'>
                    <button
                        type='button'
                        role='tab'
                        aria-selected={tab === 'library'}
                        className={`free-bots__tab ${tab === 'library' ? 'is-active' : ''}`}
                        onClick={() => setTab('library')}
                    >
                        Bot library
                    </button>
                    <button
                        type='button'
                        role='tab'
                        aria-selected={tab === 'marketplace'}
                        className={`free-bots__tab ${tab === 'marketplace' ? 'is-active' : ''}`}
                        onClick={() => setTab('marketplace')}
                    >
                        Marketplace
                    </button>
                </div>
            </div>

            {message && <p className='free-bots__message'>{message}</p>}

            {tab === 'library' && (
                <>
                    <div className='free-bots__controls'>
                        <input
                            type='search'
                            className='free-bots__search'
                            placeholder='Search bots, contract types or markets'
                            aria-label='Search bots'
                            value={query}
                            onChange={event => setQuery(event.target.value)}
                        />
                        <label className='free-bots__sort'>
                            <span>Sort by</span>
                            <select value={sort} onChange={event => setSort(event.target.value as typeof sort)}>
                                <option value='name'>Name</option>
                                <option value='category'>Category</option>
                                <option value='difficulty'>Difficulty</option>
                            </select>
                        </label>
                    </div>

                    <div className='free-bots__categories'>
                        {categories.map(category => (
                            <button
                                key={category}
                                type='button'
                                className={`free-bots__category-btn ${
                                    selectedCategory === category ? 'free-bots__category-btn--active' : ''
                                }`}
                                aria-pressed={selectedCategory === category}
                                onClick={() => setSelectedCategory(category)}
                            >
                                {category}
                            </button>
                        ))}
                    </div>

                    {filteredBots.length === 0 && (
                        <p className='free-bots__empty'>No bot matches this search. Clear the search or pick another category.</p>
                    )}

                    <div className='free-bots__grid'>
                        {filteredBots.map(bot => (
                            <article key={bot.id} className='free-bots__card'>
                                <div className='free-bots__preview' aria-hidden='true'>
                                    <span className='free-bots__card-icon'>{bot.icon}</span>
                                    <span className='free-bots__preview-line' />
                                    <span className='free-bots__preview-line free-bots__preview-line--short' />
                                </div>
                                <div className='free-bots__card-header'>
                                    <span className='free-bots__card-category'>{bot.category}</span>
                                    <span className={`free-bots__difficulty is-${bot.difficulty.toLowerCase()}`}>
                                        {bot.difficulty}
                                    </span>
                                </div>
                                <h3 className='free-bots__card-title'>{bot.name}</h3>
                                <p className='free-bots__card-description'>{bot.description}</p>
                                <dl className='free-bots__meta'>
                                    <div>
                                        <dt>Contracts</dt>
                                        <dd>{bot.contract_types.join(', ')}</dd>
                                    </div>
                                    <div>
                                        <dt>Markets</dt>
                                        <dd>{bot.markets.join(', ')}</dd>
                                    </div>
                                </dl>
                                <div className='free-bots__actions'>
                                    <button
                                        type='button'
                                        className='free-bots__card-btn'
                                        onClick={() => loadBot(bot)}
                                        disabled={loadingBotId === bot.id}
                                    >
                                        {loadingBotId === bot.id ? 'Loading…' : 'Load in Bot Builder'}
                                    </button>
                                    <button
                                        type='button'
                                        className='free-bots__card-btn free-bots__card-btn--ghost'
                                        onClick={() => saveBot(bot)}
                                        disabled={savingBotId === bot.id}
                                    >
                                        {savingBotId === bot.id ? 'Saving…' : 'Save to My Bots'}
                                    </button>
                                </div>
                            </article>
                        ))}
                    </div>
                </>
            )}

            {tab === 'marketplace' && (
                <div className='free-bots__marketplace'>
                    <div className='free-bots__marketplace-note'>
                        <h2>Bot marketplace</h2>
                        <p>
                            No external bot marketplace API is connected to this app. This page does not copy or list
                            bots from other sites. It shows official Deriv resources and the local bot library only.
                        </p>
                    </div>

                    <h3 className='free-bots__section-title'>Official external resources</h3>
                    <div className='free-bots__sources'>
                        {EXTERNAL_SOURCES.map(source => (
                            <a
                                key={source.url}
                                className='free-bots__source'
                                href={source.url}
                                target='_blank'
                                rel='noopener noreferrer'
                            >
                                <span className='free-bots__source-name'>{source.name}</span>
                                <strong>{source.title}</strong>
                                <p>{source.description}</p>
                                <span className='free-bots__source-link'>Open external site ↗</span>
                            </a>
                        ))}
                    </div>

                    <h3 className='free-bots__section-title'>Local bots in this app</h3>
                    <p className='free-bots__marketplace-note'>
                        These bots ship with DAVIES TRADING HUB. They are free to load and save. Always test on a demo
                        account first.
                    </p>
                    <div className='free-bots__grid'>
                        {BOTS.slice(0, 6).map(bot => (
                            <article key={bot.id} className='free-bots__card free-bots__card--compact'>
                                <div className='free-bots__card-header'>
                                    <span className='free-bots__card-category'>Local bot</span>
                                    <span className='free-bots__difficulty is-beginner'>Free</span>
                                </div>
                                <h3 className='free-bots__card-title'>{bot.name}</h3>
                                <p className='free-bots__card-description'>{bot.description}</p>
                                <button type='button' className='free-bots__card-btn' onClick={() => loadBot(bot)}>
                                    Load in Bot Builder
                                </button>
                            </article>
                        ))}
                    </div>
                </div>
            )}

            <div className='free-bots__footer'>
                <p>All bots are for education. Test on a demo account first. No bot guarantees a profit.</p>
            </div>
        </div>
    );
});

export default FreeBots;
