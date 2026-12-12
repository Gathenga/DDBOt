# DDBOt — Technical Audit

**Target:** `https://github.com/Gathenga/DDBOt.git` (commit `22f207c`, single commit: "Add a Free Bots feature with pre-built trading templates")
**Purpose of this document:** baseline audit of the imported codebase before any change toward **DAVIES TRADING HUB**.
**No source file was modified, deleted, replaced or rewritten during this audit.**

---

## 0. How this audit was done

| Check | Command | Result |
|---|---|---|
| Install | `npm ci` | PASS (2009 packages, ~2 min) |
| Production build | `npx rsbuild build` | **PASS** (0 errors, 46 MB `dist/`) |
| Dev server | `npx rsbuild dev --port 3000` | **PASS** (serves HTTP 200, HMR active) |
| Unit tests | `npx jest` | **PASS** 13/13 suites, 43/43 tests |
| Type check | `npx tsc --noEmit` | **FAIL** 684 errors (build does not type-check — see F5) |
| Runtime in browser | preview of dev server | Page shell renders; body stays on loader because the Deriv WebSocket is blocked in this sandbox (see F10) |
| Deriv socket reachability | `wss://blue.derivws.com` from browser | **BLOCKED** in this environment — live trading could not be verified here |

Node available in the sandbox is v24; `package.json` declares `"node": "20.x"` (warning only).

---

## 1. Frontend framework, backend architecture, dependencies

### 1.1 Frontend
- **React 18.2** + **TypeScript 5.5** (mixed with legacy `.js`/`.jsx`).
- **Rsbuild 1.6** (`rsbuild.config.ts`) as bundler, powered by Rspack. Babel handles TS/JSX (`babel.config.js`); **Babel strips types without checking them**.
- A legacy **Webpack 5** config path still exists in `package.json` (`start:webpack`, `build:webpack`) but `webpack.config.js` is **not present** → those two scripts are dead.
- **Sass** styling (128 `.scss` files), plus `@deriv-com/ui`, `@deriv-com/quill-ui`, `@deriv-com/quill-ui-next`, `@deriv/quill-icons` component libraries.
- **MobX 6** + `mobx-react-lite` for all application state (22 stores, root-store pattern).
- **react-router-dom 6.25** (`createBrowserRouter` + `createRoutesFromElements`) — 5 routes only (see §2).
- **Blockly 10.4** + `@deriv/js-interpreter` for visual bot programming.
- **@deriv/deriv-charts 2.9** (SmartCharts) for charts.
- **@deriv-com/translations** + Crowdin CDN for i18n.
- PWA: `public/manifest.json`, `public/sw.js`, install/update modals (service worker deliberately disabled on Firefox/Safari in `index.html`).

### 1.2 Backend
- **There is no backend in this repository.** It is a static SPA.
- All server functions are Deriv's public WebSocket API (`wss://*.derivws.com/websockets/v3`) plus Deriv's OAuth service.
- Deployment artefacts present: Cloudflare Pages (`public/_headers`, `wrangler`-style workflows), Replit (`.replit`, port 5000), Vercel (`vercel.dr.json`).

### 1.3 Dependency notes
- ~60 runtime and ~80 dev dependencies, all Deriv-ecosystem-heavy (`@deriv/deriv-api`, `@deriv/deriv-charts`, `@deriv-com/auth-client`, `@deriv-com/analytics`, `@deriv-com/ui`, `@deriv/quill-icons`, `@deriv/api-types`).
- **`immutable` is imported** by `src/external/bot-skeleton/services/api/ticks_service.js` and `src/external/bot-skeleton/utils/observer.js` but **is not declared in `package.json`**; it currently resolves only because a transitive dependency installs v5.1.4. A lockfile refresh can break the bot engine.
- **`@deriv/stores` is imported as a type** in many stores (`TStores`) but **is not a dependency and is not installed** → part of the 684 type errors.
- `@deriv-com/utils: "latest"` is unpinned — non-reproducible installs.

---

## 2. Pages, routes and components

### 2.1 Routes (authoritative list — `src/app/App.tsx`)

