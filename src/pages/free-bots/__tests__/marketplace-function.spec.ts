import { randomUUID } from 'node:crypto';

/**
 * Regression tests for the Cloudflare Pages marketplace function.
 * Uses a fake D1 that enforces placeholder/value counts like real D1 does.
 * The old GET /my/bots bug (6 values for 5 placeholders) failed with a 500.
 */

// The jsdom test environment does not expose the Fetch API classes. This small
// polyfill gives the tests the parts the Pages Function uses.
class TestHeaders {
    private map = new Map<string, string>();
    constructor(init?: Record<string, string>) {
        Object.entries(init ?? {}).forEach(([key, value]) => this.map.set(key.toLowerCase(), String(value)));
    }
    get(key: string) {
        return this.map.get(key.toLowerCase()) ?? null;
    }
}
class TestRequest {
    url: string;
    method: string;
    headers: TestHeaders;
    private body_text: string;
    constructor(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
        this.url = url;
        this.method = init.method || 'GET';
        this.headers = new TestHeaders(init.headers);
        this.body_text = init.body || '';
    }
    async text() {
        return this.body_text;
    }
}
class TestResponse {
    status: number;
    headers: TestHeaders;
    private body_text: string;
    constructor(body?: string, init: { status?: number; headers?: Record<string, string> } = {}) {
        this.body_text = body || '';
        this.status = init.status ?? 200;
        this.headers = new TestHeaders(init.headers);
    }
    get ok() {
        return this.status >= 200 && this.status < 300;
    }
    async json() {
        return JSON.parse(this.body_text);
    }
    async text() {
        return this.body_text;
    }
}
const g = globalThis as unknown as Record<string, unknown>;
if (!g.Request) g.Request = TestRequest;
if (!g.Response) g.Response = TestResponse;
if (!g.Headers) g.Headers = TestHeaders;
if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout !== 'function') {
    (AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }).timeout = () => new AbortController().signal;
}
if (typeof globalThis.crypto === 'undefined' || typeof globalThis.crypto.randomUUID !== 'function') {
    Object.defineProperty(globalThis, 'crypto', {
        value: { ...(globalThis.crypto ?? {}), randomUUID },
        configurable: true,
    });
}

type TRow = Record<string, unknown>;

class FakeD1 {
    /** Draft rows in the existing bots table (private library). */
    drafts = new Map<string, TRow>();
    published = new Map<string, TRow>();
    calls: Array<{ sql: string; args: unknown[] }> = [];
    fail_next_message = '';

