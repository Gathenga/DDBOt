# DAVIES TRADING HUB — Implementation Status

Last updated: Phase 5 complete. Phase 2 (OAuth) is postponed to the final phase.

This file is a working record. It lists only work that was implemented.
Items are marked **verified** only when they were seen working in a browser.

---

## 1. Environment

| Need | Status |
| --- | --- |
| Clone of Deriv DBot (`Gathenga/DDBOt`) | In place, original engine kept |
| Node | v24 in this environment. `package.json` asks for 20.x |
| Install | `npm ci` |
| Dev server | `npx rsbuild dev --port 3000` |
| Production build | `npx rsbuild build` (writes `dist/`) |
| Tests | `npx jest` |
| Type check | `npx tsc --noEmit` (does not block the build) |

### Environment variables

Copy these into your environment (or `.env` if your host loads one):

```
DERIV_APP_ID=            # your registered Deriv OAuth / API app id. Empty = use the built-in id
TRANSLATIONS_CDN_URL=    # optional, translation hosting
R2_PROJECT_NAME=         # optional
CROWDIN_BRANCH_NAME=     # optional
```

`DERIV_APP_ID` is new. When it is empty, the app uses the existing Deriv app ids, so
nothing breaks. When it is set, it is used for the WebSocket connection.

---

## 2. Phase status

### Phase 0 — Preservation and backup (done)

- `AUDIT.md`: full technical audit of the cloned project.
- `NAVIGATION-AUDIT.md`: route and tab inventory, causes, smallest safe fixes.
- Git checkpoint `969d5fb` before platform work.
- Build and tests were recorded before changes: build PASS, tests PASS 43/43,
  type check FAIL with 684 errors (pre-existing).

### Phase 1 — Restore core application (done, verified in browser)

Changes kept the original components, stores, Blockly and API layer.

1. **Loading timeout, both paths** (`src/app/app-content.jsx`)
   - A 10 second watchdog now starts on mount, so it also covers the case where the
     Deriv socket never opens.
   - The same watchdog runs inside `changeActiveSymbolLoadingState()`, which serves the
     logged-out and the logged-in paths.
   - A timeout or an API error opens the app shell. It does **not** set
     `common.setSocketOpened(true)`, so it is not reported as a live connection.
   - A status banner shows: connecting, timeout, error, lost connection, or offline.

2. **Free Bots null store** (`src/pages/free-bots/index.tsx`)
   - The store can be `null` on the first render. The page now reads `store?.dashboard`
     and loads the bot when the store is ready.

3. **Loading error state**
   - `is_eu_error_loading` starts `false`, so the loader always shows text.
   - The blank loader message is gone.

4. **`isTmbEnabled()` misuse**
   - `header.tsx`: the Promise result is now stored in React state, resolved once per mount.
   - `use-mobile-menu-config.tsx` and `auth-loading-wrapper/index.tsx`: they read the hook
     boolean state instead of calling the Promise during render.
   - No new Firebase request per render. Authentication code is unchanged.

5. **Hash and tab navigation** (`src/pages/main/main.tsx`)
   - Listens to `hashchange` and to the router hash.
   - Browser Back and Forward move between tabs.
   - An empty hash means Dashboard.
   - No duplicate history entries when the URL is already correct.

**Browser checks (this environment):**

| Check | Result |
| --- | --- |
| App leaves the loader and shows the shell without Deriv | Yes, after the timeout |
| Six tabs visible: Dashboard, Bot Builder, Charts, Tutorials, Free Bots, Analysis Tool | Yes |
| Dashboard renders | Yes |
| Bot Builder renders and Blockly workspace exists | Yes |
| Charts opens | Yes. It shows "Retrieving Market Symbols..." because Deriv is blocked here |
| Tutorials opens | Yes |
| Free Bots opens, no crash, 12 bot cards | Yes |
| Analysis Tool opens | Yes, iframe loads |
| Tab switch does not restart the app | Yes |
| Back and Forward switch tabs | Yes |
| Usable when Deriv is unavailable | Yes, limited mode banner shown |

**Not verified:** live Deriv connection, market data, trading, and reconnection after the
network returns. Deriv WebSocket is blocked from this sandbox (`blue.derivws.com`
returns 520), so these need a normal network and an authorized account.

### Phase 2 — Account and authentication (postponed)

> The owner postponed the custom OAuth work to the final development phase.

- `DERIV_APP_ID` environment variable added (`rsbuild.config.ts`,
  `src/components/shared/utils/config/config.ts`). Fallback to the current ids.
- Not done: full OAuth Authorization Code + PKCE flow, token exchange on a backend,
  account switching, balance display, five-currency display conversion.

Blocker: the owner must register a Deriv OAuth application and supply the client id and
the exact redirect URI. The current repo has no backend, so the code exchange step needs
a small server or a serverless function. Nothing secret can live in the browser.

### Phase 3 — Design system and theme engine (done, verified in browser)

One central appearance module owns all theme state. It layers on top of the existing
DBot CSS variables, so no page or component styles were removed.

**Files created**

| File | Purpose |
| --- | --- |
| `src/appearance/appearance-store.ts` | Settings type, defaults, validation, localStorage save/load, DOM apply, subscribe |
| `src/appearance/use-appearance.ts` | React hook (`useSyncExternalStore`) with set/reset actions |
| `src/appearance/appearance-background.tsx` | CSS-only ambient background layers |
| `src/appearance/appearance-panel.tsx` | Appearance settings panel |
| `src/appearance/appearance.scss` | Theme tokens, glass surfaces, navigation accents, panel and responsive styles |
| `src/appearance/__tests__/appearance-store.spec.ts` | 8 tests: defaults, bad data, glow range, apply, persistence, reset |