| Path | Element | Renders |
|---|---|---|
| `/` | `AppRoot` → `AppContent` | The whole tabbed trading app |
| `/endpoint` | `pages/endpoint` | API endpoint / app-id settings form |
| `/callback` | `pages/callback` | OIDC return handler |
| `/free-bots` | `pages/free-bots` | Standalone bot catalogue (layout only, no tab shell) |
| `/analysis-tool` | `pages/analysis-tool` | Standalone iframe page |

There is **no 404/catch-all route**. Any unknown URL renders an empty Layout.

### 2.2 The six tabs (`src/pages/main/main.tsx`, hash-driven, not routes)
`DBOT_TABS` in `src/constants/bot-contents.ts`: Dashboard (0), Bot Builder (1), Charts (2), Tutorials (3), Free Bots (4), Analysis Tool (5). Navigation is `#dashboard`, `#bot_builder`, `#chart`, `#tutorial`, `#free_bots`, `#analysis_tool`.

| Tab | Source | What it does | Status |
|---|---|---|---|
| Dashboard | `pages/dashboard/dashboard.tsx` (+`cards`, `info-panel`, `announcements`, `bot-list`) | Load/import/build bot, quick strategies, announcements, recent workspaces | Working (code complete) |
| Bot Builder | `pages/bot-builder/*` | Blockly workspace, toolbox, toolbar, quick-strategy form, load/save modals | Working (code complete) |
| Charts | `pages/chart/*` | SmartCharts + chart toolbar + chart modal | Working (needs live socket) |
| Tutorials | `pages/tutorials/*` | Guides, FAQ, video tutorials, tours | Working |
| Free Bots | `pages/free-bots/index.tsx` | 12 XML bot templates, category filter, load into builder | Working; all 12 file names match `public/bots/` |
| Analysis Tool | `pages/analysis-tool/index.tsx` | `<iframe src="https://bot-analysis-tool-belex.web.app">` | External, third-party (HTTP 200), not part of this codebase |

### 2.3 Components
45 folders under `src/components`, roughly 150 component files, including:
layout (header, account switcher, wallets, footer, mobile menu), `run-panel`, `trade-animation`, `transactions`, `journal`, `summary`, `contract-card-loading`, `contract-result-overlay`, `trading-view-chart`, `flyout`, `load-modal`, `self-exclusion`, `route-prompt-dialog`, `error-*`, `pwa-*`, `offline-*`, `chat`, `audio`, `draggable`, `data-list`.

Duplicated trees exist: `components/data-list` vs `components/shared_ui/data-list`, `components/shared_ui` carries a second copy of older UI primitives. `components/bot-stopped.tsx` is a file, not a folder (fine, but easy to mis-read).

### 2.4 State (22 MobX stores, `src/stores/root-store.ts`)
`app, summary_card, flyout, flyout_help, google_drive, journal, load_modal, run_panel, save_modal, transactions, toolbar, toolbox, quick_strategy, self_exclusion, dashboard, chart_store, blockly_store, data_collection_store, ui, client, common`.

---

## 3. Deriv API and WebSocket integration

- **Factory:** `src/external/bot-skeleton/services/api/appId.js`
  `wss://{server}/websockets/v3?app_id={app_id}&l={lang}&brand=deriv`
- **Servers:** `blue.derivws.com` for virtual accounts, `green.derivws.com` for real accounts (`getDefaultServerURL()` in `components/shared/utils/config/config.ts`). `red`/`canary` also recognised.
- **App IDs (hard-coded, Deriv-owned):** localhost `36300`, staging `29934`, production `65555 / 65556 / 65557`, chosen by hostname in `domain_app_ids`.
- **`api_base` singleton** (`services/api/api-base.ts`): `init()` → creates socket, adds `open`/`close` listeners, fetches `active_symbols: 'brief'`, authorizes with the stored token, subscribes to `balance` (account: all), `transaction`, `proposal_open_contract`. Reconnects on `close`, `online` and `focus`. `pip_sizes` cached.
- **Second socket** — `chart-api.js` creates its **own** connection for charts and pings `{ time: 1 }` every 30 s. Two sockets per session by design.
- **Tick/candle feed** — `services/api/ticks_service.js` stores ticks and candles in `immutable` Maps, requests `ticks_history` (count 1000, `end: latest`), then streams `tick` / `ohlc`; per-symbol listener registry; forget/unsubscribe handling.
- **Support services:** `active-symbols.js`, `trading-times.js`, `contracts-for.js`, `account-limits.js`, `server_time.js`, `network_monitor.js`, `api-middleware.js`.
- **Auth observables:** `services/api/observables/connection-status-stream.ts` exposes `connectionStatus$`, `isAuthorized$`, `isAuthorizing$`, `account_list$`, `authData$`; consumed by `hooks/useApiBase.ts` and `CoreStoreProvider`.

