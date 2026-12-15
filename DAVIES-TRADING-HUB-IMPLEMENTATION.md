# DAVIES TRADING HUB — Implementation Status

Last updated: Phase 5 complete. Phase 2 (OAuth) is postponed to the final phase.

This file is a working record. It lists only work that was implemented.
Items are marked **verified** only when they were seen working in a browser.

---

## 1. Environment

| Need                                   | Status                                                |
| -------------------------------------- | ----------------------------------------------------- |
| Clone of Deriv DBot (`Gathenga/DDBOt`) | In place, original engine kept                        |
| Node                                   | v24 in this environment. `package.json` asks for 20.x |
| Install                                | `npm ci`                                              |
| Dev server                             | `npx rsbuild dev --port 3000`                         |
| Production build                       | `npx rsbuild build` (writes `dist/`)                  |
| Tests                                  | `npx jest`                                            |
| Type check                             | `npx tsc --noEmit` (does not block the build)         |

### Environment variables

Copy these into your environment (or `.env` if your host loads one):

```
DERIV_APP_ID=            # your registered Deriv application id. Empty = use the built-in id
DERIV_REDIRECT_URI=      # exact callback URL registered for that app. Empty = <origin>/callback
DERIV_WS_APP_ID=         # optional numeric app id for the legacy WebSocket connection
TRANSLATIONS_CDN_URL=    # optional, translation hosting
R2_PROJECT_NAME=         # optional
CROWDIN_BRANCH_NAME=     # optional
```

`DERIV_APP_ID` is new. When it is empty, the app uses the existing Deriv app ids, so
nothing breaks. When it is set, it is used for the WebSocket connection.

`DERIV_REDIRECT_URI` is new in Phase 12. It must match the callback URL in the Deriv
application settings exactly, including the scheme and the trailing path. When it is empty,
the app uses `<current origin>/callback`, which is the old behaviour. The path must be
`/callback`. The appearance panel shows a warning when the callback host is not the host of
the page that is open.

Two application types are supported:

- Digits only (`65555`): legacy Deriv app. Login uses the old Deriv OIDC client and the
  legacy WebSocket `authorize` call. TMB single sign-on stays active for this type.
- Letters and digits (`35eTzf6avhXdXL8mYjJQE`): new Deriv API OAuth 2.0 app. Login uses
  `https://auth.deriv.com/oauth2/auth` with PKCE (S256), state and the scope
  `trade` (the app does not create accounts, so it does not ask for `account_manage`).
  The callback exchanges the code at
  `https://auth.deriv.com/oauth2/token` and reads the accounts from
  `https://api.derivws.com/trading/v1/options/accounts` with a Bearer token.

A new-style app id is never sent to the legacy WebSocket API. Set `DERIV_WS_APP_ID` to a
numeric id only when you need a specific legacy WebSocket app id.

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

| Check                                                                                 | Result                                                                     |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| App leaves the loader and shows the shell without Deriv                               | Yes, after the timeout                                                     |
| Six tabs visible: Dashboard, Bot Builder, Charts, Tutorials, Free Bots, Analysis Tool | Yes                                                                        |
| Dashboard renders                                                                     | Yes                                                                        |
| Bot Builder renders and Blockly workspace exists                                      | Yes                                                                        |
| Charts opens                                                                          | Yes. It shows "Retrieving Market Symbols..." because Deriv is blocked here |
| Tutorials opens                                                                       | Yes                                                                        |
| Free Bots opens, no crash, 12 bot cards                                               | Yes                                                                        |
| Analysis Tool opens                                                                   | Yes, iframe loads                                                          |
| Tab switch does not restart the app                                                   | Yes                                                                        |
| Back and Forward switch tabs                                                          | Yes                                                                        |
| Usable when Deriv is unavailable                                                      | Yes, limited mode banner shown                                             |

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

| File                                                | Purpose                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `src/appearance/appearance-store.ts`                | Settings type, defaults, validation, localStorage save/load, DOM apply, subscribe |
| `src/appearance/use-appearance.ts`                  | React hook (`useSyncExternalStore`) with set/reset actions                        |
| `src/appearance/appearance-background.tsx`          | CSS-only ambient background layers                                                |
| `src/appearance/appearance-panel.tsx`               | Appearance settings panel                                                         |
| `src/appearance/appearance.scss`                    | Theme tokens, glass surfaces, navigation accents, panel and responsive styles     |
| `src/appearance/__tests__/appearance-store.spec.ts` | 8 tests: defaults, bad data, glow range, apply, persistence, reset                |

**Files modified**

| File                                        | Change                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `src/app/App.tsx`                           | Renders the background layer and the appearance panel around the router |
| `src/hooks/useThemeSwitcher.tsx`            | Existing footer/mobile theme toggle now uses the new store              |
| `src/components/layout/main-body/index.tsx` | Removed the old body-class effect; the engine owns it now               |
| `jest.config.ts`                            | Added the `@/appearance` module alias for tests                         |
| `index.html`                                | Unchanged; old `theme--light` body class still supported                |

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

| Check                                              | Result                               |
| -------------------------------------------------- | ------------------------------------ |
| Panel opens from the gear button                   | Yes                                  |
| Dark, Light, Glass Neon, Full Glass switch at once | Yes                                  |
| Normal / Glass interface switch                    | Yes                                  |
| Navigation accent changes navigation only          | Yes (body variables unchanged)       |
| Glow slider changes `--nav-glow`                   | Yes, 60% to 20% and 50%              |
| Settings saved and still applied after reload      | Yes                                  |
| Free Bots page: 12 cards, glass card style         | Yes                                  |
| Tutorials page renders with theme                  | Yes                                  |
| Desktop 1280px: no horizontal overflow             | Yes                                  |
| Mobile 390px: no horizontal overflow, panel fits   | Yes (panel 390px wide, bottom sheet) |
| Reduced-motion setting stops background animation  | Yes (`animation-name: none`)         |
| Build and tests                                    | Build PASS, jest 51/51 PASS          |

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

