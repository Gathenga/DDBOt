import React from 'react';
import { observer } from 'mobx-react-lite';
import Modal from '@/components/shared_ui/modal';
import { getSavedWorkspaces, load, save_types } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import { getBotBlockly } from '../blockly-access';
import {
    addBot,
    BOT_CATEGORIES,
    duplicateBot,
    getBotXmlName,
    getLibraryScope,
    loadBots,
    removeBot,
    seedBots,
    TBotLibraryEntry,
    toggleFavourite,
    updateBot,
} from './bot-library';
import './my-bots-modal.scss';

type TMyBotsModal = {
    is_open: boolean;
    onClose: () => void;
    onImportXml?: () => void;
};

const formatDate = (timestamp: number) =>
    new Date(timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const workspaceXml = (): string | null => {
    const blockly = getBotBlockly();
    const workspace = blockly?.derivWorkspace;
    if (!workspace || !blockly?.Xml || workspace.getTopBlocks().length === 0) return null;
    const dom = blockly.Xml.workspaceToDom(workspace);
    dom.setAttribute('is_dbot', 'true');
    return blockly.Xml.domToPrettyText(dom);
};

const MyBotsModal = observer(({ is_open, onClose, onImportXml }: TMyBotsModal) => {
    const { client, dashboard, run_panel } = useStore();
    const { isDesktop } = useDevice();
    const scope = getLibraryScope(client?.loginid);
    const [bots, setBots] = React.useState<TBotLibraryEntry[]>([]);
    const [query, setQuery] = React.useState('');
    const [category, setCategory] = React.useState('All');
    const [sort, setSort] = React.useState<'updated' | 'created' | 'name'>('updated');
    const [favourites_only, setFavouritesOnly] = React.useState(false);
    const [message, setMessage] = React.useState('');
    const [busy_id, setBusyId] = React.useState('');
    const [editing_id, setEditingId] = React.useState('');
    const [edit_name, setEditName] = React.useState('');
    const [edit_description, setEditDescription] = React.useState('');
    const [edit_category, setEditCategory] = React.useState('Uncategorised');
    const [confirm_delete_id, setConfirmDeleteId] = React.useState('');
    const [show_save, setShowSave] = React.useState(false);
    const [save_name, setSaveName] = React.useState('');
    const [save_description, setSaveDescription] = React.useState('');
    const [save_category, setSaveCategory] = React.useState('Uncategorised');

    const refresh = React.useCallback(() => {
        setBots(loadBots(scope));
    }, [scope]);

    React.useEffect(() => {
        if (!is_open) return;
        setMessage('');
        setShowSave(false);
        setEditingId('');
        setConfirmDeleteId('');
        const existing = loadBots(scope);
        if (existing.length > 0) {
            setBots(existing);
            return;
        }
        getSavedWorkspaces().then(saved => {
            const seeded = seedBots(
                scope,
                (saved ?? []).map((bot: { id?: string; name: string; xml: string; timestamp?: number }) => ({
                    id: bot.id,
                    name: bot.name,
                    xml: bot.xml,
                    timestamp: bot.timestamp,
                }))
            );
            setBots(seeded);
        });
    }, [is_open, scope]);

    React.useEffect(() => {
        if (is_open) refresh();
    }, [is_open, refresh]);

    const close = () => {
        setMessage('');
        onClose();
    };

    const saveCurrent = () => {
        const xml = workspaceXml();
        if (!xml) {
            setMessage('Add blocks to the workspace before you save a bot.');
            return;
        }
        const name = save_name.trim() || `Bot ${new Date().toLocaleDateString()}`;
        const bot = addBot(scope, {
            name,
            xml,
            description: save_description,
            category: save_category,
        });
        if (!bot) {
            setMessage('The bot could not be saved. Your device storage may be full.');
            return;
        }
        setSaveName('');
        setSaveDescription('');
        setShowSave(false);
        setMessage(`Saved "${bot.name}".`);
        refresh();
    };

    const startEdit = (bot: TBotLibraryEntry) => {
        setEditingId(bot.id);
        setEditName(bot.name);
        setEditDescription(bot.description);
        setEditCategory(bot.category);
        setConfirmDeleteId('');
    };

    const saveEdit = (id: string) => {
        if (updateBot(scope, id, { name: edit_name, description: edit_description, category: edit_category })) {
            setEditingId('');
            setMessage('Bot details updated.');
            refresh();
        } else {
            setMessage('Enter a bot name before you save.');
        }
    };

    const openBot = async (bot: TBotLibraryEntry) => {
        if (run_panel?.is_running) {
            setMessage('Stop the running bot before you open another bot.');
            return;
        }
        const workspace = getBotBlockly()?.derivWorkspace;
        if (!workspace) {
            setMessage('The Bot Builder is not ready. Open the Bot Builder and try again.');
            return;
        }
        setBusyId(bot.id);
        setMessage('');
        try {
            const result = (await load({
                block_string: bot.xml,
                file_name: bot.name,
                workspace,
                from: save_types.LOCAL,
                strategy_id: bot.id,
                drop_event: {},
                showIncompatibleStrategyDialog: false,
                show_snackbar: false,
            })) as { error?: string } | undefined;
            if (result?.error) {
                setMessage(result.error);
            } else {
                dashboard.setActiveTab(1);
                close();
            }
        } catch {
            setMessage('The bot could not be opened. The workspace was not changed.');
        } finally {
            setBusyId('');
        }
    };

    const exportBot = (bot: TBotLibraryEntry) => {
        const blob = new Blob([bot.xml], { type: 'application/xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = getBotXmlName(bot.name);
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
    };

    const remove = (id: string) => {
        if (removeBot(scope, id)) {
            setConfirmDeleteId('');
            setMessage('Bot deleted.');
            refresh();
        } else {
            setMessage('The bot could not be deleted.');
        }
    };

    const duplicate = (id: string) => {
        const copy = duplicateBot(scope, id);
        if (copy) {
            setMessage(`Copied as "${copy.name}".`);
            refresh();
        } else {
            setMessage('The bot could not be copied.');
        }
    };

    const visible = bots
        .filter(bot => (favourites_only ? bot.favourite : true))
        .filter(bot => (category === 'All' ? true : bot.category === category))
        .filter(bot => {
            const search = query.trim().toLowerCase();
            if (!search) return true;
            return `${bot.name} ${bot.description}`.toLowerCase().includes(search);
        })
        .sort((a, b) => {
            if (sort === 'name') return a.name.localeCompare(b.name);
            if (sort === 'created') return b.created_at - a.created_at;
            return b.updated_at - a.updated_at;
        });

    const content = (
        <div className='my-bots'>
            <div className='my-bots__toolbar'>
                <button type='button' className='my-bots__button my-bots__button--primary' onClick={() => setShowSave(true)}>
                    {localize('Save current workspace')}
                </button>
                {onImportXml && (
                    <button
                        type='button'
                        className='my-bots__button'
                        onClick={() => {
                            close();
                            onImportXml();
                        }}
                    >
                        {localize('Import XML')}
                    </button>
                )}
                <span className='my-bots__scope'>
                    {client?.loginid ? `Account ${client.loginid}` : localize('Guest library on this device')}
                </span>
            </div>

            {message && (
                <div className='my-bots__message' role='status'>
                    {message}
                </div>
            )}

            {show_save && (
                <div className='my-bots__save'>
                    <h4>{localize('Save current workspace as a bot')}</h4>
                    <div className='my-bots__save-grid'>
                        <label>
                            {localize('Bot name')}
                            <input
                                value={save_name}
                                onChange={event => setSaveName(event.target.value)}
                                maxLength={50}
                                placeholder={localize('My bot')}
                                autoFocus
                            />
                        </label>
                        <label>
                            {localize('Category')}
                            <select value={save_category} onChange={event => setSaveCategory(event.target.value)}>
                                {BOT_CATEGORIES.map(item => (
                                    <option key={item} value={item}>
                                        {item}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='my-bots__save-description'>
                            {localize('Description (optional)')}
                            <input
                                value={save_description}
                                onChange={event => setSaveDescription(event.target.value)}
                                maxLength={120}
                                placeholder={localize('What this bot does')}
                            />
                        </label>
                    </div>
                    <div className='my-bots__save-actions'>
                        <button type='button' className='my-bots__button' onClick={() => setShowSave(false)}>
                            {localize('Cancel')}
                        </button>
                        <button type='button' className='my-bots__button my-bots__button--primary' onClick={saveCurrent}>
                            {localize('Save bot')}
                        </button>
                    </div>
                </div>
            )}

            <div className='my-bots__filters'>
                <input
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder={localize('Search bots')}
                    aria-label={localize('Search bots')}
                />
                <select value={category} onChange={event => setCategory(event.target.value)} aria-label={localize('Filter by category')}>
                    <option value='All'>{localize('All categories')}</option>
                    {BOT_CATEGORIES.map(item => (
                        <option key={item} value={item}>
                            {item}
                        </option>
                    ))}
                </select>
                <select
                    value={sort}
                    onChange={event => setSort(event.target.value as 'updated' | 'created' | 'name')}
                    aria-label={localize('Sort bots')}
                >
                    <option value='updated'>{localize('Last modified')}</option>
                    <option value='created'>{localize('Date created')}</option>
                    <option value='name'>{localize('Name A–Z')}</option>
                </select>
                <button
                    type='button'
                    className={`my-bots__button ${favourites_only ? 'is-active' : ''}`}
                    onClick={() => setFavouritesOnly(!favourites_only)}
                    aria-pressed={favourites_only}
                >
                    {localize('Favourites')}
                </button>
                <span className='my-bots__count'>
                    {visible.length} / {bots.length}
                </span>
            </div>

            {visible.length === 0 ? (
                <div className='my-bots__empty'>
                    <strong>{bots.length === 0 ? localize('No saved bots yet') : localize('No bots match these filters')}</strong>
                    <span>
                        {bots.length === 0
                            ? localize('Save the current workspace, or import an XML bot file.')
                            : localize('Change the search or filters to see your bots.')}
                    </span>
                </div>
            ) : (
                <div className='my-bots__grid'>
                    {visible.map(bot => (
                        <article className='my-bots__card' key={bot.id}>
                            {editing_id === bot.id ? (
                                <div className='my-bots__edit'>
                                    <label>
                                        {localize('Name')}
                                        <input value={edit_name} onChange={event => setEditName(event.target.value)} maxLength={50} />
                                    </label>
                                    <label>
                                        {localize('Description')}
                                        <input
                                            value={edit_description}
                                            onChange={event => setEditDescription(event.target.value)}
                                            maxLength={120}
                                        />
                                    </label>
                                    <label>
                                        {localize('Category')}
                                        <select value={edit_category} onChange={event => setEditCategory(event.target.value)}>
                                            {BOT_CATEGORIES.map(item => (
                                                <option key={item} value={item}>
                                                    {item}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <div className='my-bots__card-actions'>
                                        <button type='button' className='my-bots__link' onClick={() => setEditingId('')}>
                                            {localize('Cancel')}
                                        </button>
                                        <button
                                            type='button'
                                            className='my-bots__link is-primary'
                                            onClick={() => saveEdit(bot.id)}
                                        >
                                            {localize('Save')}
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    <div className='my-bots__card-head'>
                                        <div>
                                            <h4 title={bot.name}>{bot.name}</h4>
                                            <span className='my-bots__category'>{bot.category}</span>
                                        </div>
                                        <button
                                            type='button'
                                            className={`my-bots__star ${bot.favourite ? 'is-active' : ''}`}
                                            aria-label={
                                                bot.favourite
                                                    ? localize('Remove from favourites')
                                                    : localize('Add to favourites')
                                            }
                                            aria-pressed={bot.favourite}
                                            onClick={() => {
                                                toggleFavourite(scope, bot.id);
                                                refresh();
                                            }}
                                        >
                                            {bot.favourite ? '★' : '☆'}
                                        </button>
                                    </div>
                                    <p className='my-bots__description'>
                                        {bot.description || localize('No description')}
                                    </p>
                                    <dl className='my-bots__dates'>
                                        <div>
                                            <dt>{localize('Created')}</dt>
                                            <dd>{formatDate(bot.created_at)}</dd>
                                        </div>
                                        <div>
                                            <dt>{localize('Modified')}</dt>
                                            <dd>{formatDate(bot.updated_at)}</dd>
                                        </div>
                                    </dl>
                                    <div className='my-bots__card-actions'>
                                        <button
                                            type='button'
                                            className='my-bots__link is-primary'
                                            onClick={() => openBot(bot)}
                                            disabled={busy_id === bot.id}
                                        >
                                            {busy_id === bot.id ? localize('Opening...') : localize('Open')}
                                        </button>
                                        <button type='button' className='my-bots__link' onClick={() => startEdit(bot)}>
                                            {localize('Edit')}
                                        </button>
                                        <button type='button' className='my-bots__link' onClick={() => duplicate(bot.id)}>
                                            {localize('Duplicate')}
                                        </button>
                                        <button type='button' className='my-bots__link' onClick={() => exportBot(bot)}>
                                            {localize('Export XML')}
                                        </button>
                                        {confirm_delete_id === bot.id ? (
                                            <span className='my-bots__confirm'>
                                                <button
                                                    type='button'
                                                    className='my-bots__link is-danger'
                                                    onClick={() => remove(bot.id)}
                                                >
                                                    {localize('Confirm delete')}
                                                </button>
                                                <button
                                                    type='button'
                                                    className='my-bots__link'
                                                    onClick={() => setConfirmDeleteId('')}
                                                >
                                                    {localize('Keep')}
                                                </button>
                                            </span>
                                        ) : (
                                            <button
                                                type='button'
                                                className='my-bots__link is-danger'
                                                onClick={() => setConfirmDeleteId(bot.id)}
                                            >
                                                {localize('Delete')}
                                            </button>
                                        )}
                                    </div>
                                </>
                            )}
                        </article>
                    ))}
                </div>
            )}

            <p className='my-bots__note'>
                {localize(
                    'Bots are saved on this device for this account only. Opening a bot loads its blocks. It does not start the bot.'
                )}
            </p>
        </div>
    );

    return (
        <Modal
            title={localize('My bots')}
            className='my-bots-modal'
            width={isDesktop ? '110rem' : '96vw'}
            height={isDesktop ? '86vh' : '90vh'}
            is_open={is_open}
            toggleModal={close}
        >
            <Modal.Body>{content}</Modal.Body>
        </Modal>
    );
});

export default MyBotsModal;
