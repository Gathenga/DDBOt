/**
 * NEXUS AI database access.
 *
 * Uses the dedicated NEXUS_DB binding when configured. If absent, it reuses the
 * existing ASTRA_DB or marketplace D1 binding (MARKETPLACE_DB) and creates the
 * Nexus tables on first use. The schema is embedded here because Cloudflare
 * Pages Functions have no file system. migrations/0003_nexus.sql mirrors it.
 */
export const NEXUS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS nexus_conversations (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_conversations_user ON nexus_conversations(loginid, updated_at);
CREATE TABLE IF NOT EXISTS nexus_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    loginid TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    engine TEXT NOT NULL DEFAULT 'nexus-inbuilt',
    task_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_messages_conversation ON nexus_messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS nexus_strategies (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    market TEXT NOT NULL,
    contract_type TEXT NOT NULL,
    entry_conditions_json TEXT NOT NULL,
    exit_conditions_json TEXT NOT NULL DEFAULT '{}',
    barrier TEXT,
    stake_config_json TEXT NOT NULL DEFAULT '{}',
    recovery_rules_json TEXT NOT NULL DEFAULT '{}',
    risk_limits_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'candidate',
    version TEXT NOT NULL DEFAULT '1.0.0',
    validation_json TEXT,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_strategies_user ON nexus_strategies(loginid, updated_at);
CREATE TABLE IF NOT EXISTS nexus_strategy_versions (
    id TEXT PRIMARY KEY,
    strategy_id TEXT NOT NULL,
    loginid TEXT NOT NULL,
    version TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_versions_strategy ON nexus_strategy_versions(strategy_id, created_at);
CREATE TABLE IF NOT EXISTS nexus_backtests (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    strategy_id TEXT,
    symbol TEXT NOT NULL,
    contract_type TEXT NOT NULL,
    params_json TEXT NOT NULL,
    data_source_json TEXT NOT NULL,
    train_json TEXT NOT NULL,
    validation_json TEXT NOT NULL,
    metrics_json TEXT NOT NULL,
    verdict TEXT NOT NULL,
    verdict_reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_backtests_user ON nexus_backtests(loginid, created_at);
CREATE INDEX IF NOT EXISTS idx_nexus_backtests_strategy ON nexus_backtests(strategy_id, created_at);
CREATE TABLE IF NOT EXISTS nexus_trades (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    contract_id TEXT NOT NULL,
    signal_id TEXT,
    strategy_id TEXT,
    symbol TEXT NOT NULL,
    contract_type TEXT NOT NULL,
    stake REAL NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    payout REAL,
    profit REAL,
    execution_mode TEXT NOT NULL DEFAULT 'standard',
    latency_json TEXT NOT NULL DEFAULT '{}',
    telemetry_json TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    opened_at INTEGER,
    settled_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (loginid, contract_id)
);
CREATE INDEX IF NOT EXISTS idx_nexus_trades_user ON nexus_trades(loginid, created_at);
CREATE INDEX IF NOT EXISTS idx_nexus_trades_settled ON nexus_trades(loginid, settled_at);
CREATE TABLE IF NOT EXISTS nexus_signals (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    strategy_id TEXT,
    symbol TEXT NOT NULL,
    contract_type TEXT NOT NULL,
    prediction TEXT,
    duration INTEGER NOT NULL DEFAULT 1,
    duration_unit TEXT NOT NULL DEFAULT 't',
    stake REAL NOT NULL,
    currency TEXT NOT NULL,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    estimated_probability REAL,
    confidence REAL,
    risk_json TEXT NOT NULL DEFAULT '{}',
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'generated',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_signals_user ON nexus_signals(loginid, created_at);
CREATE TABLE IF NOT EXISTS nexus_risk_events (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    kind TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_risk_user ON nexus_risk_events(loginid, created_at);
CREATE TABLE IF NOT EXISTS nexus_sessions (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    strategy_id TEXT,
    symbol TEXT,
    contract_type TEXT,
    mode TEXT,
    account_type TEXT,
    is_demo INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'started',
    reason TEXT,
    config_json TEXT NOT NULL DEFAULT '{}',
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_sessions_user ON nexus_sessions(loginid, started_at);
CREATE TABLE IF NOT EXISTS nexus_audit_logs (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    action TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nexus_audit_user ON nexus_audit_logs(loginid, created_at);
CREATE TABLE IF NOT EXISTS nexus_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
`;

/** Return the D1 database for NEXUS, or null when none is connected. */
export const getNexusDb = env => env?.NEXUS_DB || env?.ASTRA_DB || env?.MARKETPLACE_DB || null;

const schemaStatements = () =>
    NEXUS_SCHEMA_SQL.replace(/^\s*--.*$/gm, '')
        .split(';')
        .map(statement => statement.trim())
        .filter(Boolean);

const ready_dbs = new WeakSet();

/** Create the NEXUS tables on first use. Tries D1 exec, then statement by statement. */
export const ensureNexusSchema = async db => {
    if (!db || ready_dbs.has(db)) return;
    let first_error = null;
    if (typeof db.exec === 'function') {
        try {
            await db.exec(NEXUS_SCHEMA_SQL);
            ready_dbs.add(db);
            return;
        } catch (error) {
            first_error = error;
        }
    }
    try {
        for (const statement of schemaStatements()) {
            await db.prepare(statement).run();
        }
        ready_dbs.add(db);
    } catch (error) {
        console.error('[nexus] schema ensure failed:', first_error?.message || error?.message || error);
    }
};