| File                                                                        | Purpose                                                                             |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `src/pages/dashboard/command-centre/index.tsx`                              | Command centre, widget grid, layout controls and actions                            |
| `src/pages/dashboard/command-centre/command-centre-widgets.tsx`             | The nine dashboard widgets                                                          |
| `src/pages/dashboard/command-centre/use-command-centre-data.ts`             | Ticks, markets, favourites, exchange rates, balance history, session events, trades |
| `src/pages/dashboard/command-centre/command-centre-utils.ts`                | Statistics, date ranges, drawdown, conversion, chart data, freshness                |
| `src/pages/dashboard/command-centre/command-centre-layout.ts`               | Widget order, hidden widgets, spacing, saved layout                                 |
| `src/pages/dashboard/command-centre/command-centre.scss`                    | Dashboard styles for all themes and screen sizes                                    |
| `src/pages/dashboard/command-centre/__tests__/command-centre-utils.spec.ts` | 13 tests for the calculations and the saved layout                                  |
| `src/components/layout/platform-nav/platform-nav.tsx`                       | Grouped platform navigation, collapse and mobile drawer                             |
| `src/components/layout/platform-nav/platform-nav.scss`                      | Navigation styles and glass support                                                 |

**Files modified**

| File                                  | Change                                                 |
| ------------------------------------- | ------------------------------------------------------ |
| `src/pages/dashboard/dashboard.tsx`   | Command centre added above the existing bot workspace  |
| `src/pages/dashboard/dashboard.scss`  | Scroll area and workspace layout for the new dashboard |
| `src/components/layout/index.tsx`     | Navigation rail placed beside the page body            |
| `src/components/layout/layout.scss`   | Flex layout for the rail and the page                  |
| `src/appearance/appearance-panel.tsx` | Opens when the dashboard or navigation asks for it     |
| `src/appearance/appearance.scss`      | Hides the inactive Blockly workspace in glass modes    |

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

| Check                                                 | Result                                     |
| ----------------------------------------------------- | ------------------------------------------ |
| Command centre renders on the Dashboard               | Yes, 9 widgets                             |
| Dashboard also renders when Deriv is disconnected     | Yes, with clear empty states               |
| Navigation: 4 groups, 7 items                         | Yes                                        |
| Navigation switches page and active highlight follows | Yes (Trading Bots, Charts, Dashboard)      |
| Desktop rail collapse to 6rem and remember            | Yes                                        |
| Mobile drawer opens, closes and navigates             | Yes                                        |
| Hide a widget and compact spacing                     | Yes: 8 widgets, saved                      |
| Restore default layout                                | Yes: 9 widgets                             |
| Layout and market favourites survive reload           | Yes                                        |
| Market search                                         | Yes: “volatility 100” gives 2 real markets |
| Favourite a market                                    | Yes: saved `1HZ100V`                       |
| Quick access: 6 live, 8 marked coming soon            | Yes                                        |
| Charts shortcut                                       | Yes, opens Charts                          |
| TradingView shortcut                                  | Yes, panel opens on desktop                |
| Import XML shortcut                                   | Yes, opens the Load strategy dialog        |
| Settings shortcut opens the appearance panel          | Yes                                        |
| Currency selector: select and remember KES            | Yes                                        |
| Themes: Light, Dark, Glass Neon, Full Glass           | Yes, dashboard cards follow every theme    |
| Theme and layout after reload                         | Yes                                        |
| No horizontal overflow: 1440, 960 and 390 px          | Yes                                        |
| Build and tests                                       | Build PASS, jest 64/64 PASS                |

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

| File                                                               | Purpose                                                                           |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `src/pages/bot-builder/xml-import/xml-validator.ts`                | File checks: size, XML, root, blocks, unsupported blocks, contract types, safety  |
| `src/pages/bot-builder/xml-import/xml-import-modal.tsx`            | Upload, drop zone, preview and import actions                                     |
| `src/pages/bot-builder/xml-import/xml-import-modal.scss`           | Import dialog styles for all themes and phones                                    |
| `src/pages/bot-builder/xml-import/__tests__/xml-validator.spec.ts` | 9 tests for valid, invalid and unsafe files                                       |
| `src/pages/bot-builder/my-bots/bot-library.ts`                     | Per-account bot library: save, rename, copy, delete, favourite, seed, export name |
| `src/pages/bot-builder/my-bots/my-bots-modal.tsx`                  | My Bots library dialog                                                            |
| `src/pages/bot-builder/my-bots/my-bots-modal.scss`                 | Library cards and controls for all themes and phones                              |
| `src/pages/bot-builder/my-bots/__tests__/bot-library.spec.ts`      | 8 tests for the library storage                                                   |
| `src/pages/bot-builder/blockly-access.ts`                          | Small typed access point for the global Blockly instance                          |

**Files modified**

| File                                                | Change                                              |
| --------------------------------------------------- | --------------------------------------------------- |
| `src/pages/bot-builder/toolbar/workspace-group.tsx` | My bots, Import XML, Clear and Full screen actions  |
| `src/pages/bot-builder/toolbar/toolbar.scss`        | Compact desktop spacing, action chips, phone layout |
| `src/pages/bot-builder/workspace-wrapper.tsx`       | Loading state and read-only bot status bar          |
| `src/pages/bot-builder/workspace.scss`              | Full screen mode, status bar, loading state         |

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