**Files modified**

| File | Change |
| --- | --- |
| `src/app/App.tsx` | Renders the background layer and the appearance panel around the router |
| `src/hooks/useThemeSwitcher.tsx` | Existing footer/mobile theme toggle now uses the new store |
| `src/components/layout/main-body/index.tsx` | Removed the old body-class effect; the engine owns it now |
| `jest.config.ts` | Added the `@/appearance` module alias for tests |
| `index.html` | Unchanged; old `theme--light` body class still supported |

**Themes**

1. **Dark** — black and charcoal, light text, blue highlights.
2. **Light** — white and silver, dark text, financial-dashboard look.
3. **Glass Neon** — futuristic dark base, translucent glass panels, neon edges.
4. **Full Glass** — layered translucent glass with a soft violet and blue backdrop.

All four work with both interfaces. Dark and Light reuse the existing DBot variables.
Glass Neon and Full Glass add a scoped variable set on the body.

**Settings (all saved in this browser)**

- Theme: four choices, applied instantly.
- Interface: Normal or Glass, independent of the theme colour.
- Animated background: on or off.
- Navigation accent: neon blue, cyan, purple, emerald, gold, red.
- Ambient glow: 0 to 100%.
- Restore defaults.

The panel uses the `davies-appearance` key. It does not touch trading settings,
account data or login data. The old `theme` key is kept in step for older code.

**Where the design system is applied**

- Header, footer and all six tabs.
- Dashboard, Bot Builder frame, Charts frame, Tutorials, Free Bots, Analysis Tool.
- Endpoint page, auth loading and error screens (they use the same body theme).
- Dialogs, drawers, account switcher, quick strategy and run panel surfaces in glass modes.

**Browser checks (this environment, 12 Dec 2026)**

| Check | Result |
| --- | --- |
| Panel opens from the gear button | Yes |
| Dark, Light, Glass Neon, Full Glass switch at once | Yes |
| Normal / Glass interface switch | Yes |
| Navigation accent changes navigation only | Yes (body variables unchanged) |
| Glow slider changes `--nav-glow` | Yes, 60% to 20% and 50% |
| Settings saved and still applied after reload | Yes |
| Free Bots page: 12 cards, glass card style | Yes |
| Tutorials page renders with theme | Yes |
| Desktop 1280px: no horizontal overflow | Yes |
| Mobile 390px: no horizontal overflow, panel fits | Yes (panel 390px wide, bottom sheet) |
| Reduced-motion setting stops background animation | Yes (`animation-name: none`) |
| Build and tests | Build PASS, jest 51/51 PASS |

**Outstanding issues**

- The Analysis Tool is a third-party iframe. Its own page keeps its own colours; only the
  frame around it follows the theme.
- The Charts widget is third-party and cannot be re-coloured from this app.
- Backdrop blur depends on the browser. Where it is not supported, panels fall back to a
  solid translucent colour.
- The 684 old TypeScript errors are unchanged. The new appearance files add none.
- Deriv WebSocket is still blocked here, so no live data was shown in any screenshot.

**Git checkpoint:** `phase-3-start` tag on `c95e1a4` (before the work). Phase 3 is
committed on top of it.

### Phase 4 — Dashboard command centre and platform navigation (done, verified in browser)

**Files created**

| File | Purpose |
| --- | --- |
| `src/pages/dashboard/command-centre/index.tsx` | Command centre, widget grid, layout controls and actions |
| `src/pages/dashboard/command-centre/command-centre-widgets.tsx` | The nine dashboard widgets |
| `src/pages/dashboard/command-centre/use-command-centre-data.ts` | Ticks, markets, favourites, exchange rates, balance history, session events, trades |
| `src/pages/dashboard/command-centre/command-centre-utils.ts` | Statistics, date ranges, drawdown, conversion, chart data, freshness |
| `src/pages/dashboard/command-centre/command-centre-layout.ts` | Widget order, hidden widgets, spacing, saved layout |
| `src/pages/dashboard/command-centre/command-centre.scss` | Dashboard styles for all themes and screen sizes |
| `src/pages/dashboard/command-centre/__tests__/command-centre-utils.spec.ts` | 13 tests for the calculations and the saved layout |
| `src/components/layout/platform-nav/platform-nav.tsx` | Grouped platform navigation, collapse and mobile drawer |
| `src/components/layout/platform-nav/platform-nav.scss` | Navigation styles and glass support |

**Files modified**

| File | Change |
| --- | --- |
| `src/pages/dashboard/dashboard.tsx` | Command centre added above the existing bot workspace |
| `src/pages/dashboard/dashboard.scss` | Scroll area and workspace layout for the new dashboard |
| `src/components/layout/index.tsx` | Navigation rail placed beside the page body |
| `src/components/layout/layout.scss` | Flex layout for the rail and the page |
| `src/appearance/appearance-panel.tsx` | Opens when the dashboard or navigation asks for it |
| `src/appearance/appearance.scss` | Hides the inactive Blockly workspace in glass modes |

**Dashboard widgets**

