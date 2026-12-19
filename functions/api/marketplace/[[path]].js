import { KNOWN_BLOCKS } from './known-blocks.js';

/**
 * DAVIES TRADING HUB community marketplace API.
 * Cloudflare Pages Function backed by D1 (binding MARKETPLACE_DB).
 * All identity checks use the Deriv OAuth access token sent in the
 * Authorization header. Tokens are never stored or logged by this API.
 */

const MAX_XML_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = 3 * 1024 * 1024;
const MAX_THUMBNAIL_CHARS = 350000;

const CATEGORIES = [
    'Digit Over/Under Bots',
    'Even/Odd Bots',
    'Rise/Fall Bots',
    'Higher/Lower Bots',
    'Matches/Differs Bots',
    'Only Ups/Only Downs',
    'Martingale Bots',
    'Scalping Bots',
    'Volatility Index Bots',
    'Crash/Boom Bots',
    'Range Breakout Bots',
    'AI Trading Strategies',
    'Beginner Bots',
    'Advanced Bots',
    'Custom Strategies',
];
const RISK_LEVELS = ['Low', 'Medium', 'High'];
const LICENSE_OPTIONS = ['MIT', 'Apache-2.0', 'GPL-3.0', 'CC-BY-4.0', 'All rights reserved', 'Custom'];
const REDISTRIBUTION_OPTIONS = ['allowed', 'allowed_with_attribution', 'not_allowed'];
const REPORT_REASONS = ['Unsafe or malicious', 'Broken or incompatible', 'Misleading performance claims', 'Spam or duplicate', 'Copyright or ownership', 'Other'];
const LEGACY_BLOCKS = { apollo_purchase: 'purchase', btnotify: 'notify', set_tp: 'useless_block', set_sl: 'useless_block' };

const json = (data, status = 200, extra = {}) =>
    new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...extra,
        },
    });

const fail = (message, status = 400) => json({ error: message }, status);
const now = () => Date.now();
const id = prefix => `${prefix}_${crypto.randomUUID()}`;
const asInt = (value, fallback = 0) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.trunc(number) : fallback;
};
const cleanText = (value, max = 500) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const parseList = value => {
    if (Array.isArray(value)) return value.map(item => cleanText(String(item), 80)).filter(Boolean);
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed)) return parsed.map(item => cleanText(String(item), 80)).filter(Boolean);
        } catch {
            // not JSON
        }
        return value.split(',').map(item => cleanText(item, 80)).filter(Boolean);
    }
    return [];
};
const safeJson = value => {
    try {
        return JSON.parse(value);
    } catch {
        return [];
    }
};

const xmlEscape = value =>
    String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

async function readJson(request) {
    const text = await request.text();
    if (text.length > MAX_JSON_BYTES) return { error: 'The request is too large.' };
    try {
        const body = JSON.parse(text || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'The request body is not valid.' };
        return { body };
    } catch {
        return { error: 'The request body is not valid JSON.' };
    }
}

/** Verify the Deriv OAuth token with Deriv and return the account that owns it. */
async function authenticate(context, required = true) {
    const header = context.request.headers.get('Authorization') || '';
    const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    if (!token) {
        return required ? { error: fail('Sign in with Deriv to use this feature.', 401) } : { user: null };
    }
    let response;
    try {
        response = await fetch('https://api.derivws.com/trading/v1/options/accounts', {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(10000),
        });
    } catch {
        return { error: fail('Deriv could not be reached to verify the session.', 503) };
    }
    if (response.status === 401 || response.status === 403) {
        return { error: fail('The Deriv session is not valid. Sign in again.', 401) };
    }
    if (!response.ok) return { error: fail('Deriv could not verify the session.', 502) };
    let accounts = [];
    try {
        const body = await response.json();
        accounts = Array.isArray(body?.data) ? body.data : [];
    } catch {
        return { error: fail('Deriv returned an unexpected response.', 502) };
    }
    if (!accounts.length) return { error: fail('No Deriv account is linked to this session.', 401) };
    const wanted = context.request.headers.get('X-Davies-Account') || '';
    const account =
        accounts.find(item => item.account_id === wanted) ||
        accounts.find(item => !/^VR/i.test(item.account_id) && item.account_type !== 'demo' && item.account_type !== 'virtual') ||
        accounts[0];
    const loginid = String(account.account_id);
    const admins = String(context.env.MARKETPLACE_ADMINS || '')
        .split(',')
        .map(item => item.trim())
        .filter(Boolean);
    return { user: { loginid, is_admin: admins.includes(loginid) } };
}

async function profileFor(env, loginid) {
    const db = env.MARKETPLACE_DB;
    let row = await db.prepare('SELECT * FROM profiles WHERE loginid = ?').bind(loginid).first();
    if (!row) {
        const username = `trader_${loginid.slice(-4).toLowerCase()}${Math.floor(Math.random() * 90 + 10)}`;
        const timestamp = now();
        await db
            .prepare('INSERT OR IGNORE INTO profiles (loginid, username, bio, verified, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)')
            .bind(loginid, username, '', timestamp, timestamp)
            .run();
        row = await db.prepare('SELECT * FROM profiles WHERE loginid = ?').bind(loginid).first();
    }
    return row;
}

function viewerFrom(user, env) {
    if (!user) return null;
    const admins = String(env.MARKETPLACE_ADMINS || '')
        .split(',')
        .map(item => item.trim())
        .filter(Boolean);
    return { loginid: user.loginid, is_admin: Boolean(user.is_admin || admins.includes(user.loginid)) };
}