| Check                                 | Result                                                           |
| ------------------------------------- | ---------------------------------------------------------------- |
| Save the current workspace to My Bots | Yes, one card, saved under `davies-bot-library:guest`            |
| Rename a bot                          | Yes                                                              |
| Duplicate a bot                       | Yes, “Renamed bot copy”                                          |
| Favourite a bot                       | Yes, star active after reload                                    |
| Delete a bot                          | Yes, with a confirm step                                         |
| Export XML                            | Yes, download `Renamed-bot-copy.xml`                             |
| Reload the page                       | Yes, both bots and the favourite stay                            |
| Open a saved bot                      | Yes, 17 blocks loaded, dialog closed, status shows “Renamed bot” |
| Import a valid XML file               | Yes, preview showed 1.6 KB, 9 blocks, 3 top-level, Rise/Fall     |
| Load the imported blocks              | Yes, all 9 block types loaded                                    |
| Keep block connections                | Yes, purchase and trade again stayed in their stacks             |
| Reject an incompatible file           | Yes, unknown block listed, import button disabled                |
| Reject an invalid file                | Yes, “The file is not valid XML.”                                |
| Clear the workspace                   | Yes, dialog, then 0 blocks                                       |
| Reset to the default strategy         | Yes, 17 blocks                                                   |
| Full screen                           | Yes, builder filled 1440×900; Escape and the button exit         |
| Phone file selection                  | Yes, 390 px import dialog showed the preview                     |
| Phone My Bots dialog                  | Yes, one card, fits and scrolls                                  |
| Glass theme                           | Yes, toolbar, status and both dialogs follow the theme           |
| Horizontal overflow                   | None at 1440, 960 and 390 px                                     |
| Build and tests                       | Build PASS, jest 81/81 PASS                                      |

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

| File                                                         | Purpose                                                                 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `src/pages/chart/chart-centre/index.tsx`                     | Charts workspace: toolbar, market panel, chart, info panel, full screen |
| `src/pages/chart/chart-centre/chart-markets-panel.tsx`       | Search, category filter, favourites and market selection                |
| `src/pages/chart/chart-centre/chart-info-panel.tsx`          | Symbol, market, timeframe, chart type, status and last tick             |
| `src/pages/chart/chart-centre/chart-utils.ts`                | Market list, search, favourites, timeframes, chart types, status text   |
| `src/pages/chart/chart-centre/chart-centre.scss`             | Layout for desktop, tablet and phone, all four themes                   |
| `src/pages/chart/chart-centre/__tests__/chart-utils.spec.ts` | 9 tests for search, favourites, timeframes, chart types and states      |

**Files modified**

| File                                                            | Change                                                          |
| --------------------------------------------------------------- | --------------------------------------------------------------- |
| `src/pages/main/main.tsx`                                       | The Charts tab now loads the new Charts workspace               |
| `src/pages/chart/chart.tsx`                                     | Theme follows the appearance store; debug log removed           |
| `src/stores/chart-store.ts`                                     | The `na` placeholder is replaced by a real market when possible |
| `src/pages/dashboard/command-centre/command-centre-widgets.tsx` | Each market row has a Chart action                              |
| `src/pages/dashboard/command-centre/index.tsx`                  | The Chart action opens Charts with that market selected         |
| `src/pages/dashboard/command-centre/command-centre.scss`        | Row action spacing                                              |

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

| Check                                            | Result                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| Charts page opens from the tab and from `#chart` | Yes                                                                      |
| Market list, search, categories and favourites   | Unit tested; the live list stayed empty because the WebSocket is blocked |
| Timeframe change (15m)                           | Yes, button active and information panel shows 15m                       |
| Chart type control                               | Yes, the active button changes and is saved in `chart_store`             |
| Reset                                            | Yes, returns the controls to Candles and 1m                              |
| Full screen                                      | Yes, fills the workspace; the button and Escape exit                     |
| Disconnected state                               | Yes, clear banner, no prices, no candles, no fake market list            |
| Light theme                                      | Yes, full page follows the theme                                         |
| Glass Neon and Full Glass                        | Yes, the page frame and panels follow both themes                        |
| Desktop 1440 px                                  | Yes, no horizontal overflow                                              |
| Tablet 960 px                                    | Yes, no horizontal overflow                                              |
| Phone 390 px                                     | Yes, no page overflow; the Markets button opens the drawer               |
| Console errors                                   | Only the known `wss://blue.derivws.com` HTTP 520 failures                |
| Build                                            | PASS                                                                     |
| New tests                                        | 9/9 PASS                                                                 |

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

| File                                                            | Purpose                                                                       |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `src/pages/trading-tools/index.tsx`                             | Tab shell, sub-navigation, safety note                                        |
| `src/pages/trading-tools/trading-tools-utils.ts`                | Contract types, validation, bulk helpers, risk maths, purchase guard          |
| `src/pages/trading-tools/trading-api.ts`                        | Real Deriv proposal request and purchase call                                 |
| `src/pages/trading-tools/use-trading-session.ts`                | Connection, account, balance and market list from the existing stores         |
| `src/pages/trading-tools/use-contract-status.ts`                | Contract updates from the existing `proposal_open_contract` messages          |
| `src/pages/trading-tools/components/market-select.tsx`          | Searchable market picker                                                      |
| `src/pages/trading-tools/components/trade-controls.tsx`         | Contract, stake, duration, prediction, account strip, dialog and status pills |
| `src/pages/trading-tools/bulk-trader/index.tsx`                 | Multi-trade preparation, quoting, confirmation and sequential purchase        |
| `src/pages/trading-tools/risk-calculator/index.tsx`             | Risk profiles, stake and loss limits, live payout quote                       |
| `src/pages/trading-tools/manual-trader/index.tsx`               | Single trade quote, confirmation, purchase and contract result                |
| `src/pages/trading-tools/trading-tools.scss`                    | Cards, forms, tables, dialog; four themes; desktop, tablet and phone          |
| `src/pages/trading-tools/__tests__/trading-tools-utils.spec.ts` | 39 tests                                                                      |

**Files modified**