1. Account overview: balance, currency, account type, connected account, connection status,
session and today profit/loss, account status, residence, display currency selector.
2. Trading performance: total, wins, losses, win rate, net, gross profit, gross loss,
largest win, largest loss, maximum session drawdown.
3. Live market centre: 16 standard Deriv synthetic and derived markets, live prices from
real tick subscriptions, movement, status, search, favourites and quick use.
4. Performance charts: balance history, profit/loss curve, daily performance, win/loss
distribution, trading activity, with Today, 7 days, 30 days and All filters.
5. Bot activity: real bot state, stage, open, stop, saved bots and open bot.
6. Recent trading activity: time, market, contract, stake, payout, profit/loss, result,
plus a link to Deriv reports.
7. Quick access: 6 working shortcuts and 8 planned tools marked "Coming soon".
8. Market intelligence: available markets, markets receiving ticks, last tick, freshness,
connection health.
9. Recent system activity: observed connection and bot changes plus journal messages.

**Data rules kept**

- No simulated trades, balances or prices.
- Empty values show a dash and a reason, never a made-up number.
- Session statistics are labelled as session statistics from bot trades on this device.
- Full account history is not invented. The page links to the real Deriv reports.
- Currency conversion is marked as an estimate and never touches the balance or stake.
- KES, EUR and USD rates come from the Frankfurter API. BTC comes from the Coinbase spot
  price. USDT uses the USD rate and is marked as an estimate. With no network, the page
  says that no rate is available.

**Navigation changes**

- Groups: Trading, Intelligence, Performance, Resources.
- Built pages only: Dashboard, Bot Builder, Trading Bots, Analysis Tool, Charts, Tutorials,
  Settings.
- Active page highlight, icon plus label, native tooltips when collapsed, keyboard focus.
- Desktop rail collapses from 20.5rem to 6rem and remembers the choice.
- Phones use a round "Sections" button that opens a drawer with the same groups.
- The existing tabs and header menu are still there; nothing was removed.

**Dashboard customisation**

- Move any widget up or down.
- Hide or show any widget.
- Comfortable or compact spacing.
- Restore the default layout.
- Saved under `davies-dashboard-layout`; it stays after a reload.

**Browser checks (this environment, 12 Dec 2026)**

| Check | Result |
| --- | --- |
| Command centre renders on the Dashboard | Yes, 9 widgets |
| Dashboard also renders when Deriv is disconnected | Yes, with clear empty states |
| Navigation: 4 groups, 7 items | Yes |
| Navigation switches page and active highlight follows | Yes (Trading Bots, Charts, Dashboard) |
| Desktop rail collapse to 6rem and remember | Yes |
| Mobile drawer opens, closes and navigates | Yes |
| Hide a widget and compact spacing | Yes: 8 widgets, saved |
| Restore default layout | Yes: 9 widgets |
| Layout and market favourites survive reload | Yes |
| Market search | Yes: “volatility 100” gives 2 real markets |
| Favourite a market | Yes: saved `1HZ100V` |
| Quick access: 6 live, 8 marked coming soon | Yes |
| Charts shortcut | Yes, opens Charts |
| TradingView shortcut | Yes, panel opens on desktop |
| Import XML shortcut | Yes, opens the Load strategy dialog |
| Settings shortcut opens the appearance panel | Yes |
| Currency selector: select and remember KES | Yes |
| Themes: Light, Dark, Glass Neon, Full Glass | Yes, dashboard cards follow every theme |
| Theme and layout after reload | Yes |
| No horizontal overflow: 1440, 960 and 390 px | Yes |
| Build and tests | Build PASS, jest 64/64 PASS |

**Awaiting a real Deriv connection**

These paths are wired to real APIs but could not be seen working here, because the Deriv
WebSocket is blocked in this sandbox:

- Account balance and account details for a signed-in user.
- Live prices and tick updates in the market watchlist and market intelligence.
- Real session profit/loss, chart values and transaction rows.
- Bot start and stop actions.
- Currency conversion values, because the rate services were not reachable here.

The code removes its tick subscriptions when the dashboard closes. It subscribes to at
most 10 markets.

**Outstanding issues**

- Pause and resume do not exist in the current bot engine, so those buttons stay disabled
  with a clear explanation.
- The Analysis Tool and Charts are third-party frames; only their frame follows the theme.
- The 684 old TypeScript errors are unchanged. The new files add none.

**Git checkpoint:** tag `phase-4-start` on `91e8c6f` (the Phase 3 commit).

### Phase 5 — Advanced Bot Builder and XML bot management (done, verified in browser)

**Files created**

| File | Purpose |
| --- | --- |
| `src/pages/bot-builder/xml-import/xml-validator.ts` | File checks: size, XML, root, blocks, unsupported blocks, contract types, safety |
| `src/pages/bot-builder/xml-import/xml-import-modal.tsx` | Upload, drop zone, preview and import actions |
| `src/pages/bot-builder/xml-import/xml-import-modal.scss` | Import dialog styles for all themes and phones |
| `src/pages/bot-builder/xml-import/__tests__/xml-validator.spec.ts` | 9 tests for valid, invalid and unsafe files |
| `src/pages/bot-builder/my-bots/bot-library.ts` | Per-account bot library: save, rename, copy, delete, favourite, seed, export name |
| `src/pages/bot-builder/my-bots/my-bots-modal.tsx` | My Bots library dialog |
| `src/pages/bot-builder/my-bots/my-bots-modal.scss` | Library cards and controls for all themes and phones |
| `src/pages/bot-builder/my-bots/__tests__/bot-library.spec.ts` | 8 tests for the library storage |
| `src/pages/bot-builder/blockly-access.ts` | Small typed access point for the global Blockly instance |

**Files modified**

| File | Change |
| --- | --- |
| `src/pages/bot-builder/toolbar/workspace-group.tsx` | My bots, Import XML, Clear and Full screen actions |
| `src/pages/bot-builder/toolbar/toolbar.scss` | Compact desktop spacing, action chips, phone layout |
| `src/pages/bot-builder/workspace-wrapper.tsx` | Loading state and read-only bot status bar |
| `src/pages/bot-builder/workspace.scss` | Full screen mode, status bar, loading state |

