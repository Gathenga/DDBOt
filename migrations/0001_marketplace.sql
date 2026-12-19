-- DAVIES TRADING HUB community bot marketplace (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS profiles (
    loginid TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    bio TEXT NOT NULL DEFAULT '',
    verified INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY,
    owner_loginid TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    category TEXT NOT NULL,
    markets TEXT NOT NULL DEFAULT '[]',
    contract_types TEXT NOT NULL DEFAULT '[]',
    recommended_stake TEXT NOT NULL DEFAULT '',
    recommended_duration TEXT NOT NULL DEFAULT '',
    risk TEXT NOT NULL DEFAULT 'Medium',
    thumbnail TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL,
    changelog TEXT NOT NULL DEFAULT '',
    license TEXT NOT NULL,
    redistribution TEXT NOT NULL DEFAULT 'allowed',
    price_type TEXT NOT NULL DEFAULT 'free',
    price REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'published',
    xml TEXT NOT NULL,
    file_name TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    block_count INTEGER NOT NULL DEFAULT 0,
    compatibility TEXT NOT NULL DEFAULT 'fully_compatible',
    validation TEXT NOT NULL DEFAULT '{}',
    source_url TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    published_at INTEGER NOT NULL,
    downloads INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_bots_owner ON bots(owner_loginid);
CREATE INDEX IF NOT EXISTS idx_bots_status ON bots(status);
CREATE INDEX IF NOT EXISTS idx_bots_updated ON bots(updated_at);

CREATE TABLE IF NOT EXISTS bot_versions (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    version TEXT NOT NULL,
    changelog TEXT NOT NULL DEFAULT '',
    xml TEXT NOT NULL,
    file_name TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_versions_bot ON bot_versions(bot_id);

CREATE TABLE IF NOT EXISTS ratings (
    bot_id TEXT NOT NULL,
    user_loginid TEXT NOT NULL,
    rating INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, user_loginid)
);

CREATE TABLE IF NOT EXISTS reviews (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    user_loginid TEXT NOT NULL,
    rating INTEGER NOT NULL,
    body TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (bot_id, user_loginid)
);

CREATE INDEX IF NOT EXISTS idx_reviews_bot ON reviews(bot_id);

CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    user_loginid TEXT NOT NULL,
    body TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_bot ON comments(bot_id);

CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    user_loginid TEXT NOT NULL,
    reason TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status);

CREATE TABLE IF NOT EXISTS downloads (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    downloader_key TEXT NOT NULL,
    day_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (bot_id, downloader_key, day_key)
);

CREATE INDEX IF NOT EXISTS idx_downloads_bot ON downloads(bot_id, created_at);

CREATE TABLE IF NOT EXISTS favourites (
    user_loginid TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_loginid, bot_id)
);

CREATE TABLE IF NOT EXISTS follows (
    follower_loginid TEXT NOT NULL,
    following_loginid TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (follower_loginid, following_loginid)
);

CREATE TABLE IF NOT EXISTS library (
    id TEXT PRIMARY KEY,
    user_loginid TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    folder TEXT NOT NULL DEFAULT 'Saved',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (user_loginid, bot_id)
);

CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    user_loginid TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (user_loginid, name)
);

CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_loginid TEXT NOT NULL,
    bot_id TEXT,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_loginid, is_read);