| File                                                  | Change                                           |
| ----------------------------------------------------- | ------------------------------------------------ |
| `src/constants/bot-contents.ts`                       | `TRADING_TOOLS` tab index and `id-trading-tools` |
| `src/pages/main/main.tsx`                             | New tab, lazy page load, `#trading_tools` hash   |
| `src/components/layout/platform-nav/platform-nav.tsx` | Trading Tools navigation item                    |
| `src/utils/getActiveTabUrl.ts`                        | `trading_tools` URL name                         |
| `DAVIES-TRADING-HUB-IMPLEMENTATION.md`                | This report                                      |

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

| Check                                                                          | Result                                                                              |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Trading Tools tab opens from the tab bar and from `#trading_tools`             | Yes                                                                                 |
| Platform navigation has Trading Tools and opens the tab                        | Yes                                                                                 |
| Bulk add, duplicate and remove                                                 | Yes: 1 → 2 → 3 → 2 entries; totals followed                                         |
| Bulk validation in preparation mode                                            | Yes: entry error "Select a market", batch errors for login and connection           |
| Risk calculation with balance 1000, available 500, 2%, payout 190, max loss 40 | Yes: stake 20, budget 20, profit 170, loss 20, ratio 1 : 8.5, 2 losses, exposure 2% |
| Risk profile buttons and stake method                                          | Yes, each profile sets its percentage                                               |
| Manual Trades page fields and disabled quote and buy buttons while offline     | Yes                                                                                 |
| Dark theme                                                                     | Yes                                                                                 |
| Light theme                                                                    | Yes, full page follows the theme                                                    |
| Glass Neon theme                                                               | Yes, translucent cards with backdrop blur                                           |
| Full Glass theme                                                               | Yes                                                                                 |
| Desktop 1440 px                                                                | Yes, no horizontal overflow                                                         |
| Tablet 960 px                                                                  | Yes, no horizontal overflow                                                         |
| Phone 390 px                                                                   | Yes, no horizontal overflow; tabs and tiles fit                                     |
| Console errors                                                                 | Only the known 403s, 503s and `wss://blue.derivws.com` HTTP 520 failures            |
| Production build                                                               | PASS                                                                                |
| Tests                                                                          | 129/129 PASS in 19 suites (39 new)                                                  |
| TypeScript                                                                     | 683 errors, the same count as before Phase 7; no new error                          |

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

| File                                                        | Purpose                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `src/pages/trading-journal/index.tsx`                       | Page: overview, active session, filters, analytics, trade history, session history, exports |
| `src/pages/trading-journal/journal-utils.ts`                | Types, safe parsing, metrics, sessions, filters, series, CSV, contract merge                |
| `src/pages/trading-journal/journal-store.ts`                | Browser storage, sessions, purchases, manual entries, notes, delete guards                  |
| `src/pages/trading-journal/journal-capture.ts`              | Bot purchase event, contract update listener, open-contract reconciliation                  |
| `src/pages/trading-journal/journal-charts.tsx`              | Cumulative line, daily bars, win/loss bars, group tables, session bars                      |
| `src/pages/trading-journal/journal-dialogs.tsx`             | Start, end, manual entry, notes and session detail dialogs                                  |
| `src/pages/trading-journal/journal.scss`                    | Layout, tables, cards, charts and all four themes                                           |
| `src/pages/trading-journal/__tests__/journal-utils.spec.ts` | 37 tests for parsing, sessions, metrics, filters, series and CSV                            |
| `src/pages/trading-journal/__tests__/journal-store.spec.ts` | 24 tests for session rules, capture, dedupe, isolation and manual entries                   |

**Files modified**

| File                                                               | Change                                                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `src/constants/bot-contents.ts`                                    | `JOURNAL` tab index and `id-trading-journal`                                |
| `src/pages/main/main.tsx`                                          | New tab, lazy page load and `#journal` hash                                 |
| `src/components/layout/platform-nav/platform-nav.tsx`              | "Trading Journal" navigation item                                           |
| `src/utils/getActiveTabUrl.ts`                                     | `journal` URL name                                                          |
| `src/app/App.tsx`                                                  | Starts the journal capture once                                             |
| `src/pages/trading-tools/trading-api.ts`                           | A real purchase is written to the journal; source and account are passed in |
| `src/pages/trading-tools/manual-trader/index.tsx`                  | Tags purchases as Manual Trader                                             |
| `src/pages/trading-tools/bulk-trader/index.tsx`                    | Tags purchases as Bulk Trader                                               |
| `src/external/bot-skeleton/services/tradeEngine/trade/Purchase.js` | Sends one local event after a real bot purchase                             |
| `DAVIES-TRADING-HUB-IMPLEMENTATION.md`                             | This report                                                                 |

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

| Check                                                                        | Result                                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Journal opens from the tab bar, from `#journal` and from the side navigation | Yes                                                                                  |
| Empty journal state                                                          | Yes, with Start session and Add manual entry                                         |
| Start session with a typed balance                                           | Yes; session became Active with "Entered by you" and "Deriv did not send a balance"  |
| Add a won and a lost manual entry                                            | Yes; 2 rows, 50% win rate, net −A$1.00, average win A$9.00, average loss −A$10.00    |
| Analytics from those records                                                 | Cumulative chart, one daily bar, win/loss bars, market and contract tables           |
| Filters: source and market                                                   | Yes; source with no match showed 0 rows and the empty message                        |
| Notes edit on a record                                                       | Yes                                                                                  |
| Delete a manual record after confirmation                                    | Yes; 2 → 1 rows                                                                      |
| CSV export                                                                   | Yes; correct headers, ISO times, currency and source in the captured file text       |
| End session with "I do not know the balance"                                 | Yes; session Completed, closing balance Unavailable, growth empty                    |
| Session detail dialog                                                        | Yes; times, balances, result, 100% win rate and its trades                           |
| Reload                                                                       | Yes; the record and the completed session were still there                           |
| Dark, Light, Glass Neon, Full Glass                                          | Yes                                                                                  |
| Desktop 1440 px                                                              | Yes, no horizontal overflow                                                          |
| Tablet 960 px                                                                | Yes, no horizontal overflow; the trade table becomes cards                           |
| Phone 390 px                                                                 | Yes, no horizontal overflow; two-column filters and tiles                            |
| Existing tabs after the change                                               | Dashboard, Bot Builder, Trading Tools, Free Bots, Analysis Tool and Journal all open |
| Console errors                                                               | Only the known 520 WebSocket, 403 and CORS failures                                  |
| Production build                                                             | PASS                                                                                 |
| Tests                                                                        | 190/190 PASS in 21 suites (61 new)                                                   |
| TypeScript                                                                   | 683 errors, the same count as the Phase 7 baseline                                   |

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