**Status:** integration is complete and coherent. It could **not be exercised end-to-end** here because outbound `wss://*.derivws.com` is blocked from this sandbox (the UI stops at "Please wait while we connect to the server…"). This is an environment limit, not proof of a defect.

---

## 4. Authentication, account authorization, trading

### 4.1 Authentication
- **OIDC** through `@deriv-com/auth-client`: `requestOidcAuthentication`, `<Callback>`, `OAuth2Logout`.
- **Token Management Backend (TMB)** through `hooks/useTMB.ts`: reads `https://oauth.deriv.com/oauth2/sessions/active`, feature flag from `app-config-prod.firebaseio.com`, caches accounts, logs in silently.
- **Storage:** `localStorage` keys `accountsList`, `clientAccounts`, `authToken`, `active_loginid`, `callback_token`; cookies `logged_state`, `client_information`. **Tokens are readable by any script on the page** (no httpOnly/backend session).
- **Guards:** `AuthWrapper` → `Layout` OIDC gate (currency-aware `?account=`), currency validation, invalid-token handling (`globalObserver.emit('InvalidToken')`), `clearAuthData()`.
- **Account switching:** `components/layout/header/account-switcher.tsx`, wallet variants, demo/real/EU lists.
- **Self-exclusion:** store exists (`self-exclusion-store.ts`) but `api_base.getSelfExclusion()` is stubbed (`// TODO: fix self exclusion`) — **incomplete**.

### 4.2 Trading
- **Blockly block set** (`src/external/bot-skeleton/scratch/blocks/`): Before Purchase (`purchase`, `ask_price`, `payout`), During Purchase (`sell_at_market`, `check_sell`, `sell_price`), After Purchase (`check_result`, `read_details`, `trade_again`), Tick Analysis (`last_digit`, `lastDigitList`, `check_direction`, `ohlc`, `stat`), Indicators (SMA/EMA/RSI/MACD/BB + variants), Advanced (functions, loops, lists, variables), plus Math/Text/Logic/Misc and Notify blocks.
- **Execution engine** (`services/tradeEngine/`): `Proposal`, `Purchase`, `Sell`, `OpenContract`, `Balance`, `Total`, `Ticks`; interpreted by `@deriv/js-interpreter`; `state/` reducers track contract stages.
- **Quick strategies** (7): Martingale, Reverse Martingale, D'Alembert, Reverse D'Alembert, Oscar's Grind, 1-3-2-6, plus index.
- **UI:** run/stop panel, contract cards, sell button, summary, transactions, journal, stop-bot dialogs, profit/loss thresholds, block-delete undo, workspace-change protection while running.
- **Risk gates:** EU / multipliers-only / options-blocked / bot-restricted country checks (`layout/header/utils.ts`, `client-store.ts`).

---

## 5. Market feeds, charts, indicators, trading tools

| Area | Implementation | Status |
|---|---|---|
| Symbols / markets | `active-symbols.js`, `active_symbols: 'brief'` | Working |
| Trading times | `trading-times.js` | Working |
| Contracts / payouts | `contracts-for.js` | Working |
| Ticks & candles | `ticks_service.js` (1000-bar history + live stream) | Working |
| Charts | `@deriv/deriv-charts` SmartChart, `chart-api.js`, `pages/chart/*`, chart modal, toolbar widgets (chart type, granularity, symbol) | Working |
| TradingView | `components/trading-view-chart` modal | Working |
| Digit stats | `showLastDigitStats` on SmartChart (off by default on main tab) | Working |
| Indicators | 5 implementations: `simple-moving-average`, `exponential-moving-average`, `relative-strength-index`, `macd`, `bollinger-bands` (`src/external/indicators/`) | Working |
| Bot templates | 12 XML bots in `public/bots/` + copies in `attached_assets/` | Working |
| Journal / audit trail | `journal-store`, `components/journal` | Working |
| Google Drive | `google-drive-store.ts` (needs `GD_*` env vars) | Incomplete — no credentials configured |
| PWA / offline | `sw.js`, `offline.html`, offline detection hooks | Partially working (SW disabled on Firefox/Safari by design) |