/** Validate and normalise a Deriv Blockly XML bot on the server. */
export function validateXmlServer(rawXml, fileName) {
    const errors = [];
    const warnings = [];
    const result = {
        ok: false,
        errors,
        warnings,
        compatibility: 'unsupported',
        block_count: 0,
        blocks: [],
        unsupported_blocks: [],
        contract_types: [],
        file_size: 0,
        bot_name: String(fileName || 'bot').replace(/\.[^/.]+$/, ''),
    };
    if (typeof rawXml !== 'string' || !rawXml.trim()) {
        errors.push('The XML file is empty.');
        return result;
    }
    if (rawXml.length > MAX_XML_BYTES) {
        errors.push('The XML file is too large. The maximum size is 2 MB.');
        return result;
    }
    result.file_size = rawXml.length;
    if (/<!\s*(DOCTYPE|ENTITY)/i.test(rawXml)) {
        errors.push('External entities are not allowed in bot files.');
        return result;
    }
    if (/<script[\s>]/i.test(rawXml)) {
        errors.push('The file contains a script. Scripts are not allowed in bot files.');
        return result;
    }
    const nameMatch = rawXml.match(/<xml\b[^>]*\bname=["']([^"']+)["']/i);
    if (nameMatch && nameMatch[1].trim()) result.bot_name = cleanText(nameMatch[1], 80);
    if (!/<xml\b/i.test(rawXml)) {
        errors.push('This is not a Deriv bot file. The root element must be <xml>.');
        return result;
    }
    if (!/<\/xml>\s*$/i.test(rawXml.trim())) {
        errors.push('The XML file is not complete or is malformed.');
        return result;
    }
    // Basic tag balance check (opening and closing tags) to reject broken XML.
    const stripped = rawXml.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
    const open = (stripped.match(/<[A-Za-z_][^>]*>/g) || []).filter(tag => !tag.endsWith('/>')).length;
    const close = (stripped.match(/<\/[A-Za-z_][^>]*>/g) || []).length;
    if (open !== close) {
        errors.push('The XML file is malformed: opening and closing tags do not match.');
        return result;
    }

    const normalised = rawXml.replace(
        /(<block\b[^>]*\btype=)(["'])(apollo_purchase|btnotify|set_tp|set_sl)\2/g,
        (_m, prefix, quote, type) => `${prefix}${quote}${LEGACY_BLOCKS[type]}${quote}`
    );
    result.normalised_xml = normalised;
    const blockTypes = [...normalised.matchAll(/<block\b[^>]*\btype=["']([^"']+)["']/g)].map(match => match[1]);
    result.block_count = blockTypes.length;
    if (!blockTypes.length) {
        errors.push('The file does not contain any blocks.');
        return result;
    }
    result.blocks = [...new Set(blockTypes)].sort();
    result.unsupported_blocks = result.blocks.filter(type => !KNOWN_BLOCKS.has(type));
    if (result.unsupported_blocks.length) {
        errors.push(
            `This app does not support ${result.unsupported_blocks.length} block type${
                result.unsupported_blocks.length === 1 ? '' : 's'
            } used by this file: ${result.unsupported_blocks.slice(0, 8).join(', ')}.`
        );
    }
    if (result.blocks.includes('loader')) {
        warnings.push('This file uses a loader block that downloads blocks from an external address when it runs.');
    }
    const contractTypes = new Set();
    for (const match of normalised.matchAll(/<field\b[^>]*\bname=["'](?:TRADETYPE_LIST|TRADETYPE|CONTRACT_TYPE)["'][^>]*>([^<]+)<\/field>/g)) {
        const value = match[1].trim();
        if (value) contractTypes.add(value.replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()));
    }
    if (normalised.includes('trade_definition_multiplier')) contractTypes.add('Multiplier');
    if (normalised.includes('trade_definition_accumulator')) contractTypes.add('Accumulator');
    result.contract_types = [...contractTypes].sort();
    if (!/is_dbot=["']true["']/i.test(normalised)) warnings.push('This file is not marked as a Deriv DBot file.');
    if (!result.blocks.some(type => type.startsWith('trade_definition'))) {
        warnings.push('No trade definition block was found. This bot may not run.');
    }
    if (result.blocks.length < 4) warnings.push('This bot has very few blocks. Check that it is complete before you run it.');
    result.ok = errors.length === 0;
    result.compatibility = !result.ok ? 'unsupported' : warnings.length ? 'partially_compatible' : 'fully_compatible';
    return result;
}

function botSummary(row, viewer = null) {
    return {
        id: row.id,
        name: row.name,
        description: row.description,
        category: row.category,
        markets: parseList(row.markets),
        contract_types: parseList(row.contract_types),
        recommended_stake: row.recommended_stake || '',
        recommended_duration: row.recommended_duration || '',
        risk: row.risk,
        thumbnail: row.thumbnail || '',
        version: row.version,
        changelog: row.changelog || '',
        license: row.license,
        redistribution: row.redistribution,
        price_type: row.price_type,
        price: Number(row.price) || 0,
        status: row.status,
        compatibility: row.compatibility,
        block_count: row.block_count,
        file_name: row.file_name,
        file_size: row.file_size,
        source_url: row.source_url || '',
        downloads: Number(row.downloads) || 0,
        rating: Number(row.rating) || 0,
        rating_count: Number(row.rating_count) || 0,
        review_count: Number(row.review_count) || 0,
        trending_score: Number(row.trending_score) || 0,
        creator: {
            loginid: row.owner_loginid,
            username: row.creator_username || `trader_${String(row.owner_loginid).slice(-4).toLowerCase()}`,
            verified: Boolean(row.creator_verified),
        },
        created_at: Number(row.created_at),
        updated_at: Number(row.updated_at),
        published_at: Number(row.published_at),
        is_owner: Boolean(viewer && viewer.loginid === row.owner_loginid),
        is_favourite: Boolean(row.is_favourite),
        is_following_creator: Boolean(row.is_following_creator),
        in_library: Boolean(row.in_library),
    };
}

const BOT_SELECT = `
    SELECT b.id, b.owner_loginid, b.name, b.description, b.category, b.markets, b.contract_types,
           b.recommended_stake, b.recommended_duration, b.risk, b.thumbnail, b.version, b.changelog,
           b.license, b.redistribution, b.price_type, b.price, b.status, b.compatibility, b.block_count,
           b.file_name, b.file_size, b.source_url, b.downloads, b.created_at, b.updated_at, b.published_at,
           p.username AS creator_username, p.verified AS creator_verified,
           (SELECT COALESCE(AVG(r.rating), 0) FROM ratings r WHERE r.bot_id = b.id) AS rating,
           (SELECT COUNT(*) FROM ratings r WHERE r.bot_id = b.id) AS rating_count,
           (SELECT COUNT(*) FROM reviews rv WHERE rv.bot_id = b.id AND rv.hidden = 0) AS review_count,
           (SELECT COUNT(*) FROM downloads d WHERE d.bot_id = b.id AND d.created_at > ?) AS recent_downloads,
           EXISTS(SELECT 1 FROM favourites f WHERE f.bot_id = b.id AND f.user_loginid = ?) AS is_favourite,
           EXISTS(SELECT 1 FROM follows fo WHERE fo.following_loginid = b.owner_loginid AND fo.follower_loginid = ?) AS is_following_creator,
           EXISTS(SELECT 1 FROM library l WHERE l.bot_id = b.id AND l.user_loginid = ?) AS in_library
    FROM bots b
    LEFT JOIN profiles p ON p.loginid = b.owner_loginid
`;

function shapeBotRow(row, viewer) {
    const recent = Number(row.recent_downloads) || 0;
    return botSummary({ ...row, trending_score: recent * 4 + Number(row.downloads || 0) }, viewer);
}

async function listBots(env, viewer, filters) {
    const weekAgo = now() - 7 * 24 * 60 * 60 * 1000;
    const loginid = viewer?.loginid || '';
    const { results = [] } = await env.MARKETPLACE_DB.prepare(`${BOT_SELECT} WHERE b.status = 'published' ORDER BY b.updated_at DESC LIMIT 300`)
        .bind(weekAgo, loginid, loginid, loginid)
        .all();
    let bots = results.map(row => shapeBotRow(row, viewer));
    const q = (filters.q || '').trim().toLowerCase();
    if (q) {
        bots = bots.filter(bot =>
            [bot.name, bot.description, bot.category, bot.creator.username, ...bot.markets, ...bot.contract_types]
                .join(' ')
                .toLowerCase()
                .includes(q)
        );
    }
    if (filters.category) bots = bots.filter(bot => bot.category === filters.category);
    if (filters.market) bots = bots.filter(bot => bot.markets.some(market => market.toLowerCase() === filters.market.toLowerCase()));
    if (filters.contract_type) {
        bots = bots.filter(bot => bot.contract_types.some(type => type.toLowerCase().includes(filters.contract_type.toLowerCase())));
    }
    if (filters.risk) bots = bots.filter(bot => bot.risk === filters.risk);
    if (filters.price) bots = bots.filter(bot => bot.price_type === filters.price);
    if (filters.min_rating) {
        const min = Number(filters.min_rating);
        if (Number.isFinite(min) && min > 0) bots = bots.filter(bot => bot.rating >= min);
    }
    const sort = filters.sort || 'newest';
    if (sort === 'downloads') bots.sort((a, b) => b.downloads - a.downloads || b.updated_at - a.updated_at);
    else if (sort === 'rating') bots.sort((a, b) => b.rating - a.rating || b.rating_count - a.rating_count || b.downloads - a.downloads);
    else if (sort === 'trending') bots.sort((a, b) => b.trending_score - a.trending_score || b.updated_at - a.updated_at);
    else if (sort === 'oldest') bots.sort((a, b) => a.published_at - b.published_at);
    else bots.sort((a, b) => b.updated_at - a.updated_at);
    return bots;
}

async function botDetail(env, viewer, botId) {
    const weekAgo = now() - 7 * 24 * 60 * 60 * 1000;
    const loginid = viewer?.loginid || '';
    const row = await env.MARKETPLACE_DB.prepare(`${BOT_SELECT} WHERE b.id = ? AND (b.status = 'published' OR b.owner_loginid = ? OR ? = 1) LIMIT 1`)
        .bind(weekAgo, loginid, loginid, loginid, botId, loginid, viewer?.is_admin ? 1 : 0)
        .first();
    if (!row) return null;
    const bot = shapeBotRow(row, viewer);
    const versions = await env.MARKETPLACE_DB.prepare(
        'SELECT id, version, changelog, file_name, file_size, created_by, created_at FROM bot_versions WHERE bot_id = ? ORDER BY created_at DESC LIMIT 50'
    )
        .bind(botId)
        .all();
    const reviews = await env.MARKETPLACE_DB.prepare(
        `SELECT rv.id, rv.rating, rv.body, rv.created_at, rv.updated_at, rv.user_loginid, p.username AS author_username, p.verified AS author_verified
         FROM reviews rv LEFT JOIN profiles p ON p.loginid = rv.user_loginid
         WHERE rv.bot_id = ? AND rv.hidden = 0 ORDER BY rv.updated_at DESC LIMIT 100`
    )
        .bind(botId)
        .all();
    const comments = await env.MARKETPLACE_DB.prepare(
        `SELECT c.id, c.body, c.created_at, c.user_loginid, p.username AS author_username, p.verified AS author_verified
         FROM comments c LEFT JOIN profiles p ON p.loginid = c.user_loginid
         WHERE c.bot_id = ? AND c.hidden = 0 ORDER BY c.created_at ASC LIMIT 200`
    )
        .bind(botId)
        .all();
    const profile = await env.MARKETPLACE_DB.prepare('SELECT username, verified FROM profiles WHERE loginid = ?')
        .bind(row.owner_loginid)
        .first();
    return {
        ...bot,
        creator: {
            loginid: row.owner_loginid,
            username: profile?.username || bot.creator.username,
            verified: Boolean(profile?.verified),
        },
        versions: versions.results || [],
        reviews: (reviews.results || []).map(review => ({ ...review, is_owner: viewer?.loginid === review.user_loginid })),
        comments: (comments.results || []).map(comment => ({ ...comment, is_owner: viewer?.loginid === comment.user_loginid })),
        my_rating: viewer
            ? (await env.MARKETPLACE_DB.prepare('SELECT rating FROM ratings WHERE bot_id = ? AND user_loginid = ?').bind(botId, viewer.loginid).first())?.rating || 0
            : 0,
        my_review: viewer
            ? (await env.MARKETPLACE_DB.prepare('SELECT id, rating, body, updated_at FROM reviews WHERE bot_id = ? AND user_loginid = ?').bind(botId, viewer.loginid).first()) || null
            : null,
    };
}

function validateBotPayload(body, { requireXml = true } = {}) {
    const errors = [];
    const name = cleanText(body.name, 80);
    const description = cleanText(body.description, 2000);
    const category = cleanText(body.category, 80);
    const version = cleanText(body.version, 20);
    const changelog = cleanText(body.changelog, 2000);
    const license = cleanText(body.license, 80);
    const risk = cleanText(body.risk, 10);
    const redistribution = cleanText(body.redistribution, 30) || 'allowed';
    const price_type = cleanText(body.price_type, 10) || 'free';
    const price = price_type === 'paid' ? Number(body.price) || 0 : 0;
    const recommended_stake = cleanText(String(body.recommended_stake ?? ''), 20);
    const recommended_duration = cleanText(String(body.recommended_duration ?? ''), 30);
    const markets = parseList(body.markets).slice(0, 20);
    const contract_types = parseList(body.contract_types).slice(0, 20);
    if (name.length < 3) errors.push('The bot name must have at least 3 characters.');
    if (description.length < 20) errors.push('The description must have at least 20 characters.');
    if (!CATEGORIES.includes(category)) errors.push('Choose a valid category.');
    if (!version || !/^[0-9A-Za-z][0-9A-Za-z._-]{0,19}$/.test(version)) errors.push('Use a version such as 1.0.0 (letters, numbers, dots, dashes).');
    if (!RISK_LEVELS.includes(risk)) errors.push('Choose a risk level: Low, Medium or High.');
    if (!license) errors.push('Choose or enter a licence.');
    else if (license.length > 80) errors.push('The licence text is too long.');
    if (!REDISTRIBUTION_OPTIONS.includes(redistribution)) errors.push('Choose a valid redistribution permission.');
    if (!['free', 'paid'].includes(price_type)) errors.push('Choose Free or Paid.');
    if (price_type === 'paid' && (!Number.isFinite(price) || price <= 0 || price > 100000)) {
        errors.push('Enter a price greater than 0 for a paid bot. Payments are not enabled yet.');
    }
    if (!markets.length) errors.push('Add at least one supported market.');
    if (!contract_types.length) errors.push('Add at least one supported contract type.');
    if (recommended_stake && !/^\d+(\.\d+)?$/.test(recommended_stake)) errors.push('The recommended stake must be a number.');
    let thumbnail = typeof body.thumbnail === 'string' ? body.thumbnail.trim() : '';
    if (thumbnail) {
        if (thumbnail.length > MAX_THUMBNAIL_CHARS) errors.push('The thumbnail image is too large. Use an image under 250 KB.');
        else if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(thumbnail)) errors.push('The thumbnail must be a PNG, JPEG or WebP image.');
    } else thumbnail = '';
    const source_url = cleanText(body.source_url, 500);
    if (source_url && !/^https:\/\//i.test(source_url)) errors.push('The source URL must start with https://');
    const file_name = cleanText(body.file_name, 160) || `${name.replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '-') || 'bot'}.xml`;
    let validation = null;
    let xml = '';
    if (requireXml) {
        if (typeof body.xml !== 'string') errors.push('Upload a Deriv XML bot file.');
        else {
            validation = validateXmlServer(body.xml, file_name);
            if (!validation.ok) errors.push(...validation.errors);
            if (validation.blocks?.includes('loader')) {
                errors.push('This bot uses a loader block that downloads external blocks. Remove the loader before publishing.');
            }
            if (validation.ok) xml = validation.normalised_xml || body.xml;
        }
    }
    return {
        errors: [...new Set(errors)],
        fields: {
            name,
            description,
            category,
            markets,
            contract_types,
            recommended_stake,
            recommended_duration,
            risk,
            thumbnail,
            version,
            changelog,
            license,
            redistribution,
            price_type,
            price,
            source_url,
            file_name,
        },
        validation,
        xml,
    };
}

async function handle(context, path, method) {
    const { request, env } = context;
    const db = env.MARKETPLACE_DB;
    if (!db) {
        return fail('The marketplace database is not connected. Bind a Cloudflare D1 database as MARKETPLACE_DB and apply migrations/0001_marketplace.sql.', 503);
    }
    const url = new URL(request.url);
    const segments = path.split('/').filter(Boolean).map(segment => decodeURIComponent(segment));
    let viewer = null;
    let user = null;
    const authHeader = request.headers.get('Authorization');
    if (authHeader) {
        const auth = await authenticate(context, false);
        if (auth.error) return auth.error;
        user = auth.user;
        viewer = viewerFrom(user, env);
    }
    const needUser = async () => {
        if (viewer) return null;
        const auth = await authenticate(context, true);
        if (auth.error) return auth.error;
        user = auth.user;
        viewer = viewerFrom(user, env);
        return null;
    };

    // ---------- Meta ----------
    if (segments[0] === 'meta' && method === 'GET') {
        return json({
            categories: CATEGORIES,
            risk_levels: RISK_LEVELS,
            licenses: LICENSE_OPTIONS,
            redistribution: REDISTRIBUTION_OPTIONS,
            report_reasons: REPORT_REASONS,
            payments_enabled: false,
            require_approval: String(env.MARKETPLACE_REQUIRE_APPROVAL || '').toLowerCase() === 'true',
            max_xml_bytes: MAX_XML_BYTES,
            known_blocks: [...KNOWN_BLOCKS],
        });
    }

    // ---------- Account ----------
    if (segments[0] === 'me' && method === 'GET') {
        const denied = await needUser();
        if (denied) return denied;
        const profile = await profileFor(env, viewer.loginid);
        const counts = {};
        for (const [key, sql] of Object.entries({
            published: "SELECT COUNT(*) AS c FROM bots WHERE owner_loginid = ? AND status = 'published'",
            downloads: 'SELECT COALESCE(SUM(downloads), 0) AS c FROM bots WHERE owner_loginid = ?',
            followers: 'SELECT COUNT(*) AS c FROM follows WHERE following_loginid = ?',
            following: 'SELECT COUNT(*) AS c FROM follows WHERE follower_loginid = ?',
            library: 'SELECT COUNT(*) AS c FROM library WHERE user_loginid = ?',
            favourites: 'SELECT COUNT(*) AS c FROM favourites WHERE user_loginid = ?',
            unread: 'SELECT COUNT(*) AS c FROM notifications WHERE user_loginid = ? AND is_read = 0',
        })) {
            const row = await db.prepare(sql).bind(viewer.loginid).first();
            counts[key] = Number(row?.c) || 0;
        }
        return json({ profile: { ...profile, verified: Boolean(profile.verified) }, is_admin: viewer.is_admin, counts });
    }
    if (segments[0] === 'me' && method === 'PATCH') {
        const denied = await needUser();
        if (denied) return denied;
        const { body, error } = await readJson(request);
        if (error) return fail(error);
        await profileFor(env, viewer.loginid);
        const username = cleanText(body.username, 24);
        const bio = cleanText(body.bio, 400);
        if (username && !/^[A-Za-z0-9_]{3,24}$/.test(username)) return fail('The username must be 3 to 24 letters, numbers or underscores.');
        const current = await db.prepare('SELECT * FROM profiles WHERE loginid = ?').bind(viewer.loginid).first();
        const nextUsername = username || current.username;
        if (username && username !== current.username) {
            const taken = await db.prepare('SELECT loginid FROM profiles WHERE lower(username) = lower(?) AND loginid != ?').bind(username, viewer.loginid).first();
            if (taken) return fail('That username is already in use.', 409);
        }
        await db.prepare('UPDATE profiles SET username = ?, bio = ?, updated_at = ? WHERE loginid = ?').bind(nextUsername, bio || (body.bio === undefined ? current.bio : ''), now(), viewer.loginid).run();
        const profile = await db.prepare('SELECT * FROM profiles WHERE loginid = ?').bind(viewer.loginid).first();
        return json({ profile: { ...profile, verified: Boolean(profile.verified) }, is_admin: viewer.is_admin });
    }

    // ---------- Bots collection ----------
    if (segments[0] === 'bots' && segments.length === 1 && method === 'GET') {
        const bots = await listBots(env, viewer, Object.fromEntries(url.searchParams.entries()));
        return json({ bots, payments_enabled: false });
    }
    if (segments[0] === 'bots' && segments.length === 1 && method === 'POST') {
        const denied = await needUser();
        if (denied) return denied;
        const { body, error } = await readJson(request);
        if (error) return fail(error);
        const payload = validateBotPayload(body);
        if (payload.errors.length) return json({ error: payload.errors[0], errors: payload.errors }, 422);
        await profileFor(env, viewer.loginid);
        const timestamp = now();
        const status = String(env.MARKETPLACE_REQUIRE_APPROVAL || '').toLowerCase() === 'true' ? 'pending' : 'published';
        const botId = id('bot');
        const f = payload.fields;
        await db
            .prepare(
                `INSERT INTO bots (id, owner_loginid, name, description, category, markets, contract_types, recommended_stake,
                    recommended_duration, risk, thumbnail, version, changelog, license, redistribution, price_type, price,
                    status, xml, file_name, file_size, block_count, compatibility, validation, source_url, created_at, updated_at, published_at, downloads)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
            )
            .bind(
                botId, viewer.loginid, f.name, f.description, f.category, JSON.stringify(f.markets), JSON.stringify(f.contract_types),
                f.recommended_stake, f.recommended_duration, f.risk, f.thumbnail, f.version, f.changelog, f.license, f.redistribution,
                f.price_type, f.price, status, payload.xml, f.file_name, payload.validation.file_size, payload.validation.block_count,
                payload.validation.compatibility, JSON.stringify({ warnings: payload.validation.warnings, blocks: payload.validation.blocks }),
                f.source_url, timestamp, timestamp, timestamp
            )
            .run();
        await db
            .prepare('INSERT INTO bot_versions (id, bot_id, version, changelog, xml, file_name, file_size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(id('ver'), botId, f.version, f.changelog, payload.xml, f.file_name, payload.validation.file_size, viewer.loginid, timestamp)
            .run();
        const detail = await botDetail(env, viewer, botId);
        return json({ bot: detail, message: status === 'pending' ? 'Your bot was submitted for review.' : 'Your bot is now published in the marketplace.' }, 201);
    }

    // ---------- Creator's own bots (all statuses except deleted) ----------
    if (segments[0] === 'my' && segments[1] === 'bots' && segments.length === 2 && method === 'GET') {
        const denied = await needUser();
        if (denied) return denied;
        const weekAgo = now() - 7 * 24 * 60 * 60 * 1000;
        const { results = [] } = await db.prepare(
            `${BOT_SELECT} WHERE b.owner_loginid = ? AND b.status NOT IN ('deleted', 'draft') ORDER BY b.updated_at DESC LIMIT 200`
        )
            .bind(weekAgo, viewer.loginid, viewer.loginid, viewer.loginid, viewer.loginid)
            .all();
        return json({ bots: results.map(row => shapeBotRow(row, viewer)) });
    }

    // ---------- Personal bot library (private drafts stored in the existing bots table) ----------
    // Draft rows are owned by one account and have status = 'draft'. Public
    // listings only show status = 'published', so saving here is always private.
    // The folder, source and favourite flag live in the validation JSON.
    if (segments[0] === 'my' && segments[1] === 'library') {
        const denied = await needUser();
        if (denied) return denied;
        const personalXml = (rawXml, fileName) => {
            const checked = validateXmlServer(rawXml, fileName);
            const structural_errors = checked.errors.filter(message => !/does not support .* block type/i.test(message));
            return { checked, errors: structural_errors };
        };
        const personalMeta = (row) => {
            const meta = safeJson(row.validation);
            return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
        };
        const personalRow = (row, includeXml = false) => {
            const meta = personalMeta(row);
            return {
                id: row.id,
                name: row.name,
                description: row.description || '',
                category: row.category || 'Uncategorised',
                folder: cleanText(meta.folder, 40) || 'Saved',
                file_name: row.file_name || 'bot.xml',
                source: cleanText(meta.source, 40) || 'workspace',
                favourite: Boolean(meta.favourite),
                block_count: Number(row.block_count) || 0,
                compatibility: row.compatibility || 'fully_compatible',
                created_at: Number(row.created_at),
                updated_at: Number(row.updated_at),
                has_xml: true,
                ...(includeXml ? { xml: row.xml || '' } : {}),
            };
        };
        const savedMeta = (meta, patch = {}) =>
            JSON.stringify({
                personal: true,
                folder: cleanText(patch.folder ?? meta.folder, 40) || 'Saved',
                source: cleanText(patch.source ?? meta.source, 40) || meta.source || 'workspace',
                favourite: patch.favourite === undefined ? Boolean(meta.favourite) : Boolean(patch.favourite),
                warnings: patch.warnings ?? meta.warnings ?? [],
                blocks: patch.blocks ?? meta.blocks ?? [],
                unsupported_blocks: patch.unsupported_blocks ?? meta.unsupported_blocks ?? [],
            });

        if (segments.length === 2 && method === 'GET') {
            const { results = [] } = await db
                .prepare(
                    `SELECT id, name, description, category, file_name, validation, block_count, compatibility, created_at, updated_at
                     FROM bots WHERE owner_loginid = ? AND status = 'draft' ORDER BY updated_at DESC LIMIT 200`
                )
                .bind(viewer.loginid)
                .all();
            return json({ bots: results.map(row => personalRow(row, false)) });
        }
        if (segments.length === 2 && method === 'POST') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const name = cleanText(body.name, 80);
            if (name.length < 1) return fail('Enter a bot name.');
            const description = cleanText(body.description, 500);
            const category = cleanText(body.category, 40) || 'Uncategorised';
            const folder = cleanText(body.folder, 40) || 'Saved';
            const source = cleanText(body.source, 40) || 'workspace';
            const fileName = cleanText(body.file_name, 160) || `${name.replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '-') || 'bot'}.xml`;
            const suppliedId = cleanText(body.id, 80);
            const existing = suppliedId ? await db.prepare('SELECT * FROM bots WHERE id = ?').bind(suppliedId).first() : null;
            if (existing && existing.owner_loginid !== viewer.loginid) {
                return fail('That saved bot belongs to another account.', 403);
            }
            if (existing && existing.status !== 'draft') {
                return fail('That id belongs to a published bot. Save this bot with a different name or id.', 409);
            }
            const rawXml = typeof body.xml === 'string' ? body.xml : existing?.xml;
            if (typeof rawXml !== 'string' || !rawXml.trim()) return fail('The bot XML is empty.');
            const { checked, errors } = personalXml(rawXml, fileName);
            if (errors.length) return json({ error: errors[0], errors }, 422);
            const timestamp = now();
            const compatibility = checked.unsupported_blocks.length ? 'partially_compatible' : checked.compatibility;
            if (existing) {
                const meta = personalMeta(existing);
                const validation = savedMeta(meta, {
                    folder,
                    source,
                    warnings: checked.warnings,
                    blocks: checked.blocks,
                    unsupported_blocks: checked.unsupported_blocks,
                });
                await db
                    .prepare(
                        `UPDATE bots SET name = ?, description = ?, category = ?, xml = ?, file_name = ?, file_size = ?, block_count = ?,
                            compatibility = ?, validation = ?, updated_at = ? WHERE id = ? AND owner_loginid = ? AND status = 'draft'`
                    )
                    .bind(name, description, category, rawXml, fileName, checked.file_size, checked.block_count, compatibility, validation, timestamp, existing.id, viewer.loginid)
                    .run();
                const updated = await db.prepare('SELECT * FROM bots WHERE id = ?').bind(existing.id).first();
                return json({ bot: personalRow(updated, true), message: 'Bot saved to your library.' });
            }
            const countRow = await db.prepare("SELECT COUNT(*) AS c FROM bots WHERE owner_loginid = ? AND status = 'draft'").bind(viewer.loginid).first();
            if ((Number(countRow?.c) || 0) >= 200) return fail('Your library has reached 200 bots. Delete a bot before you save another.', 409);
            const botId = suppliedId && /^[A-Za-z0-9_-]{6,80}$/.test(suppliedId) ? suppliedId : id('pbot');
            const validation = savedMeta({}, {
                folder,
                source,
                warnings: checked.warnings,
                blocks: checked.blocks,
                unsupported_blocks: checked.unsupported_blocks,
            });
            await db
                .prepare(
                    `INSERT INTO bots (id, owner_loginid, name, description, category, markets, contract_types, recommended_stake,
                        recommended_duration, risk, thumbnail, version, changelog, license, redistribution, price_type, price,
                        status, xml, file_name, file_size, block_count, compatibility, validation, source_url, created_at, updated_at, published_at, downloads)
                     VALUES (?, ?, ?, ?, ?, '[]', '[]', '', '', 'Medium', '', '1.0.0', '', 'MIT', 'allowed_with_attribution', 'free', 0,
                        'draft', ?, ?, ?, ?, ?, ?, '', ?, ?, 0, 0)`
                )
                .bind(botId, viewer.loginid, name, description, category, rawXml, fileName, checked.file_size, checked.block_count, compatibility, validation, timestamp, timestamp)
                .run();
            const created = await db.prepare('SELECT * FROM bots WHERE id = ?').bind(botId).first();
            return json({ bot: personalRow(created, true), message: 'Bot saved privately to your library.' }, 201);
        }
        if (segments[2] && segments.length === 3) {
            const botId = segments[2];
            const row = await db.prepare('SELECT * FROM bots WHERE id = ?').bind(botId).first();
            if (!row || row.owner_loginid !== viewer.loginid || row.status !== 'draft') return fail('Saved bot not found.', 404);
            if (method === 'GET') {
                return json({ bot: personalRow(row, true) });
            }
            if (method === 'PATCH') {
                const { body, error } = await readJson(request);
                if (error) return fail(error);
                const name = body.name === undefined ? row.name : cleanText(body.name, 80);
                if (name.length < 1) return fail('Enter a bot name.');
                const description = body.description === undefined ? row.description : cleanText(body.description, 500);
                const category = body.category === undefined ? row.category : cleanText(body.category, 40) || 'Uncategorised';
                const fileName = body.file_name === undefined ? row.file_name : cleanText(body.file_name, 160) || row.file_name;
                const rawXml = typeof body.xml === 'string' && body.xml.trim() ? body.xml : row.xml;
                const meta = personalMeta(row);
                let fileSize = Number(row.file_size) || 0;
                let blockCount = Number(row.block_count) || 0;
                let compatibility = row.compatibility;
                let validation;
                if (typeof body.xml === 'string' && body.xml.trim()) {
                    const { checked, errors } = personalXml(rawXml, fileName);
                    if (errors.length) return json({ error: errors[0], errors }, 422);
                    fileSize = checked.file_size;
                    blockCount = checked.block_count;
                    compatibility = checked.unsupported_blocks.length ? 'partially_compatible' : checked.compatibility;
                    validation = savedMeta(meta, {
                        folder: body.folder,
                        source: body.source,
                        favourite: body.favourite,
                        warnings: checked.warnings,
                        blocks: checked.blocks,
                        unsupported_blocks: checked.unsupported_blocks,
                    });
                } else {
                    validation = savedMeta(meta, { folder: body.folder, source: body.source, favourite: body.favourite });
                }
                await db
                    .prepare(
                        `UPDATE bots SET name = ?, description = ?, category = ?, xml = ?, file_name = ?, file_size = ?, block_count = ?,
                            compatibility = ?, validation = ?, updated_at = ? WHERE id = ? AND owner_loginid = ? AND status = 'draft'`
                    )
                    .bind(name, description, category, rawXml, fileName, fileSize, blockCount, compatibility, validation, now(), botId, viewer.loginid)
                    .run();
                const updated = await db.prepare('SELECT * FROM bots WHERE id = ?').bind(botId).first();
                return json({ bot: personalRow(updated, true), message: 'Bot details updated.' });
            }
            if (method === 'DELETE') {
                await db.batch([
                    db.prepare("DELETE FROM bot_versions WHERE bot_id = ? AND EXISTS(SELECT 1 FROM bots WHERE id = ? AND owner_loginid = ? AND status = 'draft')").bind(botId, botId, viewer.loginid),
                    db.prepare("DELETE FROM bots WHERE id = ? AND owner_loginid = ? AND status = 'draft'").bind(botId, viewer.loginid),
                ]);
                return json({ message: 'Bot deleted from your library.' });
            }
        }
        return fail('Not found.', 404);
    }

    // ---------- Specific bot ----------
    if (segments[0] === 'bots' && segments[1]) {
        const botId = segments[1];
        const bot = await db.prepare('SELECT * FROM bots WHERE id = ?').bind(botId).first();
        if (segments.length === 2 && method === 'GET') {
            const detail = await botDetail(env, viewer, botId);
            if (!detail) return fail('Bot not found.', 404);
            return json({ bot: detail, payments_enabled: false });
        }
        if (!bot) return fail('Bot not found.', 404);
        const owner = () => viewer && (viewer.loginid === bot.owner_loginid || viewer.is_admin);

        if (segments.length === 2 && method === 'PATCH') {
            const denied = await needUser();
            if (denied) return denied;
            if (!owner()) return fail('Only the creator can edit this bot.', 403);
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const merged = {
                name: body.name ?? bot.name,
                description: body.description ?? bot.description,
                category: body.category ?? bot.category,
                markets: body.markets ?? parseList(bot.markets),
                contract_types: body.contract_types ?? parseList(bot.contract_types),
                recommended_stake: body.recommended_stake ?? bot.recommended_stake,
                recommended_duration: body.recommended_duration ?? bot.recommended_duration,
                risk: body.risk ?? bot.risk,
                thumbnail: body.thumbnail ?? bot.thumbnail,
                version: body.version ?? bot.version,
                changelog: body.changelog ?? bot.changelog,
                license: body.license ?? bot.license,
                redistribution: body.redistribution ?? bot.redistribution,
                price_type: body.price_type ?? bot.price_type,
                price: body.price ?? bot.price,
                source_url: body.source_url ?? bot.source_url,
                file_name: bot.file_name,
            };
            const payload = validateBotPayload(merged, { requireXml: false });
            if (payload.errors.length) return json({ error: payload.errors[0], errors: payload.errors }, 422);
            const f = payload.fields;
            await db
                .prepare(
                    `UPDATE bots SET name = ?, description = ?, category = ?, markets = ?, contract_types = ?,
                        recommended_stake = ?, recommended_duration = ?, risk = ?, thumbnail = ?, changelog = ?, license = ?,
                        redistribution = ?, price_type = ?, price = ?, source_url = ?, updated_at = ? WHERE id = ?`
                )
                .bind(f.name, f.description, f.category, JSON.stringify(f.markets), JSON.stringify(f.contract_types), f.recommended_stake,
                    f.recommended_duration, f.risk, f.thumbnail, f.changelog, f.license, f.redistribution, f.price_type, f.price, f.source_url, now(), botId)
                .run();
            return json({ bot: await botDetail(env, viewer, botId), message: 'Bot details updated.' });
        }
        if (segments.length === 2 && method === 'DELETE') {
            const denied = await needUser();
            if (denied) return denied;
            if (!owner()) return fail('Only the creator can delete this bot.', 403);
            // Remove the public listing and all data linked to it.
            await db.batch([
                db.prepare('DELETE FROM ratings WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM reviews WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM comments WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM favourites WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM library WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM bot_versions WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM notifications WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM downloads WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM reports WHERE bot_id = ?').bind(botId),
                db.prepare('DELETE FROM bots WHERE id = ?').bind(botId),
            ]);
            return json({ message: 'Bot deleted.' });
        }
        if (segments[2] === 'unpublish' && segments.length === 3 && method === 'POST') {
            const denied = await needUser();
            if (denied) return denied;
            if (!owner()) return fail('Only the creator can unpublish this bot.', 403);
            await db.prepare("UPDATE bots SET status = 'unpublished', updated_at = ? WHERE id = ?").bind(now(), botId).run();
            return json({ message: 'Bot unpublished. It is no longer visible in the marketplace.' });
        }
        if (segments[2] === 'publish' && segments.length === 3 && method === 'POST') {
            const denied = await needUser();
            if (denied) return denied;
            if (!owner()) return fail('Only the creator or a moderator can publish this bot.', 403);
            if (bot.status === 'deleted') return fail('This bot was deleted.');
            if (bot.status === 'rejected' && !viewer.is_admin) return fail('A moderator rejected this bot. Edit it or contact a moderator.', 403);
            if (bot.status !== 'published') {
                const publishCheck = validateBotPayload(
                    { ...bot, markets: parseList(bot.markets), contract_types: parseList(bot.contract_types), xml: bot.xml },
                    { requireXml: true }
                );
                if (publishCheck.errors.length) return json({ error: publishCheck.errors[0], errors: publishCheck.errors }, 422);
            }
            const nextStatus = String(env.MARKETPLACE_REQUIRE_APPROVAL || '').toLowerCase() === 'true' && !viewer.is_admin ? 'pending' : 'published';
            await db.prepare('UPDATE bots SET status = ?, updated_at = ? WHERE id = ?').bind(nextStatus, now(), botId).run();
            return json({ bot: await botDetail(env, viewer, botId), message: nextStatus === 'pending' ? 'Submitted for review.' : 'Bot is published.' });
        }
        if (segments[2] === 'versions' && segments.length === 3 && method === 'POST') {
            const denied = await needUser();
            if (denied) return denied;
            if (!owner()) return fail('Only the creator can upload a new version.', 403);
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const payload = validateBotPayload({ ...bot, ...body, file_name: body.file_name || bot.file_name }, { requireXml: true });
            // Only version and changelog are changed by this endpoint; XML validation above uses the submitted XML.
            const version = cleanText(body.version, 20);
            const changelog = cleanText(body.changelog, 2000);
            if (!version || !/^[0-9A-Za-z][0-9A-Za-z._-]{0,19}$/.test(version)) return fail('Use a valid version number such as 1.0.1.');
            if (version === bot.version) return fail('Use a new version number. The current version is ' + bot.version + '.');
            const xmlErrors = payload.errors.filter(message => !/name|description|category|risk|licen|market|contract|price|stake|thumbnail|source/i.test(message));
            if (xmlErrors.length || !payload.validation?.ok) return json({ error: xmlErrors[0] || payload.validation?.errors?.[0] || 'The XML file is not compatible.', errors: payload.validation?.errors || [] }, 422);
            if (payload.validation.blocks?.includes('loader')) return fail('This bot uses a loader block that downloads external blocks. Remove the loader before publishing.');
            const timestamp = now();
            const fileName = cleanText(body.file_name, 160) || bot.file_name;
            await db.batch([
                db.prepare('UPDATE bots SET version = ?, changelog = ?, xml = ?, file_name = ?, file_size = ?, block_count = ?, compatibility = ?, validation = ?, updated_at = ? WHERE id = ?')
                    .bind(version, changelog, payload.xml, fileName, payload.validation.file_size, payload.validation.block_count, payload.validation.compatibility, JSON.stringify({ warnings: payload.validation.warnings, blocks: payload.validation.blocks }), timestamp, botId),
                db.prepare('INSERT INTO bot_versions (id, bot_id, version, changelog, xml, file_name, file_size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
                    .bind(id('ver'), botId, version, changelog, payload.xml, fileName, payload.validation.file_size, viewer.loginid, timestamp),
            ]);
            const followers = await db.prepare(
                'SELECT user_loginid FROM library WHERE bot_id = ? UNION SELECT user_loginid FROM favourites WHERE bot_id = ?'
            ).bind(botId, botId).all();
            for (const row of followers.results || []) {
                if (row.user_loginid === viewer.loginid) continue;
                await db.prepare('INSERT INTO notifications (id, user_loginid, bot_id, type, message, is_read, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
                    .bind(id('ntf'), row.user_loginid, botId, 'bot_updated', `${bot.name} was updated to version ${version}.`, timestamp).run();
            }
            return json({ bot: await botDetail(env, viewer, botId), message: `Version ${version} published. Saved users were notified.` });
        }
        if (segments[2] === 'download' && segments.length === 3 && method === 'GET') {
            if (bot.status === 'deleted') return fail('This bot was deleted.', 404);
            if (bot.status !== 'published' && !owner()) return fail('This bot is not published.', 404);
            if (bot.price_type === 'paid') {
                return fail('This bot is marked as paid. Payments are not enabled yet, so it cannot be downloaded.', 402);
            }
            const key = viewer?.loginid || request.headers.get('CF-Connecting-IP') || 'anonymous';
            const day = new Date().toISOString().slice(0, 10);
            const inserted = await db.prepare(
                'INSERT OR IGNORE INTO downloads (id, bot_id, downloader_key, day_key, created_at) VALUES (?, ?, ?, ?, ?)'
            ).bind(id('dl'), botId, key, day, now()).run();
            if (inserted.meta?.changes > 0) {
                await db.prepare('UPDATE bots SET downloads = downloads + 1 WHERE id = ?').bind(botId).run();
            }
            return new Response(bot.xml, {
                status: 200,
                headers: {
                    'Content-Type': 'application/xml; charset=utf-8',
                    'Content-Disposition': `attachment; filename="${String(bot.file_name || 'bot.xml').replace(/["\r\n]/g, '')}"`,
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                },
            });
        }
        if (segments[2] === 'file' && segments.length === 3 && method === 'GET') {
            if (bot.status === 'deleted' || bot.price_type === 'paid') return fail('This file is not available.', 404);
            if (bot.status !== 'published' && !owner()) return fail('This bot is not published.', 404);
            return new Response(bot.xml, {
                headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
            });
        }
        if (segments[2] === 'favourite' && segments.length === 3 && method === 'POST') {
            const denied = await needUser();
            if (denied) return denied;
            if (bot.status !== 'published') return fail('Only published bots can be saved as favourites.', 404);
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            if (body.favourite === false) {
                await db.prepare('DELETE FROM favourites WHERE user_loginid = ? AND bot_id = ?').bind(viewer.loginid, botId).run();
            } else {
                await db.prepare('INSERT OR IGNORE INTO favourites (user_loginid, bot_id, created_at) VALUES (?, ?, ?)').bind(viewer.loginid, botId, now()).run();
            }
            return json({ favourite: body.favourite !== false });
        }
        if (segments[2] === 'reviews' && segments.length === 3 && method === 'POST') {
            const denied = await needUser();
            if (denied) return denied;
            if (bot.status !== 'published') return fail('Only published bots can be reviewed.', 404);
            if (bot.owner_loginid === viewer.loginid) return fail('You cannot review your own bot.', 403);
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const rating = asInt(body.rating, 0);
            const text = cleanText(body.body, 1500);
            if (rating < 1 || rating > 5) return fail('Choose a rating from 1 to 5 stars.');
            if (text.length < 3) return fail('Write at least 3 characters in your review.');
            const existing = await db.prepare('SELECT id FROM reviews WHERE bot_id = ? AND user_loginid = ?').bind(botId, viewer.loginid).first();
            const timestamp = now();
            if (existing) {
                // One review per account per bot. Editing replaces the earlier text instead of adding a new review.
                await db.prepare('UPDATE reviews SET rating = ?, body = ?, hidden = 0, updated_at = ? WHERE id = ?').bind(rating, text, timestamp, existing.id).run();
            } else {
                await db.prepare('INSERT INTO reviews (id, bot_id, user_loginid, rating, body, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
                    .bind(id('rev'), botId, viewer.loginid, rating, text, timestamp, timestamp).run();
            }
            await db.prepare(
                `INSERT INTO ratings (bot_id, user_loginid, rating, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(bot_id, user_loginid) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at`
            ).bind(botId, viewer.loginid, rating, timestamp, timestamp).run();
            return json({ bot: await botDetail(env, viewer, botId), message: existing ? 'Your review was updated.' : 'Thank you for your review.' }, existing ? 200 : 201);
        }
        if (segments[2] === 'comments' && segments.length === 3 && method === 'POST') {
            const denied = await needUser();
            if (denied) return denied;
            if (bot.status !== 'published') return fail('Only published bots can be discussed.', 404);
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const text = cleanText(body.body, 1000);
            if (text.length < 2) return fail('Write a comment first.');
            const recent = await db.prepare('SELECT created_at FROM comments WHERE user_loginid = ? AND bot_id = ? ORDER BY created_at DESC LIMIT 1').bind(viewer.loginid, botId).first();
            if (recent && now() - recent.created_at < 5000) return fail('Wait a few seconds before you post another comment.', 429);
            await db.prepare('INSERT INTO comments (id, bot_id, user_loginid, body, hidden, created_at) VALUES (?, ?, ?, ?, 0, ?)')
                .bind(id('cmt'), botId, viewer.loginid, text, now()).run();
            return json({ bot: await botDetail(env, viewer, botId), message: 'Comment posted.' }, 201);
        }
        if (segments[2] === 'comments' && segments[3] && method === 'DELETE') {
            const denied = await needUser();
            if (denied) return denied;
            const comment = await db.prepare('SELECT * FROM comments WHERE id = ? AND bot_id = ?').bind(segments[3], botId).first();
            if (!comment) return fail('Comment not found.', 404);
            if (comment.user_loginid !== viewer.loginid && !viewer.is_admin) return fail('You can only delete your own comment.', 403);
            await db.prepare('DELETE FROM comments WHERE id = ?').bind(segments[3]).run();
            return json({ bot: await botDetail(env, viewer, botId), message: 'Comment deleted.' });
        }
        if (segments[2] === 'reports' && segments.length === 3 && method === 'POST') {
            const denied = await needUser();
            if (denied) return denied;
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const reason = cleanText(body.reason, 80);
            const details = cleanText(body.details, 1000);
            if (!REPORT_REASONS.includes(reason)) return fail('Choose a report reason.');
            const existing = await db.prepare("SELECT id FROM reports WHERE bot_id = ? AND user_loginid = ? AND status = 'open'").bind(botId, viewer.loginid).first();
            if (existing) return fail('You already have an open report for this bot. A moderator will review it.', 409);
            await db.prepare('INSERT INTO reports (id, bot_id, user_loginid, reason, details, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .bind(id('rpt'), botId, viewer.loginid, reason, details, 'open', now()).run();
            return json({ message: 'Report sent to the moderators.' }, 201);
        }
        if (segments[2] === 'versions' && segments.length === 3 && method === 'GET') {
            const versions = await db.prepare('SELECT id, version, changelog, file_name, file_size, created_by, created_at FROM bot_versions WHERE bot_id = ? ORDER BY created_at DESC LIMIT 50').bind(botId).all();
            return json({ versions: versions.results || [] });
        }
    }

    // ---------- Library ----------
    if (segments[0] === 'library' && method === 'GET' && segments.length === 1) {
        const denied = await needUser();
        if (denied) return denied;
        const weekAgo = now() - 7 * 24 * 60 * 60 * 1000;
        const { results = [] } = await db.prepare(
            `SELECT l.id AS library_id, l.folder, l.created_at AS saved_at, l.updated_at AS library_updated_at,
                    b.id, b.owner_loginid, b.name, b.description, b.category, b.markets, b.contract_types,
                    b.recommended_stake, b.recommended_duration, b.risk, b.thumbnail, b.version, b.changelog,
                    b.license, b.redistribution, b.price_type, b.price, b.status, b.compatibility, b.block_count,
                    b.file_name, b.file_size, b.source_url, b.downloads, b.created_at, b.updated_at, b.published_at,
                    p.username AS creator_username, p.verified AS creator_verified,
                    (SELECT COALESCE(AVG(r.rating), 0) FROM ratings r WHERE r.bot_id = b.id) AS rating,
                    (SELECT COUNT(*) FROM ratings r WHERE r.bot_id = b.id) AS rating_count,
                    (SELECT COUNT(*) FROM reviews rv WHERE rv.bot_id = b.id AND rv.hidden = 0) AS review_count,
                    (SELECT COUNT(*) FROM downloads d WHERE d.bot_id = b.id AND d.created_at > ?) AS recent_downloads,
                    EXISTS(SELECT 1 FROM favourites f WHERE f.bot_id = b.id AND f.user_loginid = ?) AS is_favourite,
                    EXISTS(SELECT 1 FROM follows fo WHERE fo.following_loginid = b.owner_loginid AND fo.follower_loginid = ?) AS is_following_creator,
                    1 AS in_library
             FROM library l JOIN bots b ON b.id = l.bot_id
             LEFT JOIN profiles p ON p.loginid = b.owner_loginid
             WHERE l.user_loginid = ? AND b.status != 'deleted'
             ORDER BY l.updated_at DESC LIMIT 200`
        )
            .bind(weekAgo, viewer.loginid, viewer.loginid, viewer.loginid)
            .all();
        return json({
            items: results.map(row => ({ ...shapeBotRow(row, viewer), library_id: row.library_id, folder: row.folder, saved_at: row.saved_at })),
        });
    }
    if (segments[0] === 'library' && method === 'POST' && segments.length === 1) {
        const denied = await needUser();
        if (denied) return denied;
        const { body, error } = await readJson(request);
        if (error) return fail(error);
        const bot = await db.prepare('SELECT * FROM bots WHERE id = ?').bind(cleanText(body.bot_id, 80)).first();
        if (!bot || bot.status !== 'published') return fail('Bot not found.', 404);
        if (bot.price_type === 'paid') return fail('Paid bots cannot be added until payments are enabled.');
        const folder = cleanText(body.folder, 40) || 'Saved';
        const timestamp = now();
        // A folder chosen when saving is remembered even when it is new.
        await db.prepare('INSERT OR IGNORE INTO folders (id, user_loginid, name, created_at) VALUES (?, ?, ?, ?)').bind(id('fld'), viewer.loginid, folder, timestamp).run();
        const existing = await db.prepare('SELECT * FROM library WHERE user_loginid = ? AND bot_id = ?').bind(viewer.loginid, bot.id).first();
        if (existing) {
            if (body.folder) {
                await db.prepare('UPDATE library SET folder = ?, updated_at = ? WHERE id = ?').bind(folder, timestamp, existing.id).run();
            }
        } else {
            await db.prepare('INSERT INTO library (id, user_loginid, bot_id, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
                .bind(id('lib'), viewer.loginid, bot.id, folder, timestamp, timestamp).run();
        }
        return json({ message: existing ? 'Bot moved in your library.' : 'Bot added to your library.' });
    }
    if (segments[0] === 'library' && segments[1] && segments.length === 2) {
        const denied = await needUser();
        if (denied) return denied;
        const item = await db.prepare('SELECT * FROM library WHERE id = ? AND user_loginid = ?').bind(segments[1], viewer.loginid).first();
        if (!item) return fail('Library item not found.', 404);
        if (method === 'PATCH') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const folder = cleanText(body.folder, 40) || 'Saved';
            await db.prepare('UPDATE library SET folder = ?, updated_at = ? WHERE id = ?').bind(folder, now(), item.id).run();
            return json({ message: 'Folder updated.' });
        }
        if (method === 'DELETE') {
            await db.prepare('DELETE FROM library WHERE id = ?').bind(item.id).run();
            return json({ message: 'Bot removed from your library.' });
        }
    }

    // ---------- Library folders ----------
    if (segments[0] === 'folders' && method === 'GET' && segments.length === 1) {
        const denied = await needUser();
        if (denied) return denied;
        const { results = [] } = await db.prepare('SELECT id, name, created_at FROM folders WHERE user_loginid = ? ORDER BY name COLLATE NOCASE').bind(viewer.loginid).all();
        return json({ folders: results });
    }
    if (segments[0] === 'folders' && method === 'POST' && segments.length === 1) {
        const denied = await needUser();
        if (denied) return denied;
        const { body, error } = await readJson(request);
        if (error) return fail(error);
        const name = cleanText(body.name, 40);
        if (name.length < 1) return fail('Enter a folder name.');
        const existing = await db.prepare('SELECT id FROM folders WHERE user_loginid = ? AND lower(name) = lower(?)').bind(viewer.loginid, name).first();
        if (existing) return fail('A folder with that name already exists.', 409);
        const folderId = id('fld');
        await db.prepare('INSERT INTO folders (id, user_loginid, name, created_at) VALUES (?, ?, ?, ?)').bind(folderId, viewer.loginid, name, now()).run();
        return json({ folder: { id: folderId, name, created_at: now() }, message: `Folder "${name}" created.` }, 201);
    }
    if (segments[0] === 'folders' && segments[1] && segments.length === 2 && method === 'DELETE') {
        const denied = await needUser();
        if (denied) return denied;
        const folder = await db.prepare('SELECT * FROM folders WHERE id = ? AND user_loginid = ?').bind(segments[1], viewer.loginid).first();
        if (!folder) return fail('Folder not found.', 404);
        await db.batch([
            db.prepare("UPDATE library SET folder = 'Saved', updated_at = ? WHERE user_loginid = ? AND folder = ?").bind(now(), viewer.loginid, folder.name),
            db.prepare('DELETE FROM folders WHERE id = ?').bind(folder.id),
        ]);
        return json({ message: `Folder "${folder.name}" deleted. Its bots were moved to Saved.` });
    }

    // ---------- Favourites / notifications ----------
    if (segments[0] === 'favourites' && method === 'GET') {
        const denied = await needUser();
        if (denied) return denied;
        const weekAgo = now() - 7 * 24 * 60 * 60 * 1000;
        const { results = [] } = await db.prepare(`${BOT_SELECT} JOIN favourites fav ON fav.bot_id = b.id AND fav.user_loginid = ? WHERE b.status = 'published' ORDER BY fav.created_at DESC LIMIT 200`)
            .bind(weekAgo, viewer.loginid, viewer.loginid, viewer.loginid, viewer.loginid)
            .all();
        return json({ bots: results.map(row => shapeBotRow(row, viewer)) });
    }
    if (segments[0] === 'notifications' && method === 'GET') {
        const denied = await needUser();
        if (denied) return denied;
        const { results = [] } = await db.prepare('SELECT * FROM notifications WHERE user_loginid = ? ORDER BY created_at DESC LIMIT 100').bind(viewer.loginid).all();
        return json({ notifications: results });
    }
    if (segments[0] === 'notifications' && segments[1] === 'read' && method === 'POST') {
        const denied = await needUser();
        if (denied) return denied;
        await db.prepare('UPDATE notifications SET is_read = 1 WHERE user_loginid = ?').bind(viewer.loginid).run();
        return json({ message: 'Notifications marked as read.' });
    }

    // ---------- Creators ----------
    if (segments[0] === 'creators' && method === 'GET' && segments.length === 1) {
        const weekAgo = now() - 7 * 24 * 60 * 60 * 1000;
        const { results = [] } = await db.prepare(
            `SELECT p.loginid, p.username, p.bio, p.verified,
                    (SELECT COUNT(*) FROM bots b WHERE b.owner_loginid = p.loginid AND b.status = 'published') AS bot_count,
                    (SELECT COALESCE(SUM(b.downloads), 0) FROM bots b WHERE b.owner_loginid = p.loginid AND b.status = 'published') AS downloads,
                    (SELECT COUNT(*) FROM follows f WHERE f.following_loginid = p.loginid) AS follower_count,
                    EXISTS(SELECT 1 FROM follows f WHERE f.following_loginid = p.loginid AND f.follower_loginid = ?) AS is_following,
                    (SELECT COUNT(*) FROM bots b WHERE b.owner_loginid = p.loginid AND b.status = 'published' AND b.updated_at > ?) AS recent_bots
             FROM profiles p
             WHERE EXISTS(SELECT 1 FROM bots b WHERE b.owner_loginid = p.loginid AND b.status = 'published')
             ORDER BY downloads DESC, bot_count DESC LIMIT 24`
        )
            .bind(viewer?.loginid || '', weekAgo)
            .all();
        return json({ creators: results.map(row => ({ ...row, verified: Boolean(row.verified), is_following: Boolean(row.is_following) })) });
    }
    if (segments[0] === 'creators' && segments[1]) {
        const loginid = segments[1];
        const profile = await db.prepare('SELECT loginid, username, bio, verified, created_at FROM profiles WHERE loginid = ?').bind(loginid).first();
        if (!profile) return fail('Creator not found.', 404);
        const weekAgo = now() - 7 * 24 * 60 * 60 * 1000;
        const { results = [] } = await db.prepare(`${BOT_SELECT} WHERE b.owner_loginid = ? AND b.status = 'published' ORDER BY b.updated_at DESC LIMIT 100`)
            .bind(weekAgo, viewer?.loginid || '', viewer?.loginid || '', viewer?.loginid || '', loginid)
            .all();
        const followerCount = await db.prepare('SELECT COUNT(*) AS c FROM follows WHERE following_loginid = ?').bind(loginid).first();
        const following = viewer
            ? await db.prepare('SELECT 1 AS f FROM follows WHERE follower_loginid = ? AND following_loginid = ?').bind(viewer.loginid, loginid).first()
            : null;
        const totals = await db.prepare("SELECT COUNT(*) AS c, COALESCE(SUM(downloads), 0) AS d FROM bots WHERE owner_loginid = ? AND status = 'published'").bind(loginid).first();
        if (segments[2] === 'follow' && segments.length === 3 && method === 'POST') {
            const denied = await needUser();
            if (denied) return denied;
            if (viewer.loginid === loginid) return fail('You cannot follow yourself.');
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            if (body.follow === false) await db.prepare('DELETE FROM follows WHERE follower_loginid = ? AND following_loginid = ?').bind(viewer.loginid, loginid).run();
            else await db.prepare('INSERT OR IGNORE INTO follows (follower_loginid, following_loginid, created_at) VALUES (?, ?, ?)').bind(viewer.loginid, loginid, now()).run();
            const count = await db.prepare('SELECT COUNT(*) AS c FROM follows WHERE following_loginid = ?').bind(loginid).first();
            return json({ following: body.follow !== false, follower_count: Number(count?.c) || 0 });
        }
        if (method === 'GET' && segments.length === 2) {
            return json({
                creator: { ...profile, verified: Boolean(profile.verified) },
                bots: results.map(row => shapeBotRow(row, viewer)),
                follower_count: Number(followerCount?.c) || 0,
                following_count: Number(following?.f) || 0,
                is_following: Boolean(following),
                is_self: Boolean(viewer && viewer.loginid === loginid),
                totals: { bots: Number(totals?.c) || 0, downloads: Number(totals?.d) || 0 },
            });
        }
    }

    // ---------- External URL inspection ----------
    if (segments[0] === 'fetch-xml' && method === 'POST') {
        const denied = await needUser();
        if (denied) return denied;
        const { body, error } = await readJson(request);
        if (error) return fail(error);
        const raw = cleanText(body.url, 1000);
        let target;
        try {
            target = new URL(raw);
        } catch {
            return fail('Enter a complete https:// link to an XML file.');
        }
        if (target.protocol !== 'https:') return fail('Only https:// links can be fetched.');
        if (target.username || target.password) return fail('Links with a username or password are not allowed.');
        const host = target.hostname.toLowerCase();
        if (
            host === 'localhost' ||
            host.endsWith('.local') ||
            host.endsWith('.internal') ||
            host.endsWith('.localhost') ||
            /^[\d.]+$/.test(host) ||
            host.includes(':') ||
            /^0x/i.test(host)
        ) {
            return fail('This address is private or local. Use a public link, or download the file and upload it.');
        }
        let response;
        try {
            response = await fetch(target.toString(), {
                headers: { Accept: 'application/xml,text/xml,text/plain;q=0.8,*/*;q=0.1', 'User-Agent': 'DaviesTradingHubBotImporter/1.0' },
                redirect: 'follow',
                signal: AbortSignal.timeout(15000),
            });
        } catch {
            return json({ error: 'The file could not be fetched. The site may block automated downloads. Download the XML file in your browser, then upload it here.' }, 502);
        }
        if (response.status === 401 || response.status === 403) {
            return json({ error: 'The website requires sign-in or blocks automated downloads. Download the XML file in your browser, then upload it here.' }, 422);
        }
        if (!response.ok) return json({ error: `The website returned HTTP ${response.status}. Download the XML file in your browser, then upload it here.` }, 422);
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/html')) {
            return json({ error: 'The link returned a web page, not an XML file. Open the page, use its official download button, then upload the XML file here.' }, 422);
        }
        const reader = response.body?.getReader();
        const chunks = [];
        let total = 0;
        if (reader) {
            // Stop when the stream ends or the 2 MB limit is reached.
            // eslint-disable-next-line no-constant-condition
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                total += value.byteLength;
                if (total > MAX_XML_BYTES + 1) {
                    await reader.cancel();
                    return fail('The file is larger than 2 MB.', 413);
                }
                chunks.push(value);
            }
        }
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        const xml = new TextDecoder().decode(bytes);
        let fileName = 'external-bot.xml';
        const disposition = response.headers.get('content-disposition') || '';
        const fileMatch = disposition.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)/i);
        if (fileMatch) {
            try {
                fileName = decodeURIComponent(fileMatch[1]).slice(0, 120);
            } catch {
                fileName = fileMatch[1].slice(0, 120);
            }
        } else {
            const base = target.pathname.split('/').filter(Boolean).pop();
            if (base && /\.xml$/i.test(base)) fileName = decodeURIComponent(base).slice(0, 120);
        }
        const validation = validateXmlServer(xml, fileName);
        if (!validation.blocks?.includes('loader') && validation.ok) {
            // keep warning from validator
        }
        return json({ xml, file_name: fileName, source_url: target.toString(), validation });
    }

    // ---------- Admin / moderation ----------
    if (segments[0] === 'admin') {
        const denied = await needUser();
        if (denied) return denied;
        if (!viewer.is_admin) return fail('Moderator access is required. Set MARKETPLACE_ADMINS to your Deriv account id to enable moderation.', 403);
        if (segments[1] === 'reports' && method === 'GET') {
            const { results = [] } = await db.prepare(
                `SELECT r.*, b.name AS bot_name, b.owner_loginid, b.status AS bot_status, p.username AS reporter_username
                 FROM reports r LEFT JOIN bots b ON b.id = r.bot_id LEFT JOIN profiles p ON p.loginid = r.user_loginid
                 ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 200`
            ).all();
            return json({ reports: results });
        }
        if (segments[1] === 'bots' && segments[2] && segments.length === 3 && method === 'PATCH') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const status = cleanText(body.status, 20);
            if (!['published', 'pending', 'rejected', 'hidden'].includes(status)) return fail('Choose a valid moderation status.');
            const bot = await db.prepare('SELECT * FROM bots WHERE id = ?').bind(segments[2]).first();
            if (!bot || bot.status === 'deleted') return fail('Bot not found.', 404);
            const updates = ['status = ?', 'updated_at = ?'];
            const values = [status, now()];
            if (body.reason !== undefined) {
                updates.push('validation = ?');
                values.push(JSON.stringify({ ...safeJson(bot.validation), moderation_reason: cleanText(body.reason, 500) }));
            }
            await db.prepare(`UPDATE bots SET ${updates.join(', ')} WHERE id = ?`).bind(...values, bot.id).run();
            return json({ message: `Bot status set to ${status}.` });
        }
        if (segments[1] === 'reports' && segments[2] && segments.length === 3 && method === 'PATCH') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            if (!['open', 'resolved', 'dismissed'].includes(body.status)) return fail('Choose a valid report status.');
            await db.prepare('UPDATE reports SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?').bind(body.status, now(), viewer.loginid, segments[2]).run();
            return json({ message: 'Report updated.' });
        }
        if (segments[1] === 'reviews' && segments[2] && segments.length === 3 && method === 'PATCH') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const review = await db.prepare('SELECT * FROM reviews WHERE id = ?').bind(segments[2]).first();
            if (!review) return fail('Review not found.', 404);
            const hidden = body.hidden ? 1 : 0;
            await db.prepare('UPDATE reviews SET hidden = ? WHERE id = ?').bind(hidden, review.id).run();
            if (hidden) {
                await db.prepare('DELETE FROM ratings WHERE bot_id = ? AND user_loginid = ?').bind(review.bot_id, review.user_loginid).run();
            } else {
                await db.prepare(
                    `INSERT INTO ratings (bot_id, user_loginid, rating, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT(bot_id, user_loginid) DO UPDATE SET rating = excluded.rating, updated_at = excluded.updated_at`
                ).bind(review.bot_id, review.user_loginid, review.rating, now(), now()).run();
            }
            return json({ message: hidden ? 'Review hidden.' : 'Review restored.' });
        }
        if (segments[1] === 'comments' && segments[2] && segments.length === 3 && method === 'PATCH') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            await db.prepare('UPDATE comments SET hidden = ? WHERE id = ?').bind(body.hidden ? 1 : 0, segments[2]).run();
            return json({ message: 'Comment updated.' });
        }
        if (segments[1] === 'creators' && segments[2] && segments.length === 3 && method === 'PATCH') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const target = await db.prepare('SELECT loginid FROM profiles WHERE loginid = ?').bind(segments[2]).first();
            if (!target) return fail('Creator not found.', 404);
            await db.prepare('UPDATE profiles SET verified = ?, updated_at = ? WHERE loginid = ?').bind(body.verified ? 1 : 0, now(), segments[2]).run();
            return json({ message: body.verified ? 'Creator verified.' : 'Verification removed.' });
        }
    }

    return fail('Not found.', 404);
}