### Phase 9 — Analysis Centre and scanners (done, partly verified)

**What changed**

The old Analysis Tool was a full-page iframe to an external site. It is now a real Analysis
Centre with four tabs. The external tool is still available as the fourth tab, clearly
labelled as external and not verified by this app.

- **D-Circles:** market picker, tick window (100, 250, 500 or 1000), digit distribution for
  0–9 with counts and percentages, most and least frequent digit, even and odd split,
  Over 4 / Under 6 rates, sample size, the analysed period, last digit and a rescan button.
  Every number comes from real `ticks_history` ticks. The page states that past digit
  frequency does not predict the next digit.
- **AI Smart Scan:** market-category chips, digit category, window, minimum sample and
  minimum edge. It scans up to 24 open markets with three requests at a time and shows the
  market, category, over and under rates, edge, evidence score, suggested contract and
  observation count. When nothing meets the limits it says: "No suitable market found under
  the current scanning criteria." It is a local statistical engine, not an AI model, and the
  page says so.
- **Signal Scanner:** contract type (Over, Under, Even, Odd, Matches, Differs), market,
  digit, window. It shows the entry condition, observed and even-chance rates, the edge,
  evidence rating, a 5-tick duration, supporting observations and limitations.
- **Digit Scanner:** a floating button opens a modal with the four requested categories
  (Over 1 / Under 8, Over 2 / Under 7, Over 3 / Under 6, Over 4 / Under 6). Scan Best Market
  checks real ticks and picks a market only when the sample and the edge pass the limits.
  The modal has stake, duration, take profit and stop loss fields. Load Bot and Trade stays
  disabled until a valid scan exists. It builds a small digit bot XML, loads it into the Bot
  Builder and never starts it. Take profit, stop loss and martingale are not added to the
  generated bot; the modal says this and warns about martingale risk.

**New files**

- `src/pages/analysis-centre/index.tsx`
- `src/pages/analysis-centre/analysis-utils.ts`
- `src/pages/analysis-centre/analysis-api.ts`
- `src/pages/analysis-centre/digit-scanner.tsx`
- `src/pages/analysis-centre/analysis-centre.scss`
- `src/pages/analysis-centre/__tests__/analysis-utils.spec.ts` (24 tests)

**Modified files:** `src/pages/main/main.tsx`, `src/app/App.tsx`. The old
`src/pages/analysis-tool/` folder was removed; its iframe lives in the External Tool tab.

**Verified in the browser:** all four tabs open; the page shows a clear notice when Deriv
sends no market list; Smart Scan and the Digit Scanner show honest empty and error states;
Load Bot and Trade is disabled before a scan; the modal shows all four categories and the
settings; no horizontal overflow at 1440 or 390 px; the modal is full screen at 390 px.

**Not verified:** no live tick analysis. The Deriv WebSocket returns HTTP 520 in this
sandbox, so the digit bars, scan results and a real bot load could not be seen. The
calculations, evidence scoring, signal logic and XML builder are covered by unit tests.

### Phase 10 — Free Bots, marketplace and My Bots (done, verified)

**What changed**

- Bot cards now show a preview block, category, difficulty, contract types, markets and two
  actions: Load in Bot Builder and Save to My Bots.
- Search covers name, description, contract types and markets. Sort by name, category or
  difficulty. Category chips still filter the list.
- A Marketplace tab explains that no external marketplace API is connected. It lists three
  official Deriv resources with `rel="noopener noreferrer"` and a clearly labelled local bot
  section. It does not copy or invent listings.
- My Bots already had search, categories, favourites, duplicate, rename, delete, export,
  import, descriptions and timestamps from Phase 5. It was not rebuilt. Saving from Free Bots
  writes into the same per-account library through `addBot`.

**Modified files:** `src/pages/free-bots/index.tsx`, `src/pages/free-bots/free-bots.scss`.

**Verified in the browser:** 12 cards; search for "even" returned the three matching bots;
Save to My Bots showed a success message; the Marketplace tab showed the three external
links and six local bots; no overflow at 1440 or 390 px.

### Phase 11 — Display currency, sound effects and polish (done, partly verified)

**Display currency**

- The five currencies (KES, USD, EUR, USDT, BTC) are selectable in the appearance panel. The
  choice is saved under `davies-display-currency`, the same key the dashboard already used,
  so both selectors agree.
- Rates use the same cache and sources as the dashboard: Frankfurter for fiat and the
  Coinbase spot price for BTC. USDT is shown at the USD rate as an estimate, as before.
- The panel shows the source, the update time and a clear error when rates are unavailable.
- A small `DisplayAmount` component shows the converted value next to the real amount in the
  trading-tools account strip and in the journal profit figures. The real amount is always
  shown first. No balance, stake or payout is changed.

**Sound effects**

- `src/utils/trade-sounds.ts` uses the Web Audio API, so no audio files are added.
- Separate win, loss, purchase and session tones. Enable switch, volume slider and a test
  button in the appearance panel. Settings are saved under `davies-sound-settings`.
- A purchase sound plays once, when a trade is first recorded. A win or loss sound plays only
  when a contract moves from open to a real settled outcome, so duplicate updates and open
  contracts stay silent. The audio context resumes only after a user action.