---

## 6. Application structure and page connections

```
index.html → src/main.tsx
  └ AuthWrapper (reads OIDC params, stores tokens)  ← src/app/AuthWrapper.tsx
      └ App (router + i18n + StoreProvider + CoreStoreProvider)  ← src/app/App.tsx
          └ Layout (header / body / footer, OIDC gate)  ← src/components/layout
              └ Outlet
                  └ AppRoot (waits for TMB + api_base.init)  ← src/app/app-root.tsx
                      └ AppContent (sockets, active symbols, modals, trackers)  ← src/app/app-content.jsx
                          ├ Main (6 tabs) ← src/pages/main
                          │   ├ Dashboard / BotBuilder / Chart / Tutorials / FreeBots / AnalysisTool
                          │   └ RunPanel, ChartModal, TradingViewModal, Dialog
                          └ BotBuilder (Blockly workspace, load/save modals, quick strategy)
```

Layering is consistent: pages → stores → `external/bot-skeleton` services → `api_base` → WebSocket. `components/shared` and `components/shared_ui` are the shared primitives.

---

## 7. Findings: working, incomplete, broken

### F1 — Working
- Production build, dev server, 43 unit tests, routing shell, tab shell, Blockly builder, quick strategies, tutorials, free-bots catalogue, endpoint page, chart wiring, MobX stores, i18n plumbing, PWA assets, error boundaries and modals.
- All 12 free-bot XML file names match their assets exactly.

### F2 — Login redirect goes to a non-existent path — **HIGH**
`src/pages/callback/callback-page.tsx:106`
`window.location.replace(window.location.origin + '/bot/?account=' + ...)`
This app is served at `/`, not `/bot/`. After a successful OIDC login the user lands on a 404. Mandatory fix before any real login test.

### F3 — React hook called inside an async callback — **HIGH**
`src/pages/callback/callback-page.tsx:84` — `const { is_tmb_enabled } = useTMB();` runs inside `onSignInSuccess` (an event callback, not render). This is an invalid hook call and will throw when an `InvalidToken` response occurs during callback.

### F4 — Wrong value stored for `callback_token` — **LOW**
`src/pages/callback/callback-page.tsx:87` — `authorize.toString()` stores `"[object Object]"`. The key is not read anywhere else, so impact is cosmetic/confusing.

### F5 — Type checking is effectively disabled — **HIGH (maintainability)**
`npx tsc --noEmit` → **684 errors** (253 × TS2339, 122 × TS2322, 65 × TS7006, 32 × TS2307, …).
Root causes:
- **Case-mismatched imports** that only work on case-insensitive file systems / after Babel strips type-only imports: `'Types'` (folder is `src/types`), `'Stores/run-panel-store'`, `'Stores/toolbar-store'`, `'@/Types'` (`src/hooks/useStore.tsx:4`, `src/pages/bot-builder/bot-builder.tsx:8`, `src/stores/*`).
- **Missing packages:** `@deriv/stores` (type import everywhere), `@deriv/api`.
- **Missing modules:** `../types/common.types`, `../data-table/table-row`, `@/components/shared/src/utils/contract/contract-types`, `@/external/bot-skeleton/scratch/xml/main.xml`.
- Temp files under `src/utils/tmp/` (`goog-helper.ts`, `dummy.tsx`, `errors.ts`) add errors.

The production build passes because Rspack/Babel never type-checks. CI has no `tsc` step, so this debt grows silently.

### F6 — Environment variables are undocumented and missing — **HIGH (deployability)**
`rsbuild.config.ts` injects 17 env vars (`TRANSLATIONS_CDN_URL`, `R2_PROJECT_NAME`, `CROWDIN_BRANCH_NAME`, `TRACKJS_TOKEN`, `DATADOG_*`, `RUDDERSTACK_KEY`, `GROWTHBOOK_*`, `GD_*`, …). There is **no `.env`, no `.env.example`, no README section**. Runtime evidence: the app requests
`/undefined/undefined/undefined/translations/en.json`.
Consequence: no translations, no analytics/GrowthBook, Google Drive save fails, Datadog/TrackJS silent.