**XML import**

- Upload button, desktop drag and drop, and phone file selection.
- File limit is 2 MB. Empty files are refused.
- The file is parsed on the device. DOCTYPE, ENTITY and `script` content are refused.
- The preview shows file name, size, bot name, block count, top-level blocks, contract
  types, supported blocks, unsupported blocks and a clear status.
- An unsupported block blocks the import. The block names are listed. No block is
  silently removed.
- The import runs through the existing Deriv `load` service, so the existing converter
  and the real Blockly workspace are used. The bot does not start.
- Errors stay in the dialog. The workspace is not changed when a load fails.

**My Bots**

- Save the current workspace as a bot.
- Rename, edit the description, change the category, duplicate, delete, favourite and
  export XML.
- Open loads the real XML into Blockly and switches to Bot Builder. It does not start.
- Search, category filter, sort by modified/created/name, and a favourites filter.
- The library is saved in the browser under `davies-bot-library:<account or guest>`.
  Different accounts have separate libraries.
- On first use, existing DBot saved bots are copied into the library once.

**Bot Builder additions**

- Clear workspace with a confirmation dialog. A running bot is not affected.
- Full screen mode from the toolbar; Escape or the button returns.
- A status bar shows bot stopped/running, the loaded bot name and the connection.
- Loading state while Blockly starts.
- The existing toolbox, search, zoom, undo, redo, reset, sort, save and import are kept.

**Browser checks (this environment, 13 Dec 2026)**

| Check | Result |
| --- | --- |
| Save the current workspace to My Bots | Yes, one card, saved under `davies-bot-library:guest` |
| Rename a bot | Yes |
| Duplicate a bot | Yes, “Renamed bot copy” |
| Favourite a bot | Yes, star active after reload |
| Delete a bot | Yes, with a confirm step |
| Export XML | Yes, download `Renamed-bot-copy.xml` |
| Reload the page | Yes, both bots and the favourite stay |
| Open a saved bot | Yes, 17 blocks loaded, dialog closed, status shows “Renamed bot” |
| Import a valid XML file | Yes, preview showed 1.6 KB, 9 blocks, 3 top-level, Rise/Fall |
| Load the imported blocks | Yes, all 9 block types loaded |
| Keep block connections | Yes, purchase and trade again stayed in their stacks |
| Reject an incompatible file | Yes, unknown block listed, import button disabled |
| Reject an invalid file | Yes, “The file is not valid XML.” |
| Clear the workspace | Yes, dialog, then 0 blocks |
| Reset to the default strategy | Yes, 17 blocks |
| Full screen | Yes, builder filled 1440×900; Escape and the button exit |
| Phone file selection | Yes, 390 px import dialog showed the preview |
| Phone My Bots dialog | Yes, one card, fits and scrolls |
| Glass theme | Yes, toolbar, status and both dialogs follow the theme |
| Horizontal overflow | None at 1440, 960 and 390 px |
| Build and tests | Build PASS, jest 81/81 PASS |

**Not verified**

- Start and stop against the real bot engine. The Deriv WebSocket is blocked here, so
  no bot could run. The buttons are the existing engine controls and were not changed.
- Live market, stake and contract options inside imported bots.
- Dark, Light and Full Glass were not each opened on the Bot Builder in this phase.
  The dialogs and the workspace use the Phase 3 theme variables; Glass Neon was opened.

**Outstanding issues**

- Bot versions (restore an older save) are not implemented. Each save replaces the bot.
- The phone toolbar is a narrow vertical strip, because that is the existing mobile
  layout. The new buttons are shortened to “Bots” and “XML” there.
- The import preview does not show a block-by-block diagram. It shows counts and names.
- The 683 old TypeScript errors are unchanged. The new files add none.

**Git checkpoint:** tag `phase-5-start` on `48e44bc` (the Phase 4 commit).

### Phase 6 — Advanced Deriv TradingView charts (done, partly verified)

**Audit result**

- The existing Charts page uses `@deriv/deriv-charts` (Deriv SmartCharts). It is the
  chart library that this project already ships and licenses through Deriv.
- SmartCharts is built on the TradingView Charting Library. The project does not bundle
  the raw TradingView library and has no TradingView licence of its own.
- The existing `trading-view-chart` component is an iframe of `charts.deriv.com`. It is a
  Deriv-hosted chart, not the full Charting Library. It was kept and was not changed.
- The full TradingView Charting Library is **not** embedded. A future licensed upgrade is
  possible, because the page keeps the chart behind one wrapper component.
- The existing Deriv WebSocket service (`chart_api`, `api_base`) and the existing
  `chart_store` are reused. No second trading engine or market feed was added.

**Files created**

| File | Purpose |
| --- | --- |
| `src/pages/chart/chart-centre/index.tsx` | Charts workspace: toolbar, market panel, chart, info panel, full screen |
| `src/pages/chart/chart-centre/chart-markets-panel.tsx` | Search, category filter, favourites and market selection |
| `src/pages/chart/chart-centre/chart-info-panel.tsx` | Symbol, market, timeframe, chart type, status and last tick |
| `src/pages/chart/chart-centre/chart-utils.ts` | Market list, search, favourites, timeframes, chart types, status text |
| `src/pages/chart/chart-centre/chart-centre.scss` | Layout for desktop, tablet and phone, all four themes |
| `src/pages/chart/chart-centre/__tests__/chart-utils.spec.ts` | 9 tests for search, favourites, timeframes, chart types and states |

**Files modified**