**New files:** `src/utils/display-currency.ts`, `src/utils/trade-sounds.ts`,
`src/components/display-amount/display-amount.tsx`, `display-amount.scss`, and three test
files (18 tests).

**Modified files:** `src/appearance/appearance-panel.tsx`, `appearance.scss`,
`src/pages/trading-journal/journal-store.ts`, `src/pages/trading-journal/index.tsx`,
`src/pages/trading-tools/components/trade-controls.tsx`.

**Verified in the browser:** the panel shows the currency selector with all five codes, the
sound switch, volume and test button, and the account and login block. Changing the currency
saved `KES`. The rate error state appeared when the network blocked the rate services. No
runtime errors were logged.

**Not verified:** live conversion values and live sounds. The sandbox blocks the rate
services with CORS and Deriv with HTTP 520, so no real converted amount or trade sound was
seen. Conversion, formatting, settings and the silent paths are covered by unit tests.

### Phase 12 — Deriv OAuth and account integration (code done, live login pending credentials)

**What changed**

- `src/utils/oauth-config.ts` reads `DERIV_APP_ID` and `DERIV_REDIRECT_URI`, falls back to the
  stored app id and `<origin>/callback`, and reports clear problems: missing app id,
  non-numeric app id, non-HTTPS callback.
- The existing official Deriv auth client (`@deriv-com/auth-client`) is unchanged. Its login
  and logout calls now use the configured callback URL in `useOauth2.ts` and `header.tsx`.
- The appearance panel shows whether OAuth is configured, the callback URL and the exact
  problem when it is not. It never shows or stores a token.
- Account data stays isolated: the journal key is `davies-journal:<loginid|guest>`, My Bots
  uses a per-account scope, and the trading tools read the active account from the existing
  client store.

**Security boundary**

This is a frontend-only app. It has no backend and no client secret. The official Deriv
OAuth flow returns the user to the callback, and the existing auth client handles the
session. Do not put a client secret in this repository. If the owner needs a server-side
token exchange, add a small backend endpoint and keep the secret there.

**Owner setup steps**

1. Register an application at the Deriv developer site.
2. Add the exact callback URL, for example `https://your-domain.example/callback`.
3. Set `DERIV_APP_ID` to the numeric application ID.
4. Set `DERIV_REDIRECT_URI` to the same callback URL.
5. Rebuild and test login, logout, account switch and an expired session.

**Configured application (owner supplied)**

- `DERIV_APP_ID=35eTzf6avhXdXL8mYjJQE` in `.env` (local, not committed).
- `DERIV_REDIRECT_URI=https://pv-29bfab0bf640-a37l-f524252b-2ce0-48d0-94ea-38d3072ab418.freebuff.site/callback` in `.env` (local, not committed). This is the current active Freebuff preview host for this chat. The old `25pmonfvu1-3000.agent37.app` host requires an Agent37 key and is not usable.
- `.env.example` documents both values and the optional `DERIV_WS_APP_ID`.
- The app type is "Deriv API OAuth 2.0 app (PKCE)". TMB single sign-on is skipped for this
  type because TMB belongs to the legacy Deriv login.
- Login URL verified with a real request to Deriv: `auth.deriv.com/oauth2/auth` receives
  `response_type=code`, `client_id`, `redirect_uri`, the scope `trade account_manage`, a 32-character
  state and an S256 challenge. See Phase 15 for the callback registration result.
- Deriv answers a wrong `redirect_uri` or unknown `client_id` with an error. The only
  registered callback found for this app is the old
  `https://25pmonfvu1-3000.agent37.app/callback` host. The current preview callback is not
  registered. A preflight and a test token POST show CORS is open for the configured
  origin; a fake code returns `invalid_grant`, as expected.
- The callback route checks `error`, verifies `state`, exchanges the code, removes the
  one-time verifier and state, and keeps the session only in `sessionStorage` (never in
  `localStorage`, a URL or a log). The callback page shows the accounts, lets the user pick
  the active account and sign out (token revoke + session clear).
- The old legacy callback redirected to `<origin>bot/?account=...` without a slash. It now
  goes to `<origin>/?account=...`.
- The configured app id is written to `config.app_id` before the official legacy OIDC
  client runs, but only for numeric ids.

**Moving to the permanent domain**

1. Register `https://your-domain/callback` in the Deriv application settings.
2. Set `DERIV_REDIRECT_URI=https://your-domain/callback` in the build environment (and
   `DERIV_APP_ID` if it changes), then rebuild and redeploy.
3. Open the app on that same domain. A callback host that differs from the page host makes
   the state check fail. The appearance panel shows this as a warning.

**Current limits (not verified)**

- No real Deriv login was done, because no Deriv account credentials were used. The
  success screen and account switch were checked only with a synthetic session, not a real
  token. Sign-out against the real revoke endpoint is untested.
- The trading engine (bots, contracts, balance, account header) still uses Deriv's older
  WebSocket login. A new-style Deriv API access token cannot start that session. The
  callback page says this clearly. Trading with this app needs a later migration to the
  new Deriv API OTP WebSocket and (as Deriv recommends) a small backend for the code
  exchange.
- The current Freebuff preview host is `pv-29bfab0bf640-a37l-f524252b-2ce0-48d0-94ea-38d3072ab418.freebuff.site`.
  This preview is private: it opens only from the Freebuff Browser panel signed in as the
  project owner. An outside request gets 403, so a real Deriv callback cannot reach it from
  a normal browser. It also changes when the preview session changes. The old
  `25pmonfvu1-3000.agent37.app` host returns 401 (an Agent37 key is required). For real
  OAuth login, deploy to a public HTTPS domain, register `https://<domain>/callback` in
  Deriv, set `DERIV_REDIRECT_URI` to that exact URL and open the app on that domain.

### Phase 13 — Quality assurance and cleanup (done, partly verified)