    throw_if_queued() {
        if (this.fail_next_message) {
            const message = this.fail_next_message;
            this.fail_next_message = '';
            throw new Error(message);
        }
    }

    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        return results;
    }

    prepare(sql: string) {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const db = this;
        const compact = sql.replace(/\s+/g, ' ').trim();
        return {
            _args: [] as unknown[],
            bind(...args: unknown[]) {
                const placeholders = (compact.match(/\?/g) || []).length;
                if (args.length !== placeholders) {
                    throw new Error(
                        `D1_TYPE_ERROR: too many bindings: ${args.length} for ${placeholders} placeholders in ${compact.slice(0, 60)}`
                    );
                }
                this._args = args;
                return this;
            },
            async first() {
                db.calls.push({ sql: compact, args: this._args });
                db.throw_if_queued();
                if (compact.startsWith('SELECT * FROM bots WHERE id = ?')) {
                    return db.drafts.get(String(this._args[0])) ?? db.published.get(String(this._args[0])) ?? null;
                }
                if (compact.startsWith("SELECT COUNT(*) AS c FROM bots WHERE owner_loginid = ? AND status = 'draft'")) {
                    const owner = String(this._args[0]);
                    return { c: [...db.drafts.values()].filter(row => row.owner_loginid === owner).length };
                }
                if (compact.includes('WHERE b.owner_loginid = ?')) return null;
                return null;
            },
            async all() {
                db.calls.push({ sql: compact, args: this._args });
                db.throw_if_queued();
                if (compact.startsWith('SELECT id, name, description, category, file_name, validation, block_count, compatibility, created_at, updated_at FROM bots')) {
                    const owner = String(this._args[0]);
                    return {
                        results: [...db.drafts.values()]
                            .filter(row => row.owner_loginid === owner)
                            .sort((a, b) => Number(b.updated_at) - Number(a.updated_at))
                            .map(row => ({
                                id: row.id,
                                name: row.name,
                                description: row.description,
                                category: row.category,
                                file_name: row.file_name,
                                validation: row.validation,
                                block_count: row.block_count,
                                compatibility: row.compatibility,
                                created_at: row.created_at,
                                updated_at: row.updated_at,
                            })),
                    };
                }
                if (compact.includes('FROM bots b') || compact.includes('FROM bots b\n') || compact.includes("b.status NOT IN ('deleted', 'draft')")) {
                    return { results: [] };
                }
                return { results: [] };
            },
            async run() {
                db.calls.push({ sql: compact, args: this._args });
                db.throw_if_queued();
                if (compact.startsWith('INSERT INTO bots')) {
                    const [id, owner, name, description, category, xml, file_name, file_size, block_count, compatibility, validation, created_at, updated_at] =
                        this._args as unknown[];
                    const status = compact.includes("'draft'") ? 'draft' : 'published';
                    const row: TRow = {
                        id,
                        owner_loginid: owner,
                        name,
                        description,
                        category,
                        xml,
                        file_name,
                        file_size,
                        block_count,
                        compatibility,
                        validation,
                        created_at,
                        updated_at,
                        status,
                        markets: '[]',
                        contract_types: '[]',
                    };
                    if (status === 'draft') db.drafts.set(String(id), row);
                    else db.published.set(String(id), row);
                }
                if (compact.startsWith('UPDATE bots SET name = ?, description = ?, category = ?')) {
                    const args = this._args as unknown[];
                    const id = String(args[args.length - 2]);
                    const existing = db.drafts.get(id);
                    if (existing) {
                        db.drafts.set(id, {
                            ...existing,
                            name: args[0],
                            description: args[1],
                            category: args[2],
                            xml: args[3],
                            file_name: args[4],
                            file_size: args[5],
                            block_count: args[6],
                            compatibility: args[7],
                            validation: args[8],
                            updated_at: args[9],
                        });
                    }
                }
                if (compact.startsWith("DELETE FROM bots WHERE id = ? AND owner_loginid = ? AND status = 'draft'")) {
                    db.drafts.delete(String(this._args[0]));
                }
                return { meta: { changes: 1 } };
            },
        };
    }
}

const loadFunction = async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires, global-require
    return require('../../../../functions/api/marketplace/[[path]].js');
};

const DERIV_ACCOUNTS = {
    data: [{ account_id: 'VRTC900001', currency: 'USD', account_type: 'demo', balance: '1000.00', status: 'active' }],
};