| File | Change |
| --- | --- |
| `src/pages/main/main.tsx` | The Charts tab now loads the new Charts workspace |
| `src/pages/chart/chart.tsx` | Theme follows the appearance store; debug log removed |
| `src/stores/chart-store.ts` | The `na` placeholder is replaced by a real market when possible |
| `src/pages/dashboard/command-centre/command-centre-widgets.tsx` | Each market row has a Chart action |
| `src/pages/dashboard/command-centre/index.tsx` | The Chart action opens Charts with that market selected |
| `src/pages/dashboard/command-centre/command-centre.scss` | Row action spacing |

**Charts workspace**

- Market panel with search, category filter, favourites filter, open/closed dots and a
  favourite star. Favourites are saved per account under
  `davies-chart-favourites:<account or guest>`.
- Timeframes: 1m, 5m, 15m, 1h, 4h and 1d. These values are supported by Deriv candles.
- Chart types: Candles, Line and Area. All three use the SmartCharts chart type values.
- Reset returns to Candles and 1m. Full screen uses the whole workspace and Escape exits.
- The chart is the existing SmartChart component. Zoom, crosshair, price scale, drawing
  tools, settings and the TradingView studies menu come from that library.
- Indicators: the fx control in the chart toolbar opens the library's study list (moving
  averages, RSI, MACD, Bollinger Bands and others). The page shows this as a hint and
  does not add a second, fake indicator menu. Volume studies are only offered by the
  library where the feed provides volume; the page does not invent volume data.
- Market information shows the symbol, market, category, timeframe, chart type, open or
  closed state, connection state and one last tick. The last tick is fetched once when
  the market changes, not as a second stream. It is labelled as not live.
- Disconnected, empty market list, loading, empty tick and closed-market states are
  written in plain words. No price or candle is invented when the socket is down.
- The chart does not remount when the market changes; `chart_store` drives it. Existing
  subscriptions are still cleared by the original chart code on unmount.
- Dashboard market rows now have a Chart action. It sets the chart market and opens the
  Charts tab. The Quick Access Charts shortcut already opens the same tab.

**Browser checks (this environment, 14 Dec 2026)**

| Check | Result |
| --- | --- |
| Charts page opens from the tab and from `#chart` | Yes |
| Market list, search, categories and favourites | Unit tested; the live list stayed empty because the WebSocket is blocked |
| Timeframe change (15m) | Yes, button active and information panel shows 15m |
| Chart type control | Yes, the active button changes and is saved in `chart_store` |
| Reset | Yes, returns the controls to Candles and 1m |
| Full screen | Yes, fills the workspace; the button and Escape exit |
| Disconnected state | Yes, clear banner, no prices, no candles, no fake market list |
| Light theme | Yes, full page follows the theme |
| Glass Neon and Full Glass | Yes, the page frame and panels follow both themes |
| Desktop 1440 px | Yes, no horizontal overflow |
| Tablet 960 px | Yes, no horizontal overflow |
| Phone 390 px | Yes, no page overflow; the Markets button opens the drawer |
| Console errors | Only the known `wss://blue.derivws.com` HTTP 520 failures |
| Build | PASS |
| New tests | 9/9 PASS |

**Not verified**

- A live chart (candles, ticks, crosshair, price scale, indicators) could not be checked.
  `wss://blue.derivws.com` returns HTTP 520 in this environment, so SmartCharts stays in
  its “Retrieving Market Symbols...” state. No real Deriv data reached the page.
- Market selection, favourites and search were not clicked in the browser because the
  market list is empty offline. Their logic is covered by the 9 unit tests.
- The library's study list, drawing tools and chart settings were not opened, because
  they need the same live connection.

**Outstanding issues**

- Volume studies depend on what Deriv sends. The library controls them, not this page.
- The chart canvas has two modes, dark and light. Glass themes use the dark canvas and
  style the frame around it; a glass chart canvas would need a different library.
- A fully licensed TradingView Charting Library is still an optional future upgrade.

**Git checkpoint:** tag `phase-6-start` on `26922ef` (the Phase 5 commit).

### Phase 7 — Advanced trading tools (done, partly verified)

**Added**

- A new Trading Tools tab (index 6, hash `#trading_tools`) with three pages: Bulk Trader,
  Risk Calculator and Manual Trader. The tab is also in the platform navigation.
- The three pages stay mounted, so prepared bulk trades and entered risk values survive a
  page switch.
- All three pages use the existing `api_base` WebSocket, `client` store and active-symbol
  list. No second feed, no new subscription and no invented data.

**Files created**

| File | Purpose |
| --- | --- |
| `src/pages/trading-tools/index.tsx` | Tab shell, sub-navigation, safety note |
| `src/pages/trading-tools/trading-tools-utils.ts` | Contract types, validation, bulk helpers, risk maths, purchase guard |
| `src/pages/trading-tools/trading-api.ts` | Real Deriv proposal request and purchase call |
| `src/pages/trading-tools/use-trading-session.ts` | Connection, account, balance and market list from the existing stores |
| `src/pages/trading-tools/use-contract-status.ts` | Contract updates from the existing `proposal_open_contract` messages |
| `src/pages/trading-tools/components/market-select.tsx` | Searchable market picker |
| `src/pages/trading-tools/components/trade-controls.tsx` | Contract, stake, duration, prediction, account strip, dialog and status pills |
| `src/pages/trading-tools/bulk-trader/index.tsx` | Multi-trade preparation, quoting, confirmation and sequential purchase |
| `src/pages/trading-tools/risk-calculator/index.tsx` | Risk profiles, stake and loss limits, live payout quote |
| `src/pages/trading-tools/manual-trader/index.tsx` | Single trade quote, confirmation, purchase and contract result |
| `src/pages/trading-tools/trading-tools.scss` | Cards, forms, tables, dialog; four themes; desktop, tablet and phone |
| `src/pages/trading-tools/__tests__/trading-tools-utils.spec.ts` | 39 tests |

