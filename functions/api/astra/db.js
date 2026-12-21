/**
 * ASTRA database access.
 *
 * Uses the dedicated ASTRA_DB binding when it is configured. If that binding
 * is absent, it reuses the existing marketplace D1 binding (MARKETPLACE_DB)
 * and creates the Astra tables on first use. This lets Astra run on a project
 * that already has the marketplace database connected.
 */
export const ASTRA_SCHEMA_SQL = "-- ASTRA AI TRADING CENTRE (Cloudflare D1 / SQLite)\n-- Every row is owned by the Deriv account (loginid) that created it.\n-- The AI can add research and strategy records, but settled trade results\n-- are immutable (enforced by the API and by this table's design).\n\nCREATE TABLE IF NOT EXISTS astra_conversations (\n    id TEXT PRIMARY KEY,\n    loginid TEXT NOT NULL,\n    title TEXT NOT NULL DEFAULT '',\n    previous_response_id TEXT,\n    created_at INTEGER NOT NULL,\n    updated_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_conversations_user ON astra_conversations(loginid, updated_at);\n\nCREATE TABLE IF NOT EXISTS astra_messages (\n    id TEXT PRIMARY KEY,\n    conversation_id TEXT NOT NULL,\n    loginid TEXT NOT NULL,\n    role TEXT NOT NULL,\n    content TEXT NOT NULL,\n    model TEXT,\n    tokens_in INTEGER NOT NULL DEFAULT 0,\n    tokens_out INTEGER NOT NULL DEFAULT 0,\n    cost_usd REAL NOT NULL DEFAULT 0,\n    tool_trace_json TEXT NOT NULL DEFAULT '[]',\n    created_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_messages_conversation ON astra_messages(conversation_id, created_at);\n\nCREATE TABLE IF NOT EXISTS astra_strategies (\n    id TEXT PRIMARY KEY,\n    loginid TEXT NOT NULL,\n    name TEXT NOT NULL,\n    description TEXT NOT NULL,\n    market TEXT NOT NULL,\n    contract_type TEXT NOT NULL,\n    entry_conditions_json TEXT NOT NULL,\n    exit_conditions_json TEXT NOT NULL DEFAULT '{}',\n    barrier TEXT,\n    stake_config_json TEXT NOT NULL DEFAULT '{}',\n    recovery_rules_json TEXT NOT NULL DEFAULT '{}',\n    risk_limits_json TEXT NOT NULL DEFAULT '{}',\n    status TEXT NOT NULL DEFAULT 'candidate',\n    version TEXT NOT NULL DEFAULT '1.0.0',\n    validation_json TEXT,\n    evidence_json TEXT NOT NULL DEFAULT '{}',\n    created_at INTEGER NOT NULL,\n    updated_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_strategies_user ON astra_strategies(loginid, updated_at);\n\nCREATE TABLE IF NOT EXISTS astra_strategy_versions (\n    id TEXT PRIMARY KEY,\n    strategy_id TEXT NOT NULL,\n    loginid TEXT NOT NULL,\n    version TEXT NOT NULL,\n    snapshot_json TEXT NOT NULL,\n    created_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_versions_strategy ON astra_strategy_versions(strategy_id, created_at);\n\nCREATE TABLE IF NOT EXISTS astra_backtests (\n    id TEXT PRIMARY KEY,\n    loginid TEXT NOT NULL,\n    strategy_id TEXT,\n    symbol TEXT NOT NULL,\n    contract_type TEXT NOT NULL,\n    params_json TEXT NOT NULL,\n    data_source_json TEXT NOT NULL,\n    train_json TEXT NOT NULL,\n    validation_json TEXT NOT NULL,\n    metrics_json TEXT NOT NULL,\n    verdict TEXT NOT NULL,\n    verdict_reason TEXT NOT NULL DEFAULT '',\n    created_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_backtests_user ON astra_backtests(loginid, created_at);\nCREATE INDEX IF NOT EXISTS idx_astra_backtests_strategy ON astra_backtests(strategy_id, created_at);\n\nCREATE TABLE IF NOT EXISTS astra_trades (\n    id TEXT PRIMARY KEY,\n    loginid TEXT NOT NULL,\n    contract_id TEXT NOT NULL,\n    signal_id TEXT,\n    strategy_id TEXT,\n    symbol TEXT NOT NULL,\n    contract_type TEXT NOT NULL,\n    stake REAL NOT NULL,\n    currency TEXT NOT NULL,\n    status TEXT NOT NULL DEFAULT 'open',\n    payout REAL,\n    profit REAL,\n    execution_mode TEXT NOT NULL DEFAULT 'standard',\n    latency_json TEXT NOT NULL DEFAULT '{}',\n    telemetry_json TEXT NOT NULL DEFAULT '{}',\n    error TEXT,\n    opened_at INTEGER,\n    settled_at INTEGER,\n    created_at INTEGER NOT NULL,\n    updated_at INTEGER NOT NULL,\n    UNIQUE (loginid, contract_id)\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_trades_user ON astra_trades(loginid, created_at);\nCREATE INDEX IF NOT EXISTS idx_astra_trades_settled ON astra_trades(loginid, settled_at);\n\nCREATE TABLE IF NOT EXISTS astra_signals (\n    id TEXT PRIMARY KEY,\n    loginid TEXT NOT NULL,\n    strategy_id TEXT,\n    symbol TEXT NOT NULL,\n    contract_type TEXT NOT NULL,\n    prediction TEXT,\n    duration INTEGER NOT NULL DEFAULT 1,\n    duration_unit TEXT NOT NULL DEFAULT 't',\n    stake REAL NOT NULL,\n    currency TEXT NOT NULL,\n    evidence_json TEXT NOT NULL DEFAULT '{}',\n    estimated_probability REAL,\n    confidence REAL,\n    risk_json TEXT NOT NULL DEFAULT '{}',\n    expires_at INTEGER NOT NULL,\n    status TEXT NOT NULL DEFAULT 'generated',\n    created_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_signals_user ON astra_signals(loginid, created_at);\n\nCREATE TABLE IF NOT EXISTS astra_risk_events (\n    id TEXT PRIMARY KEY,\n    loginid TEXT NOT NULL,\n    kind TEXT NOT NULL,\n    detail_json TEXT NOT NULL DEFAULT '{}',\n    created_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_risk_user ON astra_risk_events(loginid, created_at);\n\nCREATE TABLE IF NOT EXISTS astra_ai_usage (\n    id TEXT PRIMARY KEY,\n    loginid TEXT NOT NULL,\n    model TEXT NOT NULL,\n    endpoint TEXT NOT NULL,\n    input_tokens INTEGER NOT NULL DEFAULT 0,\n    output_tokens INTEGER NOT NULL DEFAULT 0,\n    cached_tokens INTEGER NOT NULL DEFAULT 0,\n    cost_usd REAL NOT NULL DEFAULT 0,\n    request_id TEXT,\n    response_id TEXT,\n    conversation_id TEXT,\n    created_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_usage_user ON astra_ai_usage(loginid, created_at);\n\nCREATE TABLE IF NOT EXISTS astra_audit_logs (\n    id TEXT PRIMARY KEY,\n    loginid TEXT NOT NULL,\n    action TEXT NOT NULL,\n    detail_json TEXT NOT NULL DEFAULT '{}',\n    created_at INTEGER NOT NULL\n);\n\nCREATE INDEX IF NOT EXISTS idx_astra_audit_user ON astra_audit_logs(loginid, created_at);\n\nCREATE TABLE IF NOT EXISTS astra_cache (\n    key TEXT PRIMARY KEY,\n    value TEXT NOT NULL,\n    updated_at INTEGER NOT NULL\n);\n";

/** Return the D1 database for Astra, or null when none is connected. */
export const getAstraDb = env => env?.ASTRA_DB || env?.MARKETPLACE_DB || null;

const schemaStatements = () =>
    ASTRA_SCHEMA_SQL.replace(/^\s*--.*$/gm, '')
        .split(';')
        .map(statement => statement.trim())
        .filter(Boolean);

let schema_ready = false;

/** Create the Astra tables on first use. Tries D1 exec, then statement by statement. */
export const ensureAstraSchema = async db => {
    if (schema_ready || !db) return;
    let first_error = null;
    if (typeof db.exec === 'function') {
        try {
            await db.exec(ASTRA_SCHEMA_SQL);
            schema_ready = true;
            return;
        } catch (error) {
            first_error = error;
        }
    }
    try {
        for (const statement of schemaStatements()) {
            await db.prepare(statement).run();
        }
        schema_ready = true;
    } catch (error) {
        console.error('[astra] schema ensure failed:', first_error?.message || error?.message || error);
    }
};