- Full test suite: 232 tests in 25 suites, all pass (42 new in Phases 9–12).
- Production build: pass.
- TypeScript: 682 errors, one fewer than the Phase 7 baseline of 683. No new error was
  added. The remaining errors are legacy files outside this work; strict checking was not
  weakened.
- Browser checks: Analysis Centre, Free Bots, Marketplace, appearance settings, Journal and
  the main navigation at 1440 and 390 px. No horizontal overflow. No new console errors.
- Trading safety was not changed: no journal action buys a contract, the Digit Scanner only
  loads a bot, and a loaded bot never starts by itself.
- Known blockers: Deriv WebSocket HTTP 520 and blocked exchange-rate requests in this
  sandbox. Both show honest error states.

### Phase 14 — Deriv Options API OAuth-to-WebSocket integration (code done, live login untested)

#### Files changed

- `src/utils/deriv-options.ts` (new): Options API constants, OTP URL request,
  request/response normaliser, wrapped socket, OAuth account/balance builders.
- `src/utils/__tests__/deriv-options.spec.ts` (new): unit tests for the adapter.
- `src/external/bot-skeleton/services/api/api-base.ts`: options mode connection,
  OTP reconnect, heartbeat, account switch, single shared socket, legacy path kept.
- `src/external/bot-skeleton/services/api/appId.js`: `generateOptionsApiInstance`.
- `src/external/bot-skeleton/services/api/chart-api.js`: `attach(api)` uses the shared socket.
- `src/external/bot-skeleton/services/api/account-limits.js`: skips
  `landing_company_details` in options mode (the new API has no such message).
- `src/app/CoreStoreProvider.tsx`, `src/app/App.tsx`: OAuth balance seed, skip
  legacy-only calls in options mode.
- `src/stores/client-store.ts`, `src/hooks/auth/useOauth2.ts`: options logout closes the
  socket and does not call the legacy `logout`.
- `src/components/layout/header/account-switcher.tsx`: OAuth account switch reconnects
  with a fresh OTP and resets account data.
- `src/pages/callback/deriv-callback-page.tsx`: reconnect on account select, updated notice.
- `src/pages/chart/chart-centre/chart-utils.ts`: accepts `exchange_is_open: 1`.

#### WebSocket architecture

- One `DerivAPIBasic` socket per page in options mode. The public socket is
  `wss://api.derivws.com/trading/v1/options/ws/public`. Logged-in accounts use a fresh
  one-time-password URL from `POST /trading/v1/options/accounts/{accountId}/otp`.
- Legacy numeric app IDs still use the old WebSocket path, unchanged.
- The adapter maps old request/response fields so existing modules (trading engine,
  bot blocks, tools, scanners, journal, charts, SmartCharts) reuse one connection:
    - request: proposal `symbol` -> `underlying_symbol`, buy parameters, balance account removal.
    - response: active symbols (`symbol`, `pip`, display names, subgroup name),
      contracts_for (`barrier_category`, `start_type`), proposal (`contract_type`,
      `symbol`, `passthrough`), proposal_open_contract (`symbol`, `loginid`, entry/exit
      spots, boolean flags), transaction `symbol`, trading_times `symbol` and default
      `events`/`trading_days` arrays (SmartCharts requires them), candles/history `pip`.
- Reconnect uses backoff, a new OTP for logged-in accounts, a 30 s heartbeat, one
  subscription per channel, and closes on logout/account switch. No token is logged or
  placed in a URL by this app.

#### OAuth security

- PKCE public-client code exchange stays in the browser. No client secret exists in
  browser code. Official Deriv guidance recommends a backend code exchange; this static
  app has no backend, so this remains a known architectural limit.
- Access token stays in `sessionStorage`; the account list holds `token: ''`; no token in
  `localStorage`, URLs or logs.
- Callback state is validated. Session expiry (401/403 from OTP) signs out cleanly.

#### Account and trading integration

- OAuth session seeds account list, active account, currency, balance, client accounts and
  `all_accounts_balance`. Account switch calls OTP again and re-seeds data; no mixing.
- Balance, transaction, proposal and proposal_open_contract streams use the shared socket.
- Bot Builder filters contract types from `contracts_for`, durations from the same response.
- Login, purchase, sell, restrictions and confirmation rules were not changed. No trade
  runs without the user pressing Run/Purchase.

#### Tests and build

- Jest: 274 tests in 27 suites, all pass (27 adapter tests, incl. 2 new).
- TypeScript: 681 errors, same baseline. No new error in changed files.
- Production build: `npx rsbuild build` exits 0.
- Browser checks at 1440, 960 and 390 px: no horizontal overflow, Connected status shown.

#### Live verification (public/unauthenticated data only)

Verified in the browser on the preview host:

- One Options public WebSocket; no legacy blue.derivws socket.
- Dashboard: Connected, 24 markets, live prices.
- Analysis Tool D-Circles: real ticks, sample size 500, real period and digit distribution.
- Trading Tools: Connected, live market list.
- Charts: 95 markets, real ticks_history data drawn in SmartCharts, live last tick with
  real timestamp, no map/translate errors after the trading_times defaults.
- Bot Builder: real market, trade type (Up/Down), contract type (Both) and duration (Ticks).
- Node WebSocket checks: active_symbols (95), ticks_history (ticks/candles), ticks stream,
  contracts_for (65), proposal with `underlying_symbol` (real ask_price/payout/subscription),
  ping. OTP endpoint without a valid token returns HTTP 401.

Not verified live (no user credentials and no permitted test purchase):

- Real OAuth login, authorization code exchange, callback on the registered host,
  account retrieval, account selection, logout, session expiry, reconnect with OTP.
- Authenticated message shapes and behaviour: balance stream, transaction, authenticated
  proposal/buy/sell, proposal_open_contract updates, account switch, bot start/stop in a
  real account, journal capture of real trades, PnL and balance changes.