**Files modified**

| File | Change |
| --- | --- |
| `src/constants/bot-contents.ts` | `TRADING_TOOLS` tab index and `id-trading-tools` |
| `src/pages/main/main.tsx` | New tab, lazy page load, `#trading_tools` hash |
| `src/components/layout/platform-nav/platform-nav.tsx` | Trading Tools navigation item |
| `src/utils/getActiveTabUrl.ts` | `trading_tools` URL name |
| `DAVIES-TRADING-HUB-IMPLEMENTATION.md` | This report |

**Bulk Trader**

- Up to 20 trade entries. Each entry has a market, contract type, stake, duration, duration
  unit and, for digit contracts, a last-digit prediction.
- Add, duplicate, remove and edit one entry. Every change clears old quotes and old statuses.
- Summary: number of entries, ready entries, total intended stake, estimated maximum
  exposure (the total stake, because each entry is a fixed-stake option), balance and the
  balance after all stakes. The exposure figure is labelled as an estimate.
- Preparation mode only validates: it checks parameters, login, connection and balance and
  shows one error list plus an error list for each entry. It sends nothing.
- Execution mode asks Deriv for a real proposal for every entry, one at a time, then opens a
  confirmation dialog that lists every entry with its ask price and payout, the number of
  trades to send, the intended stake, the total ask price, the total payout and the balance
  after the batch.
- Only the confirm button purchases. Trades are bought one after another. Each entry shows
  its own status: not quoted, working, quoted, quote failed, bought, failed or stopped, with
  the real Deriv error. A bought row also shows its contract id and the live contract state
  (open, won or lost) and profit.
- Stop marks all entries that are not sent yet as stopped. A purchase that is already in
  flight or already bought is not cancelled, and the page says so.
- A purchase guard keyed by entry and quote id blocks a second click and a repeated batch.
  Buttons are disabled while the batch runs.

**Risk Calculator**

- Inputs: balance, amount available, risk percentage, stake method (percentage or fixed),
  desired stake, expected payout, take-profit target and maximum acceptable loss.
- Profiles: Conservative 1%, Moderate 2%, Aggressive 5% and Custom. The presets only set the
  risk percentage. Each says in plain words that it is not a guarantee of safety.
- Results: risk limit (balance × risk %), suggested stake, risk amount, potential payout,
  potential profit, potential loss, risk-to-reward ratio, the number of consecutive losses
  the limits allow, and account exposure as a percentage of the balance.
- The suggested stake is the smallest of the base stake, the available amount and the
  maximum loss. A limit can only reduce the stake; it never increases it. A warning appears
  when the stake is above the risk limit or a limit reduced it.
- Percentage mode uses the risk limit as the base stake. Fixed mode uses the entered stake.
- The payout field is filled from a real Deriv proposal by the "Get the real payout"
  button, or typed by the user. The result panel says whether the payout is a live quote or
  an estimate. The page states that a calculated stake does not remove trading risk.

**Manual Trader**

- Account, balance and connection are shown first. Then market, contract type, stake,
  duration, duration unit and last-digit prediction when needed.
- "Get a live quote" sends the real proposal request and shows the ask price, payout, spot,
  potential profit and potential loss from Deriv. Any change to the details removes the
  quote, so a purchase always uses a fresh quote.
- "Buy this contract" opens a confirmation dialog with the market, contract type, stake,
  payout, duration and potential loss. Only the confirm button purchases, once per quote id.
- The result card shows the bought price, payout, entry spot, current or exit spot and the
  profit from Deriv's contract updates.

**Safety behaviour**

- No price, payout, balance or result is invented. All numbers come from the stores or from
  a Deriv response.
- No trade is sent without a visible confirmation that lists the trade details.
- Nothing buys on a field change, and the app never raises a stake or turns on martingale.
- Rejected proposals and failed purchases show the real Deriv message. One failed trade does
  not mark the other trades as successful.
- A disconnected or logged-out state blocks quotes and purchases and explains why.

**Browser checks (this environment, 14 Dec 2026)**

| Check | Result |
| --- | --- |
| Trading Tools tab opens from the tab bar and from `#trading_tools` | Yes |
| Platform navigation has Trading Tools and opens the tab | Yes |
| Bulk add, duplicate and remove | Yes: 1 → 2 → 3 → 2 entries; totals followed |
| Bulk validation in preparation mode | Yes: entry error "Select a market", batch errors for login and connection |
| Risk calculation with balance 1000, available 500, 2%, payout 190, max loss 40 | Yes: stake 20, budget 20, profit 170, loss 20, ratio 1 : 8.5, 2 losses, exposure 2% |
| Risk profile buttons and stake method | Yes, each profile sets its percentage |
| Manual Trades page fields and disabled quote and buy buttons while offline | Yes |
| Dark theme | Yes |
| Light theme | Yes, full page follows the theme |
| Glass Neon theme | Yes, translucent cards with backdrop blur |
| Full Glass theme | Yes |
| Desktop 1440 px | Yes, no horizontal overflow |
| Tablet 960 px | Yes, no horizontal overflow |
| Phone 390 px | Yes, no horizontal overflow; tabs and tiles fit |
| Console errors | Only the known 403s, 503s and `wss://blue.derivws.com` HTTP 520 failures |
| Production build | PASS |
| Tests | 129/129 PASS in 19 suites (39 new) |
| TypeScript | 683 errors, the same count as before Phase 7; no new error |

