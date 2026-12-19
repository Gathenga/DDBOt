import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { useStore } from '@/hooks/useStore';
import { getBotBlockly } from '@/pages/bot-builder/blockly-access';
import { loadXmlIntoBotBuilder } from '@/pages/bot-builder/load-xml-bot';
import { addBot, getLibraryScope } from '@/pages/bot-builder/my-bots/bot-library';
import PersonalBotsPanel from '@/pages/bot-builder/my-bots/personal-bots-panel';
import { createPersonalBot, isPersonalLibrarySignedIn } from '@/pages/bot-builder/my-bots/personal-bot-api';
import { formatFileSize, MAX_XML_FILE_SIZE, normaliseLegacyBotXml, validateBotXml } from '@/pages/bot-builder/xml-import/xml-validator';
import { startDerivOAuthLogin } from '@/utils/deriv-oauth';
import {
    isMarketplaceSignedIn,
    MarketplaceBot,
    MarketplaceBotDetail,
    marketplaceFetchXml,
    MarketplaceMeta,
    marketplaceRequest,
    saveXmlFile,
} from './marketplace-api';
import { marketplaceCategoriesFallback } from './marketplace-panel';
import StrategyDesignerCard from './strategy-designer-panel';
import {
    BotCard,
    DEFAULT_CONTRACT_TYPES,
    DEFAULT_MARKETS,
    errorMessage,
    formatCount,
    formatMarketplaceDate,
    TXmlPreviewValidation,
    XmlPreview,
} from './marketplace-shared';

type TMessage = { tone: 'ok' | 'error' | 'info'; text: string } | null;

const useSignedIn = () => {
    const { client } = useStore();
    return Boolean(client?.is_logged_in || isMarketplaceSignedIn());
};

const SignInGate = ({ text }: { text: string }) => {
    const [error, setError] = useState('');
    return (
        <div className='mk-gate'>
            <span className='mk-gate__icon' aria-hidden='true'>
                ◈
            </span>
            <h2>Sign in with Deriv to continue</h2>
            <p>{text}</p>
            {error && <div className='mk-alert mk-alert--error'>{error}</div>}
            <button
                type='button'
                className='mk-btn mk-btn--primary'
                onClick={() => startDerivOAuthLogin({}).catch(err => setError(errorMessage(err)))}
            >
                Sign in with Deriv
            </button>
        </div>
    );
};

const Message = ({ message, onClose }: { message: TMessage; onClose: () => void }) =>
    message ? (
        <div className={classNames('mk-message', `mk-message--${message.tone}`)} role={message.tone === 'error' ? 'alert' : 'status'}>
            <span>{message.text}</span>
            <button type='button' className='mk-message__close' aria-label='Dismiss message' onClick={onClose}>
                ×
            </button>
        </div>
    ) : null;

const useMeta = () => {
    const [meta, setMeta] = useState<MarketplaceMeta | null>(null);
    useEffect(() => {
        marketplaceRequest<MarketplaceMeta>('meta')
            .then(setMeta)
            .catch(() => undefined);
    }, []);
    return meta;
};

// External import must keep working even when the marketplace backend is
// unavailable, so use the live Bot Builder block registry as a fallback.
const knownBlocks = (meta: MarketplaceMeta | null): string[] => {
    const builder_blocks = Object.keys(getBotBlockly()?.Blocks ?? {});
    return Array.from(new Set([...(meta?.known_blocks ?? []), ...builder_blocks]));
};

const validateFileText = (text: string, file_name: string, meta: MarketplaceMeta | null) => {
    const prepared = normaliseLegacyBotXml(text);
    return validateBotXml({ name: file_name, size: prepared.length, text: prepared }, knownBlocks(meta)) as TXmlPreviewValidation;
};

const readFileAsText = async (file: File): Promise<string> => file.text();

const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('The image could not be read.'));
        reader.readAsDataURL(file);
    });

// ---------------------------------------------------------------------------
// Publish / manage bots
// ---------------------------------------------------------------------------

type TPublishForm = {
    name: string;
    description: string;
    category: string;
    markets: string[];
    contract_types: string[];
    recommended_stake: string;
    recommended_duration: string;
    risk: string;
    thumbnail: string;
    version: string;
    changelog: string;
    license: string;
    redistribution: string;
    price_type: string;
    price: string;
    source_url: string;
};

const EMPTY_FORM: TPublishForm = {
    name: '',
    description: '',
    category: 'Rise/Fall Bots',
    markets: ['Volatility Indices'],
    contract_types: ['Rise/Fall'],
    recommended_stake: '1',
    recommended_duration: '1 tick (5 ticks)',
    risk: 'Medium',
    thumbnail: '',
    version: '1.0.0',
    changelog: 'First release.',
    license: 'MIT',
    redistribution: 'allowed_with_attribution',
    price_type: 'free',
    price: '',
    source_url: '',
};

const ChipMultiSelect = ({
    label,
    options,
    selected,
    onChange,
    test_id,
}: {
    label: string;
    options: string[];
    selected: string[];
    onChange: (next: string[]) => void;
    test_id?: string;
}) => {
    const [custom, setCustom] = useState('');
    const toggle = (item: string) => onChange(selected.includes(item) ? selected.filter(value => value !== item) : [...selected, item]);
    const addCustom = () => {
        const value = custom.trim();
        if (!value) return;
        if (!selected.includes(value)) onChange([...selected, value]);
        setCustom('');
    };
    const all = Array.from(new Set([...options, ...selected]));
    return (
        <div className='mk-form__group' data-testid={test_id}>
            <span className='mk-form__label'>{label}</span>
            <div className='mk-chips'>
                {all.map((item, index) => (
                    <button
                        key={`${item}-${index}`}
                        type='button'
                        className={classNames('mk-chip', { 'is-active': selected.includes(item) })}
                        aria-pressed={selected.includes(item)}
                        onClick={() => toggle(item)}
                    >
                        {item}
                    </button>
                ))}
            </div>
            <div className='mk-inline-add'>
                <input
                    value={custom}
                    onChange={event => setCustom(event.target.value)}
                    placeholder={`Add another ${label.toLowerCase()}`}
                    onKeyDown={event => {
                        if (event.key === 'Enter') {
                            event.preventDefault();
                            addCustom();
                        }
                    }}
                />
                <button type='button' className='mk-btn mk-btn--small' onClick={addCustom}>
                    Add
                </button>
            </div>
        </div>
    );
};