- Real demo-account test purchase (needs explicit user confirmation).

#### Remaining blockers

- No backend for token exchange; Deriv recommends one.
- The active preview (`pv-29bfab0bf640-a37l-f524252b-2ce0-48d0-94ea-38d3072ab418.freebuff.site`)
  is private (Freebuff owner sign-in only, 403 from outside) and changes with the preview
  session. `.env` now uses `https://pv-29bfab0bf640-a37l-f524252b-2ce0-48d0-94ea-38d3072ab418.freebuff.site/callback`
  and the bundle no longer contains the old `25pmonfvu1-3000.agent37.app` URL. Real login
  still needs a public HTTPS host with the same `/callback` path.
- Live authenticated checks need real Deriv credentials and an approved test purchase.
- Unrelated existing console error: Google Drive client ID is not configured.

### Phase 15 — Deriv OAuth login experience investigation (code fixed, real login blocked by callback registration)

#### What actually happens when the user clicks Log in

Tested in the cloud browser on the active preview host
(`pv-29bfab0bf640-a37l-f524252b-2ce0-48d0-94ea-38d3072ab418.freebuff.site`):

1. The app stores PKCE verifier, state and the chosen account in `sessionStorage`.
2. It sends the user to: `https://auth.deriv.com/oauth2/auth` with `response_type=code`,
   `client_id=35eTzf6avhXdXL8mYjJQE`, `redirect_uri=<preview host>/callback`, scope and
   S256 challenge.
3. Deriv returns HTTP 302 to
   `https://home.deriv.com/dashboard/error?error=invalid_request&...redirect_uri...does not
match any of the OAuth 2.0 Client's pre-registered redirect urls`.
4. That error page returns HTTP 307 to `/dashboard/login?session_absent=1`. The browser
   shows the official Deriv login form.

So the login page appears because Deriv rejects the callback URL, not because the login
endpoint is wrong. No login, consent screen or authorization code happens with this
callback.

#### Callback registration check

A direct authorization request was tried for each preview host used in this project. Deriv
rejects all current Freebuff preview hosts with `redirect_uri` mismatch. It accepts only
`https://25pmonfvu1-3000.agent37.app/callback` (old preview host; it answers 401 without
an Agent37 key). That old host is not usable now. The active preview callback must be added
in the Deriv app settings, or the app must move to a stable public HTTPS domain and that
`/callback` URL must be registered.

#### Other findings

- Authorization URL construction is correct: standard OAuth 2.0 + PKCE parameters, no
  `prompt`, no `redirect_uri` or scope mistakes. `window.location.assign` keeps a top-level
  login in the same tab, so Deriv's existing browser session cookies are used.
- Embedded preview frames cannot show Deriv login because Deriv sends
  `X-Frame-Options: DENY`. The login now opens in a new top-level tab when the app is in a
  frame; the new tab keeps a copy of `sessionStorage` for PKCE and state.
- Registered scopes accepted by Deriv: `trade`, `account_manage` and both together.
  `payment` is rejected with `invalid_scope`. The app does not create accounts, so it now
  requests only `trade`. `GET /trading/v1/options/accounts` and the OTP endpoint both
  require the `trade` scope.
- Previously granted permissions and consent are managed by Deriv. The app must not add
  unsupported OAuth parameters to skip login or consent. The consent screen shows the
  scopes in the request; with only `trade` it asks for the minimum.
- Freebuff private preview sign-in is separate from Deriv. Freebuff protects the preview
  URL (`__freebuff_preview` / 403 or 401 pages). Deriv protects the trading account at
  `auth.deriv.com` and `home.deriv.com`. The cloud browser is a separate browser without
  the user's Deriv session, so it shows the login form. A user's own browser with an
  active Deriv session should keep that session because the app does not clear Deriv
  cookies and navigates in the same top-level context.
- Token exchange remains browser-side PKCE because this app has no backend. Deriv
  recommends a backend exchange.

#### Changes

- `src/utils/oauth-config.ts`: scope set to `trade account_manage` to match the Deriv App ID scopes (Trade and Account management).
- `src/utils/deriv-oauth.ts`: added `openOAuthLogin` to use a top-level tab when embedded;
  kept same-tab navigation otherwise; documented that no prompt/consent parameters are added.
- Tests updated and added for the minimal scope, no `prompt` parameter, and the embedded
  tab behavior.

#### Not verified / blocked

- Real login, consent screen, authorization code exchange and authenticated WebSocket were
  not reached. Deriv rejects the current preview callback before login.
- Need the owner to register the active callback URL in Deriv app settings (or a public
  HTTPS deployment URL), then set `DERIV_REDIRECT_URI` to the same exact URL, rebuild and
  test with real credentials. Do not change `DERIV_APP_ID`.

---

## Phase 16 - Public deployment preparation

- OAuth scope is now `trade account_manage`. This matches the scopes enabled on Deriv
  App ID `35eTzf6avhXdXL8mYjJQE` (Trade and Account management).
- `public/_redirects` contains `/*  /index.html  200` for Cloudflare Pages and Netlify.
  It is copied to `dist/_redirects` by the `output.copy` rule in `rsbuild.config.ts`.
- `vercel.json` contains a rewrite from `/(.*)` to `/index.html` so Vercel serves the SPA
  on routes such as `/callback`.
- `/callback` still needs its exact public URL registered in the Deriv app settings
  before a real sign-in can complete.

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

1. Supply the Deriv application ID and callback URL, then set `DERIV_APP_ID` and
   `DERIV_REDIRECT_URI`. Test login, logout, account switch and an expired session.
2. Test on a network that allows Deriv: live ticks, D-Circles, Smart Scan, Signal Scanner,
   Digit Scanner, a loaded digit bot, balance, currency values and trade sounds.
3. Test with a real Deriv account: live ticks, balance, currency values, and bot start and
   stop from an imported or saved bot.