**Not verified**

- No live quote, purchase, payout, balance or contract result was checked. The Deriv
  WebSocket (`wss://blue.derivws.com`) still returns HTTP 520 here, so the market list is
  empty and no real proposal can be requested.
- The confirmation dialogs were not opened in the browser, because they need a real quote.
  Their guards are unit tested, but their look is not checked.
- Execution, stop, duplicate-submit protection and contract-status updates were not run
  against Deriv. They are coded, and their pure logic is tested, but they are unproven live.
- Market search was not clicked with a real list; it uses the same tested filter as Charts.

**Outstanding limitations**

- Only contract types that need no barrier are offered: Rise/Fall, Even/Odd, Over/Under,
  Matches/Differs and Asian Up/Down. Touch/No Touch, In/Out, multipliers and accumulators
  are not in these tools yet. The Bot Builder still covers them.
- Deriv sets the exact duration limits and barriers. The tools check the basic shape and show
  the server error when Deriv rejects a value.
- A bought contract cannot be sold or cancelled from these pages.
- Bulk execution is sequential. A large batch takes time and each quote can change before
  its purchase.
- The marker "estimated" stays on the exposure figure; only Deriv proposal values are real.

**Git checkpoint:** tag `phase-7-start` on `1a1bc24` (the Phase 6 commit). Phase 8 is not
started.

### Phase 8 — My Trading Journal and session performance (done, partly verified)

**Added**

- A new Journal tab (index 7, hash `#journal`) with the page "My Trading Journal". The tab is
  also in the platform navigation under Performance.
- Sessions, a trade journal, manual entries, filters, analytics, session history and CSV
  export. All records stay in this browser, per account.
- The journal reads the existing Deriv socket and stores. It never trades, never starts a
  bot and opens no second WebSocket.

**Files created**

| File | Purpose |
| --- | --- |
| `src/pages/trading-journal/index.tsx` | Page: overview, active session, filters, analytics, trade history, session history, exports |
| `src/pages/trading-journal/journal-utils.ts` | Types, safe parsing, metrics, sessions, filters, series, CSV, contract merge |
| `src/pages/trading-journal/journal-store.ts` | Browser storage, sessions, purchases, manual entries, notes, delete guards |
| `src/pages/trading-journal/journal-capture.ts` | Bot purchase event, contract update listener, open-contract reconciliation |
| `src/pages/trading-journal/journal-charts.tsx` | Cumulative line, daily bars, win/loss bars, group tables, session bars |
| `src/pages/trading-journal/journal-dialogs.tsx` | Start, end, manual entry, notes and session detail dialogs |
| `src/pages/trading-journal/journal.scss` | Layout, tables, cards, charts and all four themes |
| `src/pages/trading-journal/__tests__/journal-utils.spec.ts` | 37 tests for parsing, sessions, metrics, filters, series and CSV |
| `src/pages/trading-journal/__tests__/journal-store.spec.ts` | 24 tests for session rules, capture, dedupe, isolation and manual entries |

**Files modified**

| File | Change |
| --- | --- |
| `src/constants/bot-contents.ts` | `JOURNAL` tab index and `id-trading-journal` |
| `src/pages/main/main.tsx` | New tab, lazy page load and `#journal` hash |
| `src/components/layout/platform-nav/platform-nav.tsx` | "Trading Journal" navigation item |
| `src/utils/getActiveTabUrl.ts` | `journal` URL name |
| `src/app/App.tsx` | Starts the journal capture once |
| `src/pages/trading-tools/trading-api.ts` | A real purchase is written to the journal; source and account are passed in |
| `src/pages/trading-tools/manual-trader/index.tsx` | Tags purchases as Manual Trader |
| `src/pages/trading-tools/bulk-trader/index.tsx` | Tags purchases as Bulk Trader |
| `src/external/bot-skeleton/services/tradeEngine/trade/Purchase.js` | Sends one local event after a real bot purchase |
| `DAVIES-TRADING-HUB-IMPLEMENTATION.md` | This report |

**Session rules**

- Start Session shows the account, asks for confirmation and records the start time, the
  starting balance, its source and the currency. A balance from Deriv is used only when the
  socket is open and the account is logged in. Otherwise the dialog says the balance is not
  available and offers a typed balance or "I do not know the balance".
- One active session per account. The store refuses a second one for the same account.
- End Session asks for confirmation, records the end time and a closing balance from Deriv,
  a typed value or "unavailable". A completed session stays in the history and cannot be
  reopened or overwritten.
- During a session the page shows the starting balance, the latest known balance, realised
  profit or loss, completed trades, wins and losses, win rate, duration and growth. Open
  contracts are counted as open and never as a win or loss.

**Persistence and account isolation**

- Key: `davies-journal:<loginid>`, or `davies-journal:guest` when no account is logged in.
- Stored object: `{ version: 1, sessions: [], trades: [] }`. The reader drops records with a
  missing id, account or time, refuses records of another account, and returns a clean empty
  journal for broken or old text. It never throws.
- Trades store their own currency. Totals use the session or journal currency and count other
  currencies as excluded; the page says how many records were left out.
- No token, cookie or account credential is written to the journal.
- Records are local to this browser and do not sync to another device. There is no backend.

**Trade capture**

- Manual Trader and Bulk Trader pass the account, currency, market, contract type, buy price
  and payout to the journal after a confirmed purchase. The journal writes an Open record.
