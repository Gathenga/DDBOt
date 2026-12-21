-- ASTRA AI TRADING CENTRE (Cloudflare D1 / SQLite)
-- Every row is owned by the Deriv account (loginid) that created it.
-- The AI can add research and strategy records, but settled trade results
-- are immutable (enforced by the API and by this table's design).

CREATE TABLE IF NOT EXISTS astra_conversations (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    previous_response_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_astra_conversations_user ON astra_conversations(loginid, updated_at);

CREATE TABLE IF NOT EXISTS astra_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    loginid TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model TEXT,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    tool_trace_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_astra_messages_conversation ON astra_messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS astra_strategies (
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

CREATE INDEX IF NOT EXISTS idx_astra_strategies_user ON astra_strategies(loginid, updated_at);

CREATE TABLE IF NOT EXISTS astra_strategy_versions (
    id TEXT PRIMARY KEY,
    strategy_id TEXT NOT NULL,
    loginid TEXT NOT NULL,
    version TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_astra_versions_strategy ON astra_strategy_versions(strategy_id, created_at);

CREATE TABLE IF NOT EXISTS astra_backtests (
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

CREATE INDEX IF NOT EXISTS idx_astra_backtests_user ON astra_backtests(loginid, created_at);
CREATE INDEX IF NOT EXISTS idx_astra_backtests_strategy ON astra_backtests(strategy_id, created_at);

CREATE TABLE IF NOT EXISTS astra_trades (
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

CREATE INDEX IF NOT EXISTS idx_astra_trades_user ON astra_trades(loginid, created_at);
CREATE INDEX IF NOT EXISTS idx_astra_trades_settled ON astra_trades(loginid, settled_at);

CREATE TABLE IF NOT EXISTS astra_signals (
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

CREATE INDEX IF NOT EXISTS idx_astra_signals_user ON astra_signals(loginid, created_at);

CREATE TABLE IF NOT EXISTS astra_risk_events (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    kind TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_astra_risk_user ON astra_risk_events(loginid, created_at);

CREATE TABLE IF NOT EXISTS astra_ai_usage (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    model TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    request_id TEXT,
    response_id TEXT,
    conversation_id TEXT,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_astra_usage_user ON astra_ai_usage(loginid, created_at);

CREATE TABLE IF NOT EXISTS astra_audit_logs (
    id TEXT PRIMARY KEY,
    loginid TEXT NOT NULL,
    action TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_astra_audit_user ON astra_audit_logs(loginid, created_at);

CREATE TABLE IF NOT EXISTS astra_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
