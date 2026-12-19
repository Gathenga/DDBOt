import React from 'react';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { load, save_types } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { getBotBlockly } from '@/pages/bot-builder/blockly-access';
import { saveXmlFile } from '@/pages/free-bots/marketplace-api';
import { addBot, BOT_CATEGORIES, getBotXmlName, getLibraryScope, loadBots, removeBot, updateBot } from './bot-library';
import {
    cachePersonalBots,
    createPersonalBot,
    deletePersonalBot,
    fetchPersonalBot,
    isPersonalLibrarySignedIn,
    listPersonalBots,
    updatePersonalBot,
} from './personal-bot-api';
import './my-bots-modal.scss';

type TBotView = {
    id: string;
    name: string;
    description: string;
    category: string;
    folder: string;
    xml?: string;
    created_at: number;
    updated_at: number;
    favourite: boolean;
    online: boolean;
};

type TPersonalBotsPanelProps = {
    onClose?: () => void;
    onImportXml?: () => void;
};

const formatDate = (timestamp: number) =>
    new Date(timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const readWorkspaceXml = (): string | null => {
    const blockly = getBotBlockly();
    const workspace = blockly?.derivWorkspace;
    if (!workspace || !blockly?.Xml || workspace.getTopBlocks().length === 0) return null;
    const dom = blockly.Xml.workspaceToDom(workspace);
    dom.setAttribute('is_dbot', 'true');
    return blockly.Xml.domToPrettyText(dom);
};

/**
 * My Bot Library: persistent on the signed-in Deriv account through the
 * marketplace API. When signed out (or when the backend is unreachable) it
 * falls back to this device and says so clearly.
 */
const PersonalBotsPanel = observer(({ onClose, onImportXml }: TPersonalBotsPanelProps) => {
    const { client, dashboard, run_panel } = useStore();
    const scope = getLibraryScope(client?.loginid);
    const signed_in = Boolean(client?.is_logged_in && client?.loginid && isPersonalLibrarySignedIn());

    const [bots, setBots] = React.useState<TBotView[]>([]);
    const [using_account, setUsingAccount] = React.useState(false);
    const [loading, setLoading] = React.useState(false);
    const [error, setError] = React.useState('');
    const [message, setMessage] = React.useState('');
    const [query, setQuery] = React.useState('');
    const [folder, setFolder] = React.useState('All');
    const [sort, setSort] = React.useState<'updated' | 'created' | 'name'>('updated');
    const [busy, setBusy] = React.useState('');
    const [editing_id, setEditingId] = React.useState('');
    const [edit_name, setEditName] = React.useState('');
    const [edit_description, setEditDescription] = React.useState('');
    const [edit_category, setEditCategory] = React.useState('Uncategorised');
    const [edit_folder, setEditFolder] = React.useState('Saved');
    const [confirm_delete_id, setConfirmDeleteId] = React.useState('');
    const [show_save, setShowSave] = React.useState(false);
    const [save_name, setSaveName] = React.useState('');
    const [save_description, setSaveDescription] = React.useState('');
    const [save_category, setSaveCategory] = React.useState('Uncategorised');
    const [save_folder, setSaveFolder] = React.useState('Saved');

    const loadLocal = React.useCallback(() => {
        setBots(
            loadBots(scope).map(bot => ({
                id: bot.id,
                name: bot.name,
                description: bot.description,
                category: bot.category,
                folder: 'Saved',
                xml: bot.xml,
                created_at: bot.created_at,
                updated_at: bot.updated_at,
                favourite: bot.favourite,
                online: false,
            }))
        );
    }, [scope]);

    const refresh = React.useCallback(async () => {
        setError('');
        if (!signed_in) {
            setUsingAccount(false);
            loadLocal();
            return;
        }
        setLoading(true);
        try {
            const result = await listPersonalBots();
            if (!result.online) {
                setUsingAccount(false);
                setError(
                    `${result.error || 'The account bot library is unavailable.'} Showing bots saved on this device until the service is available.`
                );
                loadLocal();
                return;
            }
            setUsingAccount(true);
            const views: TBotView[] = result.bots.map(bot => ({
                id: bot.id,
                name: bot.name,
                description: bot.description,
                category: bot.category,
                folder: bot.folder || 'Saved',
                created_at: bot.created_at,
                updated_at: bot.updated_at,
                favourite: Boolean(bot.favourite),
                online: true,
            }));
            setBots(views);
            cachePersonalBots(client.loginid || '', result.bots);
        } catch (err) {
            setUsingAccount(false);
            setError((err as Error)?.message || 'The account bot library is unavailable.');
            loadLocal();
        } finally {
            setLoading(false);
        }
    }, [client?.loginid, loadLocal, signed_in]);

    React.useEffect(() => {
        refresh();
    }, [refresh]);

    React.useEffect(() => {
        setMessage('');
        setError('');
        setEditingId('');
        setConfirmDeleteId('');
        setShowSave(false);
    }, [scope]);

    const notify = (text: string, tone: 'ok' | 'error' = 'ok') => {
        setMessage(text);
        if (tone === 'error') botNotification(text, undefined, { type: 'error', autoClose: 5000 });
    };

    const getXml = async (bot: TBotView): Promise<string> => {
        if (bot.xml) return bot.xml;
        if (bot.online) {
            const full = await fetchPersonalBot(bot.id);
            if (!full.xml) throw new Error('The saved bot XML is missing.');
            return full.xml;
        }
        const local = loadBots(scope).find(entry => entry.id === bot.id);
        if (!local) throw new Error('The bot file could not be loaded.');
        return local.xml;
    };

    const saveCurrent = async () => {
        const xml = readWorkspaceXml();
        if (!xml) {
            notify('Add blocks to the workspace before you save a bot.', 'error');
            return;
        }
        const name = save_name.trim() || `Bot ${new Date().toLocaleDateString()}`;
        const description = save_description.trim();
        const category = save_category;
        const folder_name = save_folder.trim() || 'Saved';
        setBusy('save');
        try {
            if (using_account) {
                await createPersonalBot({ name, xml, description, category, folder: folder_name, source: 'workspace' });
                notify(`Saved "${name}" to your account library. It is available on every device you sign in from.`);
                await refresh();
            } else {
                if (signed_in) {
                    // Keep a local copy when the backend is down, so no work is lost.
                    const local = addBot(scope, { name, xml, description, category });
                    if (!local) throw new Error('The bot could not be saved on this device.');
                    notify(`Saved "${name}" on this device. The account service is unavailable, so it was not synced yet.`);
                    loadLocal();
                } else {
                    const local = addBot(scope, { name, xml, description, category });
                    if (!local) throw new Error('The bot could not be saved. Device storage may be full.');
                    notify(`Saved "${name}" on this device. Sign in to keep bots across devices.`);
                    loadLocal();
                }
            }
            setSaveName('');
            setSaveDescription('');
            setShowSave(false);
        } catch (err) {
            notify((err as Error)?.message || 'The bot could not be saved.', 'error');
        } finally {
            setBusy('');
        }
    };

    const startEdit = (bot: TBotView) => {
        setEditingId(bot.id);
        setEditName(bot.name);
        setEditDescription(bot.description);
        setEditCategory(bot.category);
        setEditFolder(bot.folder || 'Saved');
        setConfirmDeleteId('');
    };

    const saveEdit = async (bot: TBotView) => {
        if (!edit_name.trim()) {
            notify('Enter a bot name before you save.', 'error');
            return;
        }
        setBusy(`edit-${bot.id}`);
        try {
            if (bot.online) {
                await updatePersonalBot(bot.id, {
                    name: edit_name.trim(),
                    description: edit_description.trim(),
                    category: edit_category,
                    folder: edit_folder.trim() || 'Saved',
                });
                notify('Bot details updated.');
            } else {
                const ok = updateBot(scope, bot.id, {
                    name: edit_name.trim(),
                    description: edit_description.trim(),
                    category: edit_category,
                });
                if (!ok) throw new Error('Enter a bot name before you save.');
                notify('Bot details updated on this device.');
            }
            setEditingId('');
            await refresh();
        } catch (err) {
            notify((err as Error)?.message || 'The bot details could not be saved.', 'error');
        } finally {
            setBusy('');
        }
    };

    const openBot = async (bot: TBotView) => {
        if (run_panel?.is_running) {
            notify('Stop the running bot before you open another bot.', 'error');
            return;
        }
        const workspace = getBotBlockly()?.derivWorkspace;
        const blockly = getBotBlockly();
        if (!workspace || !blockly) {
            notify('The Bot Builder is not ready. Open the Bot Builder and try again.', 'error');
            return;
        }
        setBusy(`open-${bot.id}`);
        setMessage('');
        try {
            const xml = await getXml(bot);
            const result = (await load({
                block_string: xml,
                file_name: bot.name,
                workspace,
                from: save_types.LOCAL,
                strategy_id: bot.id,
                drop_event: {},
                showIncompatibleStrategyDialog: false,
                show_snackbar: false,
            })) as { error?: string } | undefined;
            if (result?.error) {
                notify(result.error, 'error');
                return;
            }
            dashboard.setActiveTab(1);
            if (typeof window !== 'undefined' && window.location.hash !== '#bot_builder') window.location.hash = '#bot_builder';
            onClose?.();
        } catch (err) {
            notify((err as Error)?.message || 'The bot could not be opened. The workspace was not changed.', 'error');
        } finally {
            setBusy('');
        }
    };

    const exportBot = async (bot: TBotView) => {
        setBusy(`export-${bot.id}`);
        try {
            const xml = await getXml(bot);
            saveXmlFile(getBotXmlName(bot.name), xml);
            notify(`Downloaded "${getBotXmlName(bot.name)}".`);
        } catch (err) {
            notify((err as Error)?.message || 'The bot could not be exported.', 'error');
        } finally {
            setBusy('');
        }
    };

    const duplicate = async (bot: TBotView) => {
        setBusy(`copy-${bot.id}`);
        try {
            const xml = await getXml(bot);
            const name = `${bot.name} copy`.slice(0, 80);
            if (bot.online) {
                await createPersonalBot({
                    name,
                    xml,
                    description: bot.description,
                    category: bot.category,
                    folder: bot.folder,
                    source: 'duplicate',
                });
                notify(`Copied as "${name}".`);
                await refresh();
            } else {
                const copy = addBot(scope, { name, xml, description: bot.description, category: bot.category });
                if (!copy) throw new Error('The bot could not be copied.');
                notify(`Copied as "${copy.name}" on this device.`);
                loadLocal();
            }
        } catch (err) {
            notify((err as Error)?.message || 'The bot could not be copied.', 'error');
        } finally {
            setBusy('');
        }
    };

    const remove = async (bot: TBotView) => {
        setBusy(`delete-${bot.id}`);
        try {
            if (bot.online) {
                await deletePersonalBot(bot.id);
            } else if (!removeBot(scope, bot.id)) {
                throw new Error('The bot could not be deleted.');
            }
            setConfirmDeleteId('');
            notify('Bot deleted.');
            await refresh();
        } catch (err) {
            notify((err as Error)?.message || 'The bot could not be deleted.', 'error');
        } finally {
            setBusy('');
        }
    };

    const toggleFavourite = async (bot: TBotView) => {
        if (bot.online) {
            try {
                await updatePersonalBot(bot.id, { favourite: !bot.favourite });
                await refresh();
            } catch (err) {
                notify((err as Error)?.message || 'The favourite could not be changed.', 'error');
            }
        } else {
            const local = loadBots(scope).find(entry => entry.id === bot.id);
            if (local) updateBot(scope, bot.id, { favourite: !local.favourite });
            loadLocal();
        }
    };

    const importXmlFile = async (file?: File | null) => {
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
            notify('The XML file is larger than 2 MB.', 'error');
            return;
        }
        setBusy('import');
        try {
            const xml = await file.text();
            const prepared = xml.replace(
                /(<block\b[^>]*\btype=)(["'])(apollo_purchase|btnotify|set_tp|set_sl)\2/g,
                (_match, prefix: string, quote: string, type: string) =>
                    `${prefix}${quote}${({ apollo_purchase: 'purchase', btnotify: 'notify', set_tp: 'useless_block', set_sl: 'useless_block' } as Record<string, string>)[type] ?? type}${quote}`
            );
            const name = file.name.replace(/\.[^/.]+$/, '').slice(0, 80) || 'Imported bot';
            if (using_account) {
                await createPersonalBot({ name, xml: prepared, file_name: file.name, category: 'Imported', folder: 'Imported', source: 'import' });
                notify(`Imported "${name}" into your account library. It is private and not published.`);
                await refresh();
            } else {
                const saved = addBot(scope, { name, xml: prepared, category: 'Imported' });
                if (!saved) throw new Error('The bot could not be saved. Device storage may be full.');
                notify(`Saved "${saved.name}" on this device. Sign in to sync it across devices.`);
                loadLocal();
            }
        } catch (err) {
            notify((err as Error)?.message || 'The XML bot could not be imported.', 'error');
        } finally {
            setBusy('');
            const input = document.getElementById('pb-panel-import') as HTMLInputElement | null;
            if (input) input.value = '';
        }
    };

    const folder_names = React.useMemo(() => {
        const names = new Set<string>(['Saved']);
        bots.forEach(bot => {
            if (bot.folder) names.add(bot.folder);
        });
        return Array.from(names).sort((a, b) => a.localeCompare(b));
    }, [bots]);

    const visible = bots
        .filter(bot => (folder === 'All' ? true : (bot.folder || 'Saved') === folder))
        .filter(bot => {
            const search = query.trim().toLowerCase();
            if (!search) return true;
            return `${bot.name} ${bot.description} ${bot.category} ${bot.folder}`.toLowerCase().includes(search);
        })
        .sort((a, b) => {
            if (sort === 'name') return a.name.localeCompare(b.name);
            if (sort === 'created') return b.created_at - a.created_at;
            return b.updated_at - a.updated_at;
        });

    const categories = Array.from(new Set([...BOT_CATEGORIES, ...bots.map(bot => bot.category)]));

    return (
        <div className='my-bots' data-testid='personal-bots-panel'>
            <div className='my-bots__toolbar'>
                <button type='button' className='my-bots__button my-bots__button--primary' onClick={() => setShowSave(true)}>
                    Save current workspace
                </button>
                <label className='my-bots__button my-bots__file-btn'>
                    Import XML file
                    <input
                        id='pb-panel-import'
                        type='file'
                        accept='.xml,application/xml,text/xml,*/*'
                        onChange={event => importXmlFile(event.target.files?.[0])}
                        style={{ display: 'none' }}
                    />
                </label>
                {onImportXml && (
                    <button
                        type='button'
                        className='my-bots__button'
                        onClick={() => {
                            onClose?.();
                            onImportXml();
                        }}
                    >
                        External import
                    </button>
                )}
                <span className='my-bots__scope'>
                    {using_account
                        ? `Saved to account ${client?.loginid} · available on all devices`
                        : signed_in
                          ? 'Account storage unavailable · showing this device'
                          : client?.loginid
                            ? `Not synced to account ${client.loginid} · saved on this device`
                            : 'Guest library · sign in to keep bots across devices'}
                </span>
            </div>

            {loading && <div className='my-bots__message'>Loading your saved bots…</div>}
            {error && (
                <div className='my-bots__message' role='alert' style={{ borderColor: '#f59e0b' }}>
                    <strong>Account library notice:</strong> {error}{' '}
                    <button type='button' className='my-bots__link' onClick={() => refresh()}>
                        Retry
                    </button>
                </div>
            )}
            {message && (
                <div className='my-bots__message' role='status'>
                    {message}
                </div>
            )}

            {show_save && (
                <div className='my-bots__save'>
                    <h4>Save current workspace as a bot</h4>
                    <div className='my-bots__save-grid'>
                        <label>
                            Bot name
                            <input
                                value={save_name}
                                onChange={event => setSaveName(event.target.value)}
                                maxLength={80}
                                placeholder='My bot'
                                autoFocus
                            />
                        </label>
                        <label>
                            Category
                            <select value={save_category} onChange={event => setSaveCategory(event.target.value)}>
                                {categories.map(item => (
                                    <option key={item} value={item}>
                                        {item}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Folder
                            <input
                                value={save_folder}
                                onChange={event => setSaveFolder(event.target.value)}
                                maxLength={40}
                                placeholder='Saved'
                                list='pb-folder-options'
                            />
                            <datalist id='pb-folder-options'>
                                {folder_names.map(name => (
                                    <option key={name} value={name} />
                                ))}
                            </datalist>
                        </label>
                        <label className='my-bots__save-description'>
                            Description (optional)
                            <input
                                value={save_description}
                                onChange={event => setSaveDescription(event.target.value)}
                                maxLength={120}
                                placeholder='What this bot does'
                            />
                        </label>
                    </div>
                    <div className='my-bots__save-actions'>
                        <button type='button' className='my-bots__button' onClick={() => setShowSave(false)}>
                            Cancel
                        </button>
                        <button type='button' className='my-bots__button my-bots__button--primary' onClick={saveCurrent} disabled={busy === 'save'}>
                            {busy === 'save' ? 'Saving…' : 'Save bot'}
                        </button>
                    </div>
                </div>
            )}

            <div className='my-bots__filters'>
                <input
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder='Search saved bots'
                    aria-label='Search saved bots'
                />
                <select value={folder} onChange={event => setFolder(event.target.value)} aria-label='Filter by folder'>
                    <option value='All'>All folders</option>
                    {folder_names.map(name => (
                        <option key={name} value={name}>
                            {name}
                        </option>
                    ))}
                </select>
                <select value={sort} onChange={event => setSort(event.target.value as 'updated' | 'created' | 'name')} aria-label='Sort bots'>
                    <option value='updated'>Last modified</option>
                    <option value='created'>Date created</option>
                    <option value='name'>Name A–Z</option>
                </select>
                <span className='my-bots__count'>
                    {visible.length} / {bots.length}
                </span>
            </div>

            {visible.length === 0 ? (
                <div className='my-bots__empty'>
                    <strong>{bots.length === 0 ? 'No saved bots yet' : 'No bots match these filters'}</strong>
                    <span>
                        {bots.length === 0
                            ? 'Save the current workspace, or import an XML bot file. Bots are saved privately and never published automatically.'
                            : 'Change the search, folder or sort to see your bots.'}
                    </span>
                </div>
            ) : (
                <div className='my-bots__grid'>
                    {visible.map(bot => (
                        <article className='my-bots__card' key={bot.id} data-testid={`personal-bot-${bot.id}`}>
                            {editing_id === bot.id ? (
                                <div className='my-bots__edit'>
                                    <label>
                                        Name
                                        <input value={edit_name} onChange={event => setEditName(event.target.value)} maxLength={80} />
                                    </label>
                                    <label>
                                        Description
                                        <input value={edit_description} onChange={event => setEditDescription(event.target.value)} maxLength={120} />
                                    </label>
                                    <label>
                                        Category
                                        <select value={edit_category} onChange={event => setEditCategory(event.target.value)}>
                                            {categories.map(item => (
                                                <option key={item} value={item}>
                                                    {item}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <label>
                                        Folder
                                        <input
                                            value={edit_folder}
                                            onChange={event => setEditFolder(event.target.value)}
                                            maxLength={40}
                                            list='pb-folder-options'
                                        />
                                    </label>
                                    <div className='my-bots__card-actions'>
                                        <button type='button' className='my-bots__link' onClick={() => setEditingId('')}>
                                            Cancel
                                        </button>
                                        <button
                                            type='button'
                                            className='my-bots__link is-primary'
                                            onClick={() => saveEdit(bot)}
                                            disabled={busy === `edit-${bot.id}`}
                                        >
                                            {busy === `edit-${bot.id}` ? 'Saving…' : 'Save'}
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    <div className='my-bots__card-head'>
                                        <div>
                                            <h4 title={bot.name}>{bot.name}</h4>
                                            <span className='my-bots__category'>
                                                {bot.category} · {bot.folder || 'Saved'}
                                            </span>
                                        </div>
                                        <button
                                            type='button'
                                            className={`my-bots__star ${bot.favourite ? 'is-active' : ''}`}
                                            aria-label={bot.favourite ? 'Remove from favourites' : 'Add to favourites'}
                                            aria-pressed={bot.favourite}
                                            onClick={() => toggleFavourite(bot)}
                                        >
                                            {bot.favourite ? '★' : '☆'}
                                        </button>
                                    </div>
                                    <p className='my-bots__description'>{bot.description || 'No description'}</p>
                                    <dl className='my-bots__dates'>
                                        <div>
                                            <dt>Created</dt>
                                            <dd>{formatDate(bot.created_at)}</dd>
                                        </div>
                                        <div>
                                            <dt>Modified</dt>
                                            <dd>{formatDate(bot.updated_at)}</dd>
                                        </div>
                                    </dl>
                                    <div className='my-bots__card-actions'>
                                        <button
                                            type='button'
                                            className='my-bots__link is-primary'
                                            onClick={() => openBot(bot)}
                                            disabled={busy === `open-${bot.id}`}
                                        >
                                            {busy === `open-${bot.id}` ? 'Opening…' : 'Open'}
                                        </button>
                                        <button type='button' className='my-bots__link' onClick={() => startEdit(bot)}>
                                            Edit
                                        </button>
                                        <button
                                            type='button'
                                            className='my-bots__link'
                                            onClick={() => duplicate(bot)}
                                            disabled={busy === `copy-${bot.id}`}
                                        >
                                            Duplicate
                                        </button>
                                        <button
                                            type='button'
                                            className='my-bots__link'
                                            onClick={() => exportBot(bot)}
                                            disabled={busy === `export-${bot.id}`}
                                        >
                                            {busy === `export-${bot.id}` ? 'Exporting…' : 'Export XML'}
                                        </button>
                                        {confirm_delete_id === bot.id ? (
                                            <span className='my-bots__confirm'>
                                                <button
                                                    type='button'
                                                    className='my-bots__link is-danger'
                                                    onClick={() => remove(bot)}
                                                    disabled={busy === `delete-${bot.id}`}
                                                >
                                                    {busy === `delete-${bot.id}` ? 'Deleting…' : 'Confirm delete'}
                                                </button>
                                                <button type='button' className='my-bots__link' onClick={() => setConfirmDeleteId('')}>
                                                    Keep
                                                </button>
                                            </span>
                                        ) : (
                                            <button
                                                type='button'
                                                className='my-bots__link is-danger'
                                                onClick={() => setConfirmDeleteId(bot.id)}
                                            >
                                                Delete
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
                {using_account
                    ? 'Bots are saved privately to your Deriv account. They stay available after refresh, sign-out and on other devices. Saving here never publishes a bot.'
                    : 'Bots are saved on this device only. Sign in with Deriv to keep them across devices.'}{' '}
                Opening a bot loads its blocks. It does not start the bot.
            </p>
        </div>
    );
});

export default PersonalBotsPanel;