- Bot Builder purchases reach the journal through one `davies:trade-purchased` window event
  from the existing purchase code. The journal then asks Deriv once for the contract.
- Contract results come from the `proposal_open_contract` messages that `api_base` already
  receives. The journal only listens; it adds no subscription.
- A record is keyed by contract id, so a repeated event or message cannot create a duplicate.
- An open contract stays Open with no profit until Deriv marks it sold. A settled result is
  never downgraded by a late message.
- When the page opens on a connected, logged-in account, it asks Deriv once for each open
  journal contract and applies the real result.

**Calculations**

- Completed trades = Won + Lost + Sold. Win rate = Won ÷ (Won + Lost) × 100, so open and sold
  contracts are excluded.
- Realised profit or loss = sum of the stored real results. Potential payout is never used.
- Average win = mean of positive results. Average loss = mean of negative results. Largest win
  and largest loss are the extremes.
- Growth = (finishing balance − starting balance) ÷ starting balance × 100. It is empty when
  the starting balance is zero, missing or negative.
- Duration = end time − start time. A live session uses the current time.
- Daily results use the local day of the exit time. The cumulative series adds results in exit
  order. Market and contract-type tables sum the real results per group.
- CSV: 17 trade columns and 17 session columns, ISO 8601 times, the currency on every row,
  quoted fields for commas, quotes and new lines, and a guard against spreadsheet formulas.

**Browser checks (this environment, 14 Dec 2026)**

| Check | Result |
| --- | --- |
| Journal opens from the tab bar, from `#journal` and from the side navigation | Yes |
| Empty journal state | Yes, with Start session and Add manual entry |
| Start session with a typed balance | Yes; session became Active with "Entered by you" and "Deriv did not send a balance" |
| Add a won and a lost manual entry | Yes; 2 rows, 50% win rate, net −A$1.00, average win A$9.00, average loss −A$10.00 |
| Analytics from those records | Cumulative chart, one daily bar, win/loss bars, market and contract tables |
| Filters: source and market | Yes; source with no match showed 0 rows and the empty message |
| Notes edit on a record | Yes |
| Delete a manual record after confirmation | Yes; 2 → 1 rows |
| CSV export | Yes; correct headers, ISO times, currency and source in the captured file text |
| End session with "I do not know the balance" | Yes; session Completed, closing balance Unavailable, growth empty |
| Session detail dialog | Yes; times, balances, result, 100% win rate and its trades |
| Reload | Yes; the record and the completed session were still there |
| Dark, Light, Glass Neon, Full Glass | Yes |
| Desktop 1440 px | Yes, no horizontal overflow |
| Tablet 960 px | Yes, no horizontal overflow; the trade table becomes cards |
| Phone 390 px | Yes, no horizontal overflow; two-column filters and tiles |
| Existing tabs after the change | Dashboard, Bot Builder, Trading Tools, Free Bots, Analysis Tool and Journal all open |
| Console errors | Only the known 520 WebSocket, 403 and CORS failures |
| Production build | PASS |
| Tests | 190/190 PASS in 21 suites (61 new) |
| TypeScript | 683 errors, the same count as the Phase 7 baseline |

**Not verified**

- No real Deriv purchase reached the journal, because the WebSocket still returns HTTP 520.
  The automatic capture, the contract result update and the Bot Builder event were not seen
  with live data. Their logic is covered by unit tests only.
- A session whose starting balance comes from Deriv was not run. The offline paths were.
- Live session duration and growth with a live balance were not seen.
- CSV files were checked from the generated text in the page. The download itself was blocked
  by the test browser.
- An account with a real login and two accounts switching in one browser were not tested, so
  account isolation is proven by unit tests and by the storage key design, not by a live switch.

**Outstanding limitations**

- Browser-local storage only. Records do not follow the user to another device or browser.
  Clearing site data removes them. There is no server backup.
- PDF export was not added, to avoid a new dependency.
- A manual entry cannot be turned into a verified Deriv trade, and a verified record can never
  be edited beyond notes and tags.
- A trade whose contract update arrives while the app is closed is repaired only when the
  journal page is opened again on a connected account, and only for contracts Deriv still
  returns.
- Closed contracts that are not tracked (for example trades placed on another Deriv app) are
  not imported.

**Git checkpoint:** tag `phase-8-start` on `9270774` (the Phase 7 commit). Phase 9 is not
started.

### Phases 9 to 12 — not started

D-Circles analysis, AI Smart Scan, Signal Scanner, Dual Edge, sound centre, health centre and
the About Builders page.

These need their own work sessions. Each one must be built on the existing stores and
services, and must be reported honestly as verified or not verified.

---

## 3. Known limits found in Phase 0

- 684 TypeScript errors exist in the original code. They did not stop the build then and
  do not stop it now. Babel builds without type checking.
- `@deriv/stores` is imported but not installed.
- `immutable` is used but not declared in `package.json`.
- The app has no backend. Any secure OAuth code exchange needs one.
- Deriv WebSocket calls fail in restricted networks. The app now stays usable, but
  trading features need real connectivity.

---

## 4. How to run

```bash
npm ci
npx rsbuild dev --port 3000      # development
npx rsbuild build                # production files in dist/
npx jest                         # tests
npx tsc --noEmit                 # type check (known errors)
```

---

## 5. Next steps, in order

1. Continue with Phase 9 after approval. Phase 8 is complete.
2. Return to Phase 2 (OAuth) in the final phase: register the Deriv app, set
   `DERIV_APP_ID` and the redirect URI, then add a secure token exchange endpoint.
3. Test with a real Deriv account: live ticks, balance, currency values, and bot start and
   stop from an imported or saved bot.