export async function onRequest(context) {
    const { request, params } = context;
    const raw = Array.isArray(params.path) ? params.path.join('/') : params.path || '';
    const path = raw.replace(/^\/+|\/+$/g, '');
    const method = request.method.toUpperCase();
    if (method === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: {
                'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
                'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Davies-Account',
                'Access-Control-Max-Age': '86400',
            },
        });
    }
    try {
        return await handle(context, path, method);
    } catch (error) {
        // Log the real cause for Cloudflare logs. Never send tokens or stack traces to the client.
        console.error(`[marketplace] ${method} ${path} failed:`, error?.message || error);
        const reason = String(error?.message || '');
        const code = /no such table/i.test(reason)
            ? 'DB_SCHEMA_MISSING'
            : /too many|wrong number|bind|parameter/i.test(reason)
              ? 'DB_QUERY_MISMATCH'
              : 'UNEXPECTED_ERROR';
        return json(
            {
                error: 'The marketplace service had an error. Try again.',
                code,
                diagnostic:
                    code === 'DB_SCHEMA_MISSING'
                        ? 'The database is missing a required table. Apply the migrations in the migrations folder to MARKETPLACE_DB.'
                        : code === 'DB_QUERY_MISMATCH'
                          ? 'A database query did not match its parameters. This is a server bug, not your data.'
                          : 'The server hit an unexpected error. The real cause was written to the server log.',
            },
            500
        );
    }
}

// Kept for tests and for XML escaping in future exports.
export { xmlEscape, MAX_XML_BYTES };