const makeContext = (db: FakeD1, method: string, path: string, body?: unknown) => ({
    request: new Request(`https://ddbot.pages.dev/api/marketplace/${path}`, {
        method,
        headers: {
            Authorization: 'Bearer test-token',
            'Content-Type': 'application/json',
            Accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env: { MARKETPLACE_DB: db },
    params: { path },
});

const XML =
    '<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true"><block type="trade_definition"><field name="TYPE_LIST">DIGITOVER</field></block></xml>';

describe('marketplace Cloudflare function', () => {
    const original_fetch = global.fetch;

    beforeAll(() => {
        global.fetch = jest.fn(async (input: unknown) => {
            const url = String(input);
            if (url.includes('api.derivws.com')) {
                return new TestResponse(JSON.stringify(DERIV_ACCOUNTS), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                }) as unknown as Response;
            }
            throw new Error(`Unexpected fetch in test: ${url}`);
        }) as unknown as typeof fetch;
    });

    afterAll(() => {
        global.fetch = original_fetch;
    });

    it('lists the creator bots without a D1 binding mismatch (root cause of the save error)', async () => {
        const { onRequest } = await loadFunction();
        const db = new FakeD1();
        const response = await onRequest(makeContext(db, 'GET', 'my/bots'));
        expect(response.status).toBe(200);
        const payload = await response.json();
        expect(payload.bots).toEqual([]);
        const query = db.calls.find(call => call.sql.includes('WHERE b.owner_loginid = ?'));
        expect(query?.args.length).toBe(5);
    });

    it('reports a missing bots table with a clear diagnostic instead of a silent failure', async () => {
        const { onRequest } = await loadFunction();
        const db = new FakeD1();
        db.fail_next_message = 'no such table: bots';
        const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const response = await onRequest(makeContext(db, 'GET', 'my/library'));
        spy.mockRestore();
        expect(response.status).toBe(500);
        const payload = await response.json();
        expect(payload.code).toBe('DB_SCHEMA_MISSING');
        expect(payload.diagnostic).toContain('migrations');
    });

    it('saves, lists, reads, edits and deletes a private library bot for the signed-in account', async () => {
        const { onRequest } = await loadFunction();
        const db = new FakeD1();
        const saved = await onRequest(
            makeContext(db, 'POST', 'my/library', {
                id: 'bot_test_000001',
                name: 'My over/under bot',
                description: 'Created during the marketplace regression test.',
                category: 'Scalping',
                folder: 'Tests',
                xml: XML,
                file_name: 'my-bot.xml',
                source: 'workspace',
            })
        );
        expect(saved.status).toBe(201);
        const created = await saved.json();
        expect(created.bot.id).toBe('bot_test_000001');
        expect(created.bot.folder).toBe('Tests');
        expect(created.bot.xml).toBe(XML);

        const listed = await onRequest(makeContext(db, 'GET', 'my/library'));
        expect(listed.status).toBe(200);
        const list_payload = await listed.json();
        expect(list_payload.bots).toHaveLength(1);
        expect(list_payload.bots[0].xml).toBeUndefined();
        expect(list_payload.bots[0].name).toBe('My over/under bot');
        expect(list_payload.bots[0].folder).toBe('Tests');

        const detail = await onRequest(makeContext(db, 'GET', 'my/library/bot_test_000001'));
        expect(detail.status).toBe(200);
        expect((await detail.json()).bot.xml).toBe(XML);

        const edited = await onRequest(
            makeContext(db, 'PATCH', 'my/library/bot_test_000001', {
                name: 'Renamed bot',
                folder: 'Renamed folder',
                favourite: true,
            })
        );
        expect(edited.status).toBe(200);
        const edited_payload = await edited.json();
        expect(edited_payload.bot.name).toBe('Renamed bot');
        expect(edited_payload.bot.folder).toBe('Renamed folder');
        expect(edited_payload.bot.favourite).toBe(true);
        expect(edited_payload.bot.xml).toBe(XML);

        const removed = await onRequest(makeContext(db, 'DELETE', 'my/library/bot_test_000001'));
        expect(removed.status).toBe(200);
        expect(db.drafts.size).toBe(0);
    });

    it('keeps imported bots private (draft) and hides drafts from public listings', async () => {
        const { onRequest } = await loadFunction();
        const db = new FakeD1();
        const bad = await onRequest(makeContext(db, 'POST', 'my/library', { name: 'Bad bot', xml: '<xml><block></xml>' }));
        expect(bad.status).toBe(422);

        const good = await onRequest(makeContext(db, 'POST', 'my/library', { name: 'Private bot', xml: XML }));
        expect(good.status).toBe(201);
        expect(db.drafts.size).toBe(1);
        expect([...db.drafts.values()][0].status).toBe('draft');
        expect(db.published.size).toBe(0);
        const public_listing = db.calls.find(call => call.sql.startsWith('SELECT') && call.sql.includes("b.status = 'published'"));
        expect(public_listing).toBeUndefined();
    });

    it('refuses to publish an incomplete private draft', async () => {
        const { onRequest } = await loadFunction();
        const db = new FakeD1();
        db.drafts.set('bot_draft', {
            id: 'bot_draft',
            owner_loginid: 'VRTC900001',
            name: 'Draft',
            description: '',
            category: 'Uncategorised',
            markets: '[]',
            contract_types: '[]',
            risk: 'Medium',
            version: '1.0.0',
            license: 'MIT',
            redistribution: 'allowed_with_attribution',
            price_type: 'free',
            price: 0,
            status: 'draft',
            xml: XML,
            file_name: 'draft.xml',
            updated_at: 1,
            published_at: 0,
        });
        const response = await onRequest(makeContext(db, 'POST', 'bots/bot_draft/publish'));
        expect(response.status).toBe(422);
        expect(db.drafts.get('bot_draft')?.status).toBe('draft');
    });

    it('returns a diagnostic code instead of an unexplained 500', async () => {
        const { onRequest } = await loadFunction();
        const db = new FakeD1();
        db.fail_next_message = 'D1_ERROR: too many bindings';
        const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const response = await onRequest(makeContext(db, 'GET', 'my/bots'));
        spy.mockRestore();
        expect(response.status).toBe(500);
        const payload = await response.json();
        expect(payload.code).toBe('DB_QUERY_MISMATCH');
        expect(payload.diagnostic).toContain('database query');
    });
});