export const PublishPanel = observer(() => {
    const { client, run_panel } = useStore();
    const signed_in = useSignedIn();
    const meta = useMeta();
    const [my_bots, setMyBots] = useState<MarketplaceBot[]>([]);
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState('');
    const [message, setMessage] = useState<TMessage>(null);
    const [form, setForm] = useState<TPublishForm>(EMPTY_FORM);
    const [editing_id, setEditingId] = useState('');
    const [xml_text, setXmlText] = useState('');
    const [xml_name, setXmlName] = useState('');
    const [xml_validation, setXmlValidation] = useState<TXmlPreviewValidation | null>(null);
    const [version_bot, setVersionBot] = useState<MarketplaceBot | null>(null);
    const [version_number, setVersionNumber] = useState('');
    const [version_changelog, setVersionChangelog] = useState('');
    const [version_xml, setVersionXml] = useState('');
    const [version_xml_name, setVersionXmlName] = useState('');
    const [version_validation, setVersionValidation] = useState<TXmlPreviewValidation | null>(null);
    const [delete_id, setDeleteId] = useState('');
    const [show_form, setShowForm] = useState(false);
    const form_ref = useRef<HTMLDivElement>(null);

    const notify = (text: string, tone: 'ok' | 'error' | 'info' = 'ok') => {
        setMessage({ tone, text });
        if (tone === 'error') botNotification(text, undefined, { type: 'error', autoClose: 5000 });
    };

    const loadMine = useCallback(async () => {
        if (!signed_in) return;
        setLoading(true);
        try {
            const response = await marketplaceRequest<{ bots: MarketplaceBot[] }>('my/bots');
            setMyBots(response.bots);
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setLoading(false);
        }
    }, [signed_in]);

    useEffect(() => {
        loadMine();
    }, [loadMine]);

    const setField = <K extends keyof TPublishForm>(key: K, value: TPublishForm[K]) => setForm(prev => ({ ...prev, [key]: value }));

    const applyStrategy = (payload: {
        name: string;
        description: string;
        category: string;
        markets: string[];
        contract_types: string[];
        risk: string;
        version: string;
        changelog: string;
        license: string;
        redistribution: string;
        price_type: string;
        price: string;
        stake: string;
        duration: string;
        xml: string;
        xml_name: string;
        validation: TXmlPreviewValidation | null;
    }) => {
        setEditingId('');
        setForm({
            ...EMPTY_FORM,
            name: payload.name,
            description: payload.description,
            category: payload.category,
            markets: payload.markets,
            contract_types: payload.contract_types,
            risk: payload.risk,
            recommended_stake: payload.stake,
            recommended_duration: payload.duration,
            version: payload.version,
            changelog: payload.changelog,
            license: payload.license,
            redistribution: payload.redistribution,
            price_type: payload.price_type,
            price: payload.price,
        });
        setXmlText(payload.xml);
        setXmlName(payload.xml_name);
        setXmlValidation(payload.validation);
        setShowForm(true);
        window.setTimeout(() => form_ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
        // Keep the existing categories in sync when the generated category is not in the fallback list.
        if (!(meta?.categories ?? []).includes(payload.category) && !marketplaceCategoriesFallback.includes(payload.category)) {
            setForm(prev => ({ ...prev, category: 'Custom Strategies' }));
        }
    };

    const resetForm = () => {
        setForm(EMPTY_FORM);
        setEditingId('');
        setXmlText('');
        setXmlName('');
        setXmlValidation(null);
        setShowForm(false);
    };

    const handleXmlFile = async (file?: File | null) => {
        if (!file) return;
        if (file.size > MAX_XML_FILE_SIZE) {
            notify(`The file is too large. The maximum size is ${formatFileSize(MAX_XML_FILE_SIZE)}.`, 'error');
            return;
        }
        try {
            const text = await readFileAsText(file);
            setXmlText(text);
            setXmlName(file.name);
            const validation = validateFileText(text, file.name, meta);
            setXmlValidation(validation);
            if (!form.name && validation.bot_name) setField('name', validation.bot_name.slice(0, 80));
        } catch {
            notify('The file could not be read. Try another file.', 'error');
        }
    };

    const handleThumbnail = async (file?: File | null) => {
        if (!file) return;
        if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
            notify('Choose a PNG, JPEG or WebP image for the thumbnail.', 'error');
            return;
        }
        if (file.size > 240 * 1024) {
            notify('The thumbnail image is too large. Use an image under 240 KB.', 'error');
            return;
        }
        try {
            setField('thumbnail', await readFileAsDataUrl(file));
        } catch (error) {
            notify(errorMessage(error), 'error');
        }
    };

    const startEdit = (bot: MarketplaceBot) => {
        setEditingId(bot.id);
        setForm({
            name: bot.name,
            description: bot.description,
            category: bot.category,
            markets: bot.markets,
            contract_types: bot.contract_types,
            recommended_stake: bot.recommended_stake || '',
            recommended_duration: bot.recommended_duration || '',
            risk: bot.risk,
            thumbnail: bot.thumbnail || '',
            version: bot.version,
            changelog: bot.changelog || '',
            license: bot.license,
            redistribution: bot.redistribution,
            price_type: bot.price_type,
            price: bot.price ? String(bot.price) : '',
            source_url: bot.source_url || '',
        });
        setXmlText('');
        setXmlName('');
        setXmlValidation(null);
        setShowForm(true);
        setMessage(null);
        window.setTimeout(() => form_ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    };

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        setMessage(null);
        if (!signed_in) return;
        const body: Record<string, unknown> = {
            ...form,
            recommended_stake: form.recommended_stake.trim(),
            recommended_duration: form.recommended_duration.trim(),
            price: form.price_type === 'paid' ? Number(form.price) : 0,
        };
        if (!editing_id) {
            if (!xml_text) {
                notify('Select the Deriv XML bot file before you publish.', 'error');
                return;
            }
            body.xml = xml_text;
            body.file_name = xml_name;
        }
        setBusy('submit');
        try {
            const response = editing_id
                ? await marketplaceRequest<{ bot: MarketplaceBotDetail; message: string }>(`bots/${encodeURIComponent(editing_id)}`, {
                      method: 'PATCH',
                      body,
                  })
                : await marketplaceRequest<{ bot: MarketplaceBotDetail; message: string }>('bots', { method: 'POST', body });
            notify(response.message, 'ok');
            resetForm();
            await loadMine();
        } catch (error) {
            const detail = (error as { details?: string[] }).details;
            notify(detail?.length ? detail.join(' ') : errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const openVersion = (bot: MarketplaceBot) => {
        setVersionBot(bot);
        setVersionNumber('');
        setVersionChangelog('');
        setVersionXml('');
        setVersionXmlName('');
        setVersionValidation(null);
        setMessage(null);
        window.setTimeout(() => form_ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    };

    const handleVersionXml = async (file?: File | null) => {
        if (!file) return;
        if (file.size > MAX_XML_FILE_SIZE) {
            notify(`The file is too large. The maximum size is ${formatFileSize(MAX_XML_FILE_SIZE)}.`, 'error');
            return;
        }
        try {
            const text = await readFileAsText(file);
            setVersionXml(text);
            setVersionXmlName(file.name);
            setVersionValidation(validateFileText(text, file.name, meta));
        } catch {
            notify('The file could not be read. Try another file.', 'error');
        }
    };

    const submitVersion = async () => {
        if (!version_bot) return;
        if (!version_xml) {
            notify('Select the new XML file for this version.', 'error');
            return;
        }
        setBusy('version');
        try {
            const response = await marketplaceRequest<{ bot: MarketplaceBotDetail; message: string }>(
                `bots/${encodeURIComponent(version_bot.id)}/versions`,
                { method: 'POST', body: { version: version_number, changelog: version_changelog, xml: version_xml, file_name: version_xml_name } }
            );
            notify(response.message, 'ok');
            setVersionBot(null);
            await loadMine();
        } catch (error) {
            const detail = (error as { details?: string[] }).details;
            notify(detail?.length ? detail.join(' ') : errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const simpleAction = async (path: string, method: string, body: Record<string, unknown> | undefined, fallback: string) => {
        setBusy(path);
        try {
            const response = await marketplaceRequest<{ message?: string }>(path, { method, body });
            notify(response.message || fallback, 'ok');
            await loadMine();
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const deleteBot = async (bot: MarketplaceBot) => {
        setBusy(`delete-${bot.id}`);
        try {
            await marketplaceRequest(`bots/${encodeURIComponent(bot.id)}`, { method: 'DELETE' });
            setDeleteId('');
            notify(`"${bot.name}" was deleted.`, 'ok');
            if (editing_id === bot.id) resetForm();
            await loadMine();
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    /** Download the latest XML of one of my bots, even when it is unpublished. */
    const downloadMine = async (bot: MarketplaceBot) => {
        setBusy(`dl-${bot.id}`);
        try {
            const xml = await marketplaceFetchXml(bot.id, false);
            saveXmlFile(bot.file_name, xml);
            notify(`Downloaded "${bot.file_name}".`, 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    if (!signed_in) {
        return (
            <div className='mk-panel' data-testid='mk-publish'>
                <SignInGate text='Publishing, editing, uploading new versions and viewing your download statistics need a signed-in Deriv account. Your Deriv account id is used as the creator identity.' />
            </div>
        );
    }

    const categories = meta?.categories ?? marketplaceCategoriesFallback;
    const markets = Array.from(new Set([...DEFAULT_MARKETS, ...(meta ? [] : []), ...form.markets]));
    const contract_types = Array.from(new Set([...DEFAULT_CONTRACT_TYPES, ...form.contract_types]));

    return (
        <div className='mk-panel' data-testid='mk-publish'>
            <div className='mk-panel__head'>
                <div>
                    <h1>Publish Bot</h1>
                    <p>Share your own Deriv XML bot with the community. You can edit it, upload new versions and unpublish it at any time.</p>
                </div>
                <button type='button' className='mk-btn mk-btn--primary' onClick={() => { resetForm(); setShowForm(true); }}>
                    + Publish a bot
                </button>
            </div>
            <Message message={message} onClose={() => setMessage(null)} />

            <StrategyDesignerCard
                signed_in={signed_in}
                loginid={client?.loginid}
                validateXml={(xml, file_name) => validateFileText(xml, file_name, meta)}
                onNotify={notify}
                onApplyToPublish={applyStrategy}
            />

            <div ref={form_ref} />

            {version_bot && (
                <div className='mk-form-card' data-testid='mk-version-form'>
                    <div className='mk-form-card__head'>
                        <h2>Upload a new version of “{version_bot.name}”</h2>
                        <button type='button' className='mk-btn mk-btn--ghost mk-btn--small' onClick={() => setVersionBot(null)}>
                            Cancel
                        </button>
                    </div>
                    <p className='mk-muted'>Current version: v{version_bot.version}. Saved users and users who favourited this bot get a notification.</p>
                    <div className='mk-form__grid'>
                        <label>
                            New version number *
                            <input value={version_number} onChange={event => setVersionNumber(event.target.value)} placeholder='1.0.1' maxLength={20} />
                        </label>
                        <label>
                            XML file *
                            <input type='file' accept='.xml,application/xml,text/xml' onChange={event => handleVersionXml(event.target.files?.[0])} />
                        </label>
                        <label className='mk-form__full'>
                            Changelog
                            <textarea rows={3} value={version_changelog} maxLength={2000} onChange={event => setVersionChangelog(event.target.value)} placeholder='What changed in this version?' />
                        </label>
                    </div>
                    {version_validation && <XmlPreview validation={version_validation} source={version_xml_name} />}
                    <div className='mk-form__actions'>
                        <button type='button' className='mk-btn mk-btn--ghost' onClick={() => setVersionBot(null)}>
                            Cancel
                        </button>
                        <button type='button' className='mk-btn mk-btn--primary' onClick={submitVersion} disabled={!version_validation?.ok || busy === 'version'}>
                            {busy === 'version' ? 'Publishing…' : 'Publish new version'}
                        </button>
                    </div>
                </div>
            )}

            {show_form && (
                <form className='mk-form-card' onSubmit={submit} data-testid='mk-publish-form'>
                    <div className='mk-form-card__head'>
                        <h2>{editing_id ? 'Edit bot details' : 'Publish a new bot'}</h2>
                        <button type='button' className='mk-btn mk-btn--ghost mk-btn--small' onClick={resetForm}>
                            Close
                        </button>
                    </div>
                    {editing_id && <p className='mk-muted'>Editing details does not change the XML. Use “Upload new version” to change the bot file.</p>}
                    <div className='mk-form__grid'>
                        <label>
                            Bot name *
                            <input value={form.name} onChange={event => setField('name', event.target.value)} maxLength={80} placeholder='My Martingale Bot' required />
                        </label>
                        <label>
                            Category *
                            <select value={form.category} onChange={event => setField('category', event.target.value)} required>
                                {categories.map(item => (
                                    <option key={item} value={item}>
                                        {item}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='mk-form__full'>
                            Description *
                            <textarea value={form.description} onChange={event => setField('description', event.target.value)} rows={4} maxLength={2000} placeholder='Explain the strategy, the conditions it trades in and what a user should know before running it. (At least 20 characters.)' required />
                        </label>
                        <label>
                            Recommended stake
                            <input value={form.recommended_stake} onChange={event => setField('recommended_stake', event.target.value)} placeholder='1.00' inputMode='decimal' />
                        </label>
                        <label>
                            Recommended duration
                            <input value={form.recommended_duration} onChange={event => setField('recommended_duration', event.target.value)} placeholder='1 tick (5 ticks)' maxLength={30} />
                        </label>
                        <label>
                            Risk classification *
                            <select value={form.risk} onChange={event => setField('risk', event.target.value)}>
                                {(meta?.risk_levels ?? ['Low', 'Medium', 'High']).map(item => (
                                    <option key={item} value={item}>
                                        {item} risk
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Version *
                            <input value={form.version} onChange={event => setField('version', event.target.value)} placeholder='1.0.0' maxLength={20} required disabled={Boolean(editing_id)} />
                        </label>
                        <label>
                            Licence *
                            <select value={form.license} onChange={event => setField('license', event.target.value)}>
                                {(meta?.licenses ?? ['MIT', 'Apache-2.0', 'GPL-3.0', 'CC-BY-4.0', 'All rights reserved', 'Custom']).map(item => (
                                    <option key={item} value={item}>
                                        {item}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            Redistribution permission *
                            <select value={form.redistribution} onChange={event => setField('redistribution', event.target.value)}>
                                <option value='allowed'>Others may share this bot</option>
                                <option value='allowed_with_attribution'>Others may share it with creator credit</option>
                                <option value='not_allowed'>Others may not redistribute this bot</option>
                            </select>
                        </label>
                        <label>
                            Free or paid *
                            <select value={form.price_type} onChange={event => setField('price_type', event.target.value)}>
                                <option value='free'>Free</option>
                                <option value='paid'>Paid (payments not enabled yet)</option>
                            </select>
                        </label>
                        {form.price_type === 'paid' && (
                            <label>
                                Price (USD) *
                                <input value={form.price} onChange={event => setField('price', event.target.value)} inputMode='decimal' placeholder='25' />
                            </label>
                        )}
                        <label>
                            Bot thumbnail or screenshot
                            <input type='file' accept='image/png,image/jpeg,image/webp' onChange={event => handleThumbnail(event.target.files?.[0])} />
                        </label>
                        <label>
                            Original source URL (optional)
                            <input value={form.source_url} onChange={event => setField('source_url', event.target.value)} placeholder='https://example.com/bot-download' />
                        </label>
                        <label className='mk-form__full'>
                            Changelog
                            <textarea value={form.changelog} onChange={event => setField('changelog', event.target.value)} rows={3} maxLength={2000} placeholder='What is in this version?' />
                        </label>
                    </div>
                    {form.thumbnail && (
                        <div className='mk-thumbnail-edit'>
                            <img src={form.thumbnail} alt='Bot thumbnail preview' />
                            <button type='button' className='mk-btn mk-btn--ghost mk-btn--small' onClick={() => setField('thumbnail', '')}>
                                Remove thumbnail
                            </button>
                        </div>
                    )}
                    <ChipMultiSelect label='Supported markets *' options={markets} selected={form.markets} onChange={next => setField('markets', next)} test_id='mk-publish-markets' />
                    <ChipMultiSelect label='Supported contract types *' options={contract_types} selected={form.contract_types} onChange={next => setField('contract_types', next)} test_id='mk-publish-contracts' />
                    {!editing_id && (
                        <div className='mk-form__group'>
                            <span className='mk-form__label'>Deriv XML bot file *</span>
                            <input
                                type='file'
                                accept='.xml,application/xml,text/xml'
                                onChange={event => handleXmlFile(event.target.files?.[0])}
                                data-testid='mk-publish-xml-input'
                            />
                            <span className='mk-muted'>Maximum 2 MB. The file is checked against the blocks this Bot Builder supports before it can be published.</span>
                        </div>
                    )}
                    {xml_validation && <XmlPreview validation={xml_validation} source={xml_name} />}
                    <div className='mk-form__actions'>
                        <button type='button' className='mk-btn mk-btn--ghost' onClick={resetForm}>
                            Cancel
                        </button>
                        <button
                            type='submit'
                            className='mk-btn mk-btn--primary'
                            disabled={busy === 'submit' || (!editing_id && !xml_validation?.ok)}
                            data-testid='mk-publish-submit'
                        >
                            {busy === 'submit' ? 'Saving…' : editing_id ? 'Save changes' : 'Publish bot'}
                        </button>
                    </div>
                </form>
            )}

            <div className='mk-section__head mk-manage-head'>
                <div>
                    <h2>Your published bots</h2>
                    <p>Download statistics, ratings, versions and status for every bot you published.</p>
                </div>
                {client?.loginid && <span className='mk-tag'>Creator account: {client.loginid}</span>}
            </div>

            {loading && my_bots.length === 0 && <div className='mk-loading'>Loading your bots…</div>}
            {!loading && my_bots.length === 0 && (
                <div className='mk-empty'>
                    You have not published a bot yet. Click <strong>Publish a bot</strong> to share your first strategy.
                </div>
            )}
            <div className='mk-grid'>
                {my_bots.map(bot => (
                    <div key={bot.id}>
                        <BotCard
                            bot={bot}
                            busy={busy === bot.id ? bot.id : ''}
                            showManage
                            onDetails={() => startEdit(bot)}
                            onDownload={() => downloadMine(bot)}
                            onAdd={() => startEdit(bot)}
                            onImport={() => {
                                if (run_panel?.is_running) {
                                    notify('Stop the running bot before you import another bot.', 'error');
                                    return;
                                }
                                marketplaceFetchXml(bot.id, false)
                                    .then(xml => loadXmlIntoBotBuilder({ xml, file_name: bot.file_name, display_name: bot.name }))
                                    .then(result => {
                                        if (result.ok) {
                                            notify(`Loaded "${bot.name}" in the Bot Builder. It has not started.`, 'ok');
                                            window.location.hash = '#bot_builder';
                                        } else notify(result.error, 'error');
                                    })
                                    .catch(error => notify(errorMessage(error), 'error'));
                            }}
                            onFavourite={() => undefined}
                            onCreator={() => undefined}
                            onEdit={startEdit}
                            onNewVersion={openVersion}
                            onUnpublish={() =>
                                simpleAction(`bots/${encodeURIComponent(bot.id)}/unpublish`, 'POST', undefined, 'Bot unpublished.')
                            }
                            onPublish={() =>
                                simpleAction(`bots/${encodeURIComponent(bot.id)}/publish`, 'POST', undefined, 'Bot published.')
                            }
                            onDelete={() => setDeleteId(bot.id)}
                        />
                        {delete_id === bot.id && (
                            <div className='mk-confirm'>
                                <span>Delete “{bot.name}” permanently? This removes its public page, reviews and versions.</span>
                                <button type='button' className='mk-btn mk-btn--small mk-btn--danger' onClick={() => deleteBot(bot)} disabled={busy === `delete-${bot.id}`}>
                                    {busy === `delete-${bot.id}` ? 'Deleting…' : 'Yes, delete'}
                                </button>
                                <button type='button' className='mk-btn mk-btn--small mk-btn--ghost' onClick={() => setDeleteId('')}>
                                    Keep bot
                                </button>
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
});

// ---------------------------------------------------------------------------
// My Bot Library
// ---------------------------------------------------------------------------

type TLibraryItem = MarketplaceBot & { library_id: string; folder: string; saved_at: number };
type TFolder = { id: string; name: string; created_at: number };
type TNotification = { id: string; bot_id: string; type: string; message: string; is_read: number; created_at: number };

export const LibraryPanel = observer(({ onOpenPublish }: { onOpenPublish: () => void }) => {
    const { client, dashboard, run_panel } = useStore();
    const signed_in = useSignedIn();
    const [tab, setTab] = useState<'my-bots' | 'saved' | 'favourites' | 'published' | 'updates'>('my-bots');
    const [items, setItems] = useState<TLibraryItem[]>([]);
    const [favourites, setFavourites] = useState<MarketplaceBot[]>([]);
    const [published, setPublished] = useState<MarketplaceBot[]>([]);
    const [folders, setFolders] = useState<TFolder[]>([]);
    const [notifications, setNotifications] = useState<TNotification[]>([]);
    const [active_folder, setActiveFolder] = useState('All');
    const [new_folder, setNewFolder] = useState('');
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState('');
    const [message, setMessage] = useState<TMessage>(null);

    const notify = (text: string, tone: 'ok' | 'error' | 'info' = 'ok') => {
        setMessage({ tone, text });
        if (tone === 'error') botNotification(text, undefined, { type: 'error', autoClose: 5000 });
    };

    const loadAll = useCallback(async () => {
        if (!signed_in) return;
        setLoading(true);
        try {
            const [library_response, favourites_response, published_response, folders_response, notifications_response] = await Promise.all([
                marketplaceRequest<{ items: TLibraryItem[] }>('library'),
                marketplaceRequest<{ bots: MarketplaceBot[] }>('favourites'),
                marketplaceRequest<{ bots: MarketplaceBot[] }>('my/bots'),
                marketplaceRequest<{ folders: TFolder[] }>('folders'),
                marketplaceRequest<{ notifications: TNotification[] }>('notifications'),
            ]);
            setItems(library_response.items);
            setFavourites(favourites_response.bots);
            setPublished(published_response.bots);
            setFolders(folders_response.folders);
            setNotifications(notifications_response.notifications);
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setLoading(false);
        }
    }, [signed_in]);

    useEffect(() => {
        loadAll();
    }, [loadAll]);

    const folderNames = useMemo(() => {
        const names = new Set<string>(['Saved']);
        folders.forEach(folder => names.add(folder.name));
        items.forEach(item => names.add(item.folder || 'Saved'));
        return Array.from(names).sort((a, b) => a.localeCompare(b));
    }, [folders, items]);

    const visible_items = items.filter(item => active_folder === 'All' || (item.folder || 'Saved') === active_folder);

    const createFolder = async () => {
        const name = new_folder.trim();
        if (!name) return;
        setBusy('folder');
        try {
            const response = await marketplaceRequest<{ message: string }>('folders', { method: 'POST', body: { name } });
            setNewFolder('');
            notify(response.message, 'ok');
            await loadAll();
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const deleteFolder = async (folder: TFolder) => {
        setBusy(`folder-${folder.id}`);
        try {
            const response = await marketplaceRequest<{ message: string }>(`folders/${encodeURIComponent(folder.id)}`, { method: 'DELETE' });
            if (active_folder === folder.name) setActiveFolder('All');
            notify(response.message || 'Folder deleted.', 'ok');
            await loadAll();
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const moveItem = async (item: TLibraryItem, folder: string) => {
        setBusy(item.library_id);
        try {
            await marketplaceRequest(`library/${encodeURIComponent(item.library_id)}`, { method: 'PATCH', body: { folder } });
            setItems(prev => prev.map(entry => (entry.library_id === item.library_id ? { ...entry, folder } : entry)));
            notify(`Moved "${item.name}" to ${folder}.`, 'ok');
            loadAll();
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const removeItem = async (item: TLibraryItem) => {
        setBusy(item.library_id);
        try {
            const response = await marketplaceRequest<{ message: string }>(`library/${encodeURIComponent(item.library_id)}`, { method: 'DELETE' });
            setItems(prev => prev.filter(entry => entry.library_id !== item.library_id));
            notify(response.message || 'Removed from your library.', 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const importBot = async (bot: MarketplaceBot) => {
        if (run_panel?.is_running) {
            notify('Stop the running bot before you import another bot.', 'error');
            return;
        }
        setBusy(bot.id);
        try {
            const xml = await marketplaceFetchXml(bot.id, true);
            const result = await loadXmlIntoBotBuilder({ xml, file_name: bot.file_name, display_name: bot.name });
            if (!result.ok) {
                notify(result.error, 'error');
                return;
            }
            dashboard?.setActiveTab(1);
            if (window.location.hash !== '#bot_builder') window.location.hash = '#bot_builder';
            notify(`Loaded "${bot.name}" in the Bot Builder. It has not started.`, 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const downloadBot = async (bot: MarketplaceBot) => {
        setBusy(`dl-${bot.id}`);
        try {
            const xml = await marketplaceFetchXml(bot.id, true);
            saveXmlFile(bot.file_name || `${bot.name}.xml`, xml);
            notify(`Downloaded "${bot.name}".`, 'ok');
            loadAll();
        } catch (error) {
            notify(errorMessage(error), 'error');
            setBusy('');
        }
    };

    const markAllRead = async () => {
        try {
            await marketplaceRequest('notifications/read', { method: 'POST' });
            setNotifications(prev => prev.map(item => ({ ...item, is_read: 1 })));
        } catch (error) {
            notify(errorMessage(error), 'error');
        }
    };

    const unread = notifications.filter(item => !item.is_read).length;

    if (!signed_in) {
        return (
            <div className='mk-panel' data-testid='mk-library'>
                <SignInGate text='Your library, favourites, folders, published bots and update notifications are saved to your signed-in Deriv account.' />
            </div>
        );
    }

    return (
        <div className='mk-panel' data-testid='mk-library'>
            <div className='mk-panel__head'>
                <div>
                    <h1>My Bot Library</h1>
                    <p>Saved bots, favourites, your published bots and updates. Library bots are stored on your account, not only in this browser.</p>
                </div>
                {client?.loginid && <span className='mk-tag'>Account: {client.loginid}</span>}
            </div>
            <Message message={message} onClose={() => setMessage(null)} />

            <div className='mk-detail__tabs' role='tablist' aria-label='Library sections'>
                {(
                    [
                        ['my-bots', 'My saved bots'],
                        ['saved', `Marketplace library (${items.length})`],
                        ['favourites', `Favourites (${favourites.length})`],
                        ['published', `Published (${published.length})`],
                        ['updates', `Updates (${unread})`],
                    ] as const
                ).map(([key, label]) => (
                    <button
                        key={key}
                        type='button'
                        role='tab'
                        aria-selected={tab === key}
                        className={classNames('mk-detail__tab', { 'is-active': tab === key })}
                        onClick={() => setTab(key)}
                        data-testid={`mk-library-tab-${key}`}
                    >
                        {label}
                    </button>
                ))}
            </div>

            {loading && items.length === 0 && favourites.length === 0 && tab !== 'my-bots' && <div className='mk-loading'>Loading your library…</div>}

            {tab === 'my-bots' && <PersonalBotsPanel />}

            {tab === 'saved' && (
                <>
                    <div className='mk-library-toolbar'>
                        <div className='mk-chips'>
                            <button type='button' className={classNames('mk-chip', { 'is-active': active_folder === 'All' })} onClick={() => setActiveFolder('All')}>
                                All saved ({items.length})
                            </button>
                            {folderNames.map(name => (
                                <button
                                    key={name}
                                    type='button'
                                    className={classNames('mk-chip', { 'is-active': active_folder === name })}
                                    onClick={() => setActiveFolder(name)}
                                >
                                    {name} ({items.filter(item => (item.folder || 'Saved') === name).length})
                                </button>
                            ))}
                        </div>
                        <div className='mk-inline-add'>
                            <input
                                value={new_folder}
                                onChange={event => setNewFolder(event.target.value)}
                                placeholder='New folder name'
                                maxLength={40}
                                aria-label='New folder name'
                                onKeyDown={event => {
                                    if (event.key === 'Enter') {
                                        event.preventDefault();
                                        createFolder();
                                    }
                                }}
                            />
                            <button type='button' className='mk-btn mk-btn--small mk-btn--primary' onClick={createFolder} disabled={!new_folder.trim() || busy === 'folder'}>
                                Create folder
                            </button>
                        </div>
                    </div>
                    {active_folder !== 'All' && active_folder !== 'Saved' && folders.some(folder => folder.name === active_folder) && (
                        <button
                            type='button'
                            className='mk-link mk-link--danger mk-mb'
                            onClick={() => deleteFolder(folders.find(folder => folder.name === active_folder) as TFolder)}
                            disabled={Boolean(busy)}
                        >
                            Delete folder “{active_folder}” (bots move to Saved)
                        </button>
                    )}
                    {visible_items.length === 0 ? (
                        <div className='mk-empty'>
                            {items.length === 0
                                ? 'No saved bots yet. Open the Bot Marketplace and choose “Add to Library” on a bot.'
                                : 'No bots in this folder yet. Move a saved bot here with the folder menu on its card.'}
                        </div>
                    ) : (
                        <div className='mk-library-list'>
                            {visible_items.map(item => (
                                <article key={item.library_id} className='mk-library-card' data-testid={`mk-library-item-${item.id}`}>
                                    <div className='mk-library-card__main'>
                                        <div>
                                            <h3>{item.name}</h3>
                                            <p className='mk-muted'>
                                                by {item.creator.username} · v{item.version} · {item.category} · saved {formatMarketplaceDate(item.saved_at)}
                                            </p>
                                        </div>
                                        <div className='mk-card__badges'>
                                            <span className={classNames('mk-badge', `mk-badge--risk-${item.risk.toLowerCase()}`)}>{item.risk} risk</span>
                                            {item.status !== 'published' && <span className='mk-badge mk-badge--warn'>{item.status}</span>}
                                        </div>
                                    </div>
                                    <div className='mk-library-card__actions'>
                                        <button type='button' className='mk-btn mk-btn--primary mk-btn--small' onClick={() => importBot(item)} disabled={item.status !== 'published' || item.price_type === 'paid' || busy === item.id}>
                                            {busy === item.id ? 'Loading…' : 'Open in Bot Builder'}
                                        </button>
                                        <button type='button' className='mk-btn mk-btn--small' onClick={() => downloadBot(item)} disabled={item.status !== 'published' || item.price_type === 'paid' || busy === `dl-${item.id}`}>
                                            Download XML
                                        </button>
                                        <label className='mk-move'>
                                            <span>Folder</span>
                                            <select
                                                value={item.folder || 'Saved'}
                                                onChange={event => moveItem(item, event.target.value)}
                                                aria-label={`Move ${item.name} to folder`}
                                                disabled={busy === item.library_id}
                                            >
                                                {folderNames.map(name => (
                                                    <option key={name} value={name}>
                                                        {name}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                        <button type='button' className='mk-link mk-link--danger' onClick={() => removeItem(item)} disabled={busy === item.library_id}>
                                            Remove
                                        </button>
                                    </div>
                                </article>
                            ))}
                        </div>
                    )}
                </>
            )}

            {tab === 'favourites' && (
                <>
                    {favourites.length === 0 ? (
                        <div className='mk-empty'>No favourite bots yet. Tap the star on any marketplace card to save it here.</div>
                    ) : (
                        <div className='mk-grid'>
                            {favourites.map(bot => (
                                <BotCard
                                    key={bot.id}
                                    bot={bot}
                                    busy={busy === bot.id || busy === `dl-${bot.id}` ? bot.id : ''}
                                    {...{
                                        onDetails: () => window.location.assign('#free_bots'),
                                        onDownload: downloadBot,
                                        onAdd: () => undefined,
                                        onImport: importBot,
                                        onFavourite: async () => {
                                            setBusy(`fav-${bot.id}`);
                                            try {
                                                await marketplaceRequest(`bots/${encodeURIComponent(bot.id)}/favourite`, { method: 'POST', body: { favourite: false } });
                                                setFavourites(prev => prev.filter(item => item.id !== bot.id));
                                                notify(`Removed "${bot.name}" from favourites.`, 'ok');
                                            } catch (error) {
                                                notify(errorMessage(error), 'error');
                                            } finally {
                                                setBusy('');
                                            }
                                        },
                                    }}
                                />
                            ))}
                        </div>
                    )}
                </>
            )}

            {tab === 'published' && (
                <>
                    {published.length === 0 ? (
                        <div className='mk-empty'>
                            You have not published any bots yet.{' '}
                            <button type='button' className='mk-link' onClick={onOpenPublish}>
                                Go to Publish Bot
                            </button>
                        </div>
                    ) : (
                        <div className='mk-library-list'>
                            {published.map(bot => (
                                <article key={bot.id} className='mk-library-card'>
                                    <div className='mk-library-card__main'>
                                        <div>
                                            <h3>{bot.name}</h3>
                                            <p className='mk-muted'>
                                                v{bot.version} · {bot.status} · {formatCount(bot.downloads)} downloads · {bot.rating_count ? `${bot.rating.toFixed(1)}★ (${bot.rating_count})` : 'No ratings'} · {bot.review_count} reviews
                                            </p>
                                        </div>
                                        <div className='mk-card__badges'>
                                            <span className={classNames('mk-badge', `mk-badge--${bot.status === 'published' ? 'ok' : 'warn'}`)}>{bot.status}</span>
                                            <span className='mk-badge'>{bot.price_type === 'paid' ? `Paid $${Number(bot.price).toFixed(2)}` : 'Free'}</span>
                                        </div>
                                    </div>
                                    <div className='mk-library-card__actions'>
                                        <button type='button' className='mk-btn mk-btn--small mk-btn--primary' onClick={onOpenPublish}>
                                            Manage in Publish Bot
                                        </button>
                                    </div>
                                </article>
                            ))}
                        </div>
                    )}
                </>
            )}

            {tab === 'updates' && (
                <>
                    <div className='mk-library-toolbar'>
                        <p className='mk-muted'>You get a notification here when a bot you saved or favourited gets a new version.</p>
                        {unread > 0 && (
                            <button type='button' className='mk-btn mk-btn--small' onClick={markAllRead}>
                                Mark all as read
                            </button>
                        )}
                    </div>
                    {notifications.length === 0 ? (
                        <div className='mk-empty'>No update notifications yet. Save or favourite a bot to hear about its new versions.</div>
                    ) : (
                        <ul className='mk-notifications'>
                            {notifications.map(item => (
                                <li key={item.id} className={classNames('mk-notification', { 'is-unread': !item.is_read })}>
                                    <span className='mk-notification__dot' aria-hidden='true' />
                                    <div>
                                        <strong>{item.message}</strong>
                                        <span className='mk-muted'>{formatMarketplaceDate(item.created_at)}</span>
                                    </div>
                                    {!item.is_read && <span className='mk-badge mk-badge--warn'>New</span>}
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}
        </div>
    );
});

// ---------------------------------------------------------------------------
// External Bot Import
// ---------------------------------------------------------------------------

const EXTERNAL_SOURCES = [
    { name: 'Deriv', title: 'Official Deriv website', description: 'Account, platform and product information from Deriv.', url: 'https://deriv.com' },
    { name: 'Deriv API', title: 'Deriv API documentation', description: 'Official API reference for ticks, contracts and account calls.', url: 'https://api.deriv.com' },
    { name: 'Deriv on GitHub', title: 'Deriv open-source projects', description: 'Official Deriv repositories, including bot and API tools.', url: 'https://github.com/deriv-com' },
];

export const ExternalImportPanel = observer(() => {
    const { client, dashboard, run_panel } = useStore();
    const meta = useMeta();
    const file_ref = useRef<HTMLInputElement>(null);
    const [mode, setMode] = useState<'upload' | 'url'>('upload');
    const [xml, setXml] = useState('');
    const [file_name, setFileName] = useState('');
    const [source_url, setSourceUrl] = useState('');
    const [validation, setValidation] = useState<TXmlPreviewValidation | null>(null);
    const [url, setUrl] = useState('');
    const [busy, setBusy] = useState('');
    const [message, setMessage] = useState<TMessage>(null);
    const [saved_bot_id, setSavedBotId] = useState('');
    const [edit_name, setEditName] = useState('');
    const [edit_description, setEditDescription] = useState('');
    const [edit_category, setEditCategory] = useState('Imported');
    const [edit_folder, setEditFolder] = useState('Imported');
    const signed_in = Boolean(client?.is_logged_in && client?.loginid && isPersonalLibrarySignedIn());

    const notify = (text: string, tone: 'ok' | 'error' | 'info' = 'ok') => {
        setMessage({ tone, text });
        if (tone === 'error') botNotification(text, undefined, { type: 'error', autoClose: 5000 });
    };

    const clear = () => {
        setXml('');
        setFileName('');
        setSourceUrl('');
        setValidation(null);
        setMessage(null);
        setSavedBotId('');
        setEditName('');
        setEditDescription('');
        setEditCategory('Imported');
        setEditFolder('Imported');
        if (file_ref.current) file_ref.current.value = '';
    };

    const prepareDetails = (bot_name: string, file: string, source: string) => {
        setSavedBotId('');
        setEditName((bot_name || file.replace(/\.[^/.]+$/, '') || 'Imported bot').slice(0, 80));
        setEditDescription(`Imported from ${source || file}`.slice(0, 200));
        setEditCategory('Imported');
        setEditFolder('Imported');
    };

    const handleFile = async (file?: File | null) => {
        if (!file) return;
        setMessage(null);
        if (file.size > MAX_XML_FILE_SIZE) {
            notify(`The file is too large. The maximum size is ${formatFileSize(MAX_XML_FILE_SIZE)}.`, 'error');
            return;
        }
        try {
            const text = await readFileAsText(file);
            if (!text.trim()) {
                notify('The file is empty.', 'error');
                return;
            }
            const checked = validateFileText(text, file.name, meta);
            setXml(text);
            setFileName(file.name);
            setSourceUrl('');
            setValidation(checked as TXmlPreviewValidation);
            prepareDetails(checked.bot_name, file.name, '');
        } catch {
            notify('The file could not be read. Try another file.', 'error');
        }
    };

    const fetchFromUrl = async () => {
        const trimmed = url.trim();
        if (!trimmed) {
            notify('Enter a complete https:// link to an XML file.', 'error');
            return;
        }
        setBusy('fetch');
        setMessage(null);
        try {
            const response = await marketplaceRequest<{
                xml: string;
                file_name: string;
                source_url: string;
                validation: {
                    ok: boolean;
                    errors: string[];
                    warnings: string[];
                    file_size: number;
                    bot_name: string;
                    block_count: number;
                    blocks: string[];
                    unsupported_blocks: string[];
                    contract_types: string[];
                    compatibility: string;
                };
            }>('fetch-xml', { method: 'POST', body: { url: trimmed } });
            const supported = (response.validation.blocks || []).filter(block => !(response.validation.unsupported_blocks || []).includes(block));
            const next: TXmlPreviewValidation = {
                ok: response.validation.ok,
                errors: response.validation.errors || [],
                warnings: response.validation.warnings || [],
                file_name: response.file_name,
                file_size: response.validation.file_size,
                bot_name: response.validation.bot_name,
                block_count: response.validation.block_count,
                contract_types: response.validation.contract_types || [],
                supported_blocks: supported,
                unsupported_blocks: response.validation.unsupported_blocks || [],
                compatibility: response.validation.compatibility,
            };
            setXml(response.xml);
            setFileName(response.file_name);
            setSourceUrl(response.source_url);
            setValidation(next);
            prepareDetails(next.bot_name, response.file_name, response.source_url);
            notify('The XML file was fetched and checked. Review it before you load it.', 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const loadIntoBuilder = async () => {
        if (!validation?.ok) return;
        const prepared = normaliseLegacyBotXml(xml);
        if (run_panel?.is_running) {
            notify('Stop the running bot before you import another bot.', 'error');
            return;
        }
        setBusy('load');
        try {
            const result = await loadXmlIntoBotBuilder({ xml: prepared, file_name, display_name: validation.bot_name });
            if (!result.ok) {
                notify(result.error, 'error');
                return;
            }
            dashboard?.setActiveTab(1);
            if (window.location.hash !== '#bot_builder') window.location.hash = '#bot_builder';
            const text = `Loaded "${validation.bot_name}" in the Bot Builder. It has not started.`;
            notify(text, 'ok');
            botNotification(text, undefined, { type: 'success', autoClose: 4000 });
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const saveToLibrary = async () => {
        if (!validation?.ok) return;
        const name = edit_name.trim() || validation.bot_name || 'Imported bot';
        if (name.length < 1) {
            notify('Enter a bot name before you save.', 'error');
            return;
        }
        setBusy('save');
        try {
            const prepared = normaliseLegacyBotXml(xml);
            if (signed_in && client?.loginid) {
                const bot = await createPersonalBot({
                    name: name.slice(0, 80),
                    xml: prepared,
                    description: edit_description.trim().slice(0, 500),
                    category: edit_category || 'Imported',
                    folder: edit_folder.trim() || 'Imported',
                    file_name,
                    source: 'external-import',
                });
                setSavedBotId(bot.id);
                notify(`Saved "${name}" privately to My Bot Library. It is NOT published to the marketplace.`, 'ok');
                botNotification(`Saved "${name}" to My Bot Library. It is private.`, undefined, { type: 'success', autoClose: 4000 });
            } else {
                const scope = getLibraryScope(client?.loginid || useStoreClientLoginId());
                const saved = addBot(scope, {
                    name: name.slice(0, 80),
                    xml: prepared,
                    description: edit_description.trim() || `Imported from ${source_url || file_name}`,
                    category: edit_category || 'Imported',
                });
                if (!saved) throw new Error('The bot could not be saved. Device storage may be full.');
                setSavedBotId(saved.id);
                notify(`Saved "${saved.name}" on this device only. Sign in with Deriv to save it to your account and use it on other devices.`, 'ok');
            }
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const useStoreClientLoginId = (): string => {
        try {
            return window.localStorage.getItem('active_loginid') || '';
        } catch {
            return '';
        }
    };

    return (
        <div className='mk-panel' data-testid='mk-external-import'>
            <div className='mk-panel__head'>
                <div>
                    <h1>External Bot Import</h1>
                    <p>Inspect a Deriv XML bot from your computer, phone or a public https:// download link before it goes anywhere near your Bot Builder.</p>
                </div>
            </div>
            <Message message={message} onClose={() => setMessage(null)} />

            <div className='mk-import-grid'>
                <div className='mk-form-card'>
                    <div className='mk-detail__tabs' role='tablist' aria-label='Import source'>
                        <button type='button' role='tab' aria-selected={mode === 'upload'} className={classNames('mk-detail__tab', { 'is-active': mode === 'upload' })} onClick={() => setMode('upload')}>
                            Upload XML file
                        </button>
                        <button type='button' role='tab' aria-selected={mode === 'url'} className={classNames('mk-detail__tab', { 'is-active': mode === 'url' })} onClick={() => setMode('url')}>
                            Import from URL
                        </button>
                    </div>

                    {mode === 'upload' ? (
                        <>
                            <p className='mk-muted'>
                                Works on Windows, Mac, Android, iPhone and iPad. Download the XML from the third-party website in your browser, then select it here. The file is checked on this device first.
                            </p>
                            <label className='mk-dropzone' htmlFor='mk-external-file'>
                                <span className='mk-dropzone__icon' aria-hidden='true'>
                                    XML
                                </span>
                                <strong>{file_name ? file_name : 'Choose a Deriv XML bot file'}</strong>
                                <span>Tap here to browse your device</span>
                            </label>
                            <input
                                ref={file_ref}
                                id='mk-external-file'
                                type='file'
                                accept='.xml,application/xml,text/xml,*/*'
                                className='mk-visually-hidden'
                                onChange={event => handleFile(event.target.files?.[0])}
                                data-testid='mk-external-file-input'
                            />
                        </>
                    ) : (
                        <>
                            <p className='mk-muted'>
                                Paste a direct link to an XML file. Only public https:// links are fetched. The service never signs in for you and does not bypass paywalls, logins or download protections. If a site blocks automated downloads, download the file in your browser and use Upload XML file.
                            </p>
                            <div className='mk-url-row'>
                                <input
                                    type='url'
                                    value={url}
                                    onChange={event => setUrl(event.target.value)}
                                    placeholder='https://example.com/path/to/bot.xml'
                                    aria-label='Direct XML file URL'
                                    data-testid='mk-external-url'
                                />
                                <button type='button' className='mk-btn mk-btn--primary' onClick={fetchFromUrl} disabled={busy === 'fetch' || !url.trim()}>
                                    {busy === 'fetch' ? 'Fetching…' : 'Fetch and inspect'}
                                </button>
                            </div>
                            <p className='mk-muted mk-mt'>
                                Third-party sites such as DollarPrinter may not allow automatic downloads. Use their official download button in your browser, then upload the XML file here.
                            </p>
                        </>
                    )}
                </div>

                <div className='mk-form-card mk-import-guide'>
                    <h3>How compatibility is checked</h3>
                    <ul>
                        <li>File size must be 2 MB or less.</li>
                        <li>Scripts, external entities and malformed XML are rejected.</li>
                        <li>Every block type is compared with the blocks this Bot Builder supports.</li>
                        <li>Unsupported blocks block the import. Supported variables and trade parameters stay in the XML.</li>
                        <li>Legacy block names that have safe equivalents are mapped.</li>
                        <li>A loader block that downloads external blocks at run time is shown as a warning.</li>
                    </ul>
                    <p className='mk-muted'>
                        Nothing runs automatically. The original file stays in this preview so you can download it again.
                    </p>
                </div>
            </div>

            {validation && (
                <div className='mk-import-result' data-testid='mk-import-result'>
                    <XmlPreview validation={validation} source={source_url || file_name} />
                    {validation.ok && (
                        <div className='mk-form-card'>
                            <h3>Edit bot details before saving</h3>
                            <p className='mk-muted'>
                                Saving is private. Importing never publishes a bot. Publishing is a separate action on the Publish Bot tab.
                                {!signed_in && ' You are not signed in, so the bot will be saved on this device only.'}
                            </p>
                            <div className='mk-form__grid'>
                                <label>
                                    Bot name
                                    <input value={edit_name} onChange={event => setEditName(event.target.value)} maxLength={80} placeholder='Bot name' data-testid='mk-import-name' />
                                </label>
                                <label>
                                    Category
                                    <select value={edit_category} onChange={event => setEditCategory(event.target.value)}>
                                        {['Imported', 'Scalping', 'Martingale', 'Trend', 'Grid', 'Experimental', 'Uncategorised'].map(item => (
                                            <option key={item} value={item}>
                                                {item}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label>
                                    Folder
                                    <input value={edit_folder} onChange={event => setEditFolder(event.target.value)} maxLength={40} placeholder='Imported' />
                                </label>
                                <label className='mk-form__full'>
                                    Description (optional)
                                    <input value={edit_description} onChange={event => setEditDescription(event.target.value)} maxLength={200} placeholder='What this bot does' />
                                </label>
                            </div>
                        </div>
                    )}
                    <div className='mk-detail__actions'>
                        <button type='button' className='mk-btn mk-btn--primary' onClick={loadIntoBuilder} disabled={!validation.ok || busy === 'load'} data-testid='mk-external-load'>
                            {busy === 'load' ? 'Loading…' : 'Open in Bot Builder'}
                        </button>
                        <button type='button' className='mk-btn mk-btn--primary' onClick={saveToLibrary} disabled={!validation.ok || busy === 'save'} data-testid='mk-external-save'>
                            {busy === 'save' ? 'Saving…' : saved_bot_id ? 'Save again to My Bot Library' : 'Save to My Bot Library'}
                        </button>
                        <button type='button' className='mk-btn' onClick={() => saveXmlFile(file_name || 'external-bot.xml', normaliseLegacyBotXml(xml))} data-testid='mk-external-export'>
                            Export XML
                        </button>
                        <button type='button' className='mk-btn mk-btn--ghost' onClick={clear}>
                            Clear preview
                        </button>
                    </div>
                    {saved_bot_id && (
                        <p className='mk-alert mk-alert--ok'>
                            Saved privately as “{edit_name}”. Open the <strong>My Bot Library</strong> tab to see it, edit it, export it or open it later.
                        </p>
                    )}
                </div>
            )}

            <h2 className='mk-section-title'>Official external resources</h2>
            <div className='mk-sources'>
                {EXTERNAL_SOURCES.map(source => (
                    <a key={source.url} className='mk-source' href={source.url} target='_blank' rel='noopener noreferrer'>
                        <span className='mk-source__name'>{source.name}</span>
                        <strong>{source.title}</strong>
                        <p>{source.description}</p>
                        <span className='mk-source__link'>Open external site ↗</span>
                    </a>
                ))}
            </div>
        </div>
    );
});

export const _unused = [useMemo, formatFileSize];