### F7 — Hard-wired to Deriv-owned infrastructure and branding — **HIGH (blocker for DAVIES TRADING HUB)**
- App IDs `36300 / 29934 / 65555-65557` belong to Deriv and are restricted to Deriv-owned origins (`domain_app_ids` in `components/shared/utils/config/config.ts`).
- OAuth hosts are fixed to `oauth.deriv.com / .me / .be` (`useTMB.ts`, `config.ts`, `auth-utils.ts`, `useOauth2.ts`, `layout/index.tsx`).
- WebSocket URL appends `&brand=deriv` (`appId.js:10`).
- `website_name = 'Deriv'`, `website_domain = 'app.deriv.com'` (`utils/site-config.ts`).
- LiveChat license `12049137`, Survicate workspace id, Intercom, Datadog and RudderStack keys are baked in.
- **522 of 1,158 source files mention "Deriv"; >100 UI strings say "Deriv Bot".**
A new white-label app id + OAuth client from Deriv (or the intended broker) must be obtained, and the brand parameter must be set correctly. The current code cannot authenticate on a `daviestradinghub`-style domain.

### F8 — TMB/session calls are cross-origin and fail off-Deriv domains — **MEDIUM**
Observed in the browser console: `Fetch to https://oauth.deriv.com/oauth2/sessions/active ... blocked by CORS policy`. Expected on a non-Deriv origin. The fallback works but adds ~2.5 s to first paint (`useTMB` safety timeout).

### F9 — Two sources of truth for Free Bots and Analysis Tool — **LOW**
Both exist as routes (`/free-bots`, `/analysis-tool`) **and** as tabs. The route versions render outside the tab shell (no dashboard, no run panel). Behaviour differs between the two entry points.

### F10 — Live Deriv socket unreachable in this sandbox — **ENVIRONMENT**
`new WebSocket('wss://blue.derivws.com/...')` fails here; the body remains on the loading spinner. Not a code defect, but it means **no live price, chart, login or trading path was verified in this environment**. This must be re-tested on a network that permits Deriv sockets.

### F11 — Undeclared dependency `immutable` — **MEDIUM**
Used by the tick service and the observer; absent from `package.json`. A clean `npm install` on another machine can leave the bot engine broken.

### F12 — Dead / temporary code — **LOW**
`src/utils/tmp/*`, `webpack` scripts pointing to a missing `webpack.config.js`, `pages/dashboard/index.tsx` (7-line placeholder that is not imported), duplicated `data-list` trees, commented-out `PWAInstallModalTest`.

### F13 — Misc correctness issues — **LOW**
- `useStore.tsx:56` `mockStore()` passes 2 arguments to `RootStore` (constructor takes 1) — test helper only.
- `chart.tsx` uses `chart_api.api.forgetAll('ticks')` in an unmount effect without a null guard.
- `api_base.clearSubscriptions()` iterates timeout keys as indexes (`forEach((_, i) => clearTimeout(i))`) — the timeouts are never cleared.
- Self-exclusion is a stub.
- `Footer`/`Header` reference a WhatsApp link and Deriv help centre — brand-out links.

---

## 8. What this means for DAVIES TRADING HUB

Nothing in the current architecture blocks a rebrand: it is a self-contained SPA whose only external dependency is the Deriv API. The work splits into four independent streams (for approval, not started):

1. **Blocking, external:** obtain a DAVIES-owned Deriv app id / OAuth client (or the broker's equivalent) and confirm the allowed origins. Without it, login and trading cannot work on your domain.
2. **Blocking, small code fixes:** F2 (callback redirect), F3 (invalid hook), F6 (env file + docs).
3. **Brand layer:** design tokens, logo, colours, copy (>100 "Deriv Bot" strings), `site-config.ts`, manifest, PWA icons, tutorial media, footer out-links, LiveChat/Survicate/Datadog identities.
4. **Quality layer:** fix `tsc` (F5), declare `immutable` (F11), remove dead code (F12), then live-test on a socket-permitting network (F10).

**Preserved as-is:** pages, routing, components, trading logic and API integrations. No file was changed, added to `src/`, or removed. The only new file is this report.

---

*Audit produced with the application at commit `22f207c` (single-commit history).*
