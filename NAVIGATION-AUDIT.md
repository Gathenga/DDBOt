# DDBOt — Navigation and Screen Inventory

**Scope:** read-only investigation. No source file was modified, deleted, replaced or overwritten.
**Method:** source reading + live dev-server checks of every route.
**Companion document:** `AUDIT.md` (stack, dependencies, API, trading engine).

---

## 1. The navigation model in one page

The application has **one screen that runs the product** (`/`) and **four utility routes**.
The seven screens you listed are **not routes**. Six of them are **tabs inside `/`**, drawn by one tab bar. The seventh does not exist.

```
main.tsx
└ AuthWrapper                      gate: read OIDC params, store tokens
  └ App                            router + i18n + StoreProvider + CoreStoreProvider
    └ Layout                       header / body / footer, OIDC redirect gate
      └ <Outlet>
        ├ "/"                → AppRoot → AppContent → Main → TABS (6 screens)
        ├ "/endpoint"        → Endpoint form            ✅ renders
        ├ "/callback"        → OIDC return page         (needs a real login)
        ├ "/free-bots"       → FreeBots standalone      ❌ crashes
        └ "/analysis-tool"   → AnalysisTool iframe      ✅ renders
```

The **five routes** and the **six tabs** overlap on purpose: tab 5 and tab 6 also exist as routes. That duplication is the source of two different behaviours for the same screen.

---

## 2. Complete screen inventory

| # | Screen | Route | Tab | Main source files | Registered in | Runtime status |
|---|---|---|---|---|---|---|
| 1 | Dashboard | none | 0 | `src/pages/dashboard/dashboard.tsx`, `cards.tsx`, `info-panel.tsx`, `bot-list/*`, `announcements/*` | `src/pages/main/main.tsx` (tab 0) | Implemented, **not visible** (blocked by loader) |
| 2 | Bot Builder | none | 1 | `src/pages/bot-builder/bot-builder.tsx`, `workspace-wrapper.tsx`, `toolbox/*`, `toolbar/*`, `quick-strategy/*` | `src/pages/main/main.tsx` (tab 1) + `src/app/app-content.jsx` renders `<BotBuilder />` outside the Tabs | Implemented, **not visible** (blocked by loader) |
| 3 | Charts | none | 2 | `src/pages/chart/chart.tsx`, `chart-wrapper.tsx`, `chart-modal/*`, `toolbar-widgets.tsx` | `src/pages/main/main.tsx` (tab 2, lazy) | Implemented, **not visible** |
| 4 | Tutorials | none | 3 | `src/pages/tutorials/tutorials.tsx`, `tutorials-tab-desktop.tsx`, `tutorials-tab-mobile.tsx`, `guide-content/*`, `faq-content/*`, `dbot-tours/*` | `src/pages/main/main.tsx` (tab 3, lazy) | Implemented, **not visible** |
| 5 | Free Bots | `/free-bots` **and** tab 4 | 4 | `src/pages/free-bots/index.tsx` + 12 XML in `public/bots/` | `src/app/App.tsx` (route) and `src/pages/main/main.tsx` (tab, lazy) | Route **broken**, tab not visible |
| 6 | Analysis Tool | `/analysis-tool` **and** tab 5 | 5 | `src/pages/analysis-tool/index.tsx` (iframe → `bot-analysis-tool-belex.web.app`) | `src/app/App.tsx` (route) and `src/pages/main/main.tsx` (tab, lazy) | Route **works**, tab not visible |
| 7 | About Builders | **none** | **none** | **no file** | **nowhere** | **Genuinely missing** |

**About Builders does not exist in this repository.** A case-insensitive search of all source, assets and configuration finds no component, no page, no route, no tab, no menu entry and no translated string for "About Builders" or "Builders" as a page. It must be identified separately (or built as a new page later). It is not a hidden or disabled page.

Bots, stores and strategies are present and untouched: 22 stores (`src/stores/*`), 7 quick strategies (`src/constants/quick-strategies/*`), 5 indicators (`src/external/indicators/indicators/*`), 12 bot templates.

---

## 3. Navigation components

### 3.1 Tab bar — the only way to reach six screens
- `src/components/shared_ui/tabs/tabs.tsx` — renders `<ul class="dc-tabs__list">` with one `Tab` per child that has a `label`; renders only the active child's content.
- `src/components/shared_ui/tabs/tab.tsx` — one tab item.
- `src/pages/main/main.tsx` — declares the six children, their labels, icons and ids (`id-dbot-dashboard`, `id-bot-builder`, `id-charts`, `id-tutorials`, `id-free-bots`, `id-analysis-tool`).
- `src/constants/bot-contents.ts` — `DBOT_TABS` (0–5) and `TAB_IDS`.
- `src/stores/dashboard-store.ts` — holds `active_tab`; writes it to `localStorage.active_tab` (line ~350).

### 3.2 Header
- `src/components/layout/header/header.tsx` — logo, hamburger/menu, platform switcher, login/signup or account area.
- `src/components/layout/header/header-config.tsx` — desktop menu items: **Cashier, Reports, Free Bots, Analysis Tool**; plus **Trader's Hub** and the platform switcher.
- `src/components/layout/header/menu-items/menu-items.tsx` — renders those items **only when the user is logged in**.
- `src/components/layout/header/mobile-menu/use-mobile-menu-config.tsx` — mobile drawer: Deriv.com, Trader's Hub, Trade, Account Settings, Cashier, Reports, theme, Help, Account limits, Responsible trading, chat.

**No header or drawer link points to Dashboard, Bot Builder, Charts or Tutorials.** Those four are reachable only from the tab bar. The header links to the **routes** `/free-bots` and `/analysis-tool`, not to the tabs.

### 3.3 Sidebars
There is no application sidebar. "Sidebar" appears only as:
- the run-panel drawer (`src/components/run-panel/*`),
- the quick-strategy sidebar (`src/pages/bot-builder/quick-strategy/*`),
- unused CSS variables in `src/components/shared/styles/_constants.scss`.

### 3.4 Footer
`src/components/layout/footer/index.tsx` — full screen, language, help, theme, account limits, responsible trading, live chat, server time, network status, and the **Endpoint** link. No tab links.

---

## 4. Live test results

Dev server on port 3000, browser checks:

| URL | Result |
|---|---|
| `/` | Header renders. Body is `.app-root` + `.derivs-loader` with an **empty** message. Still loading after 2+ minutes. Tab bar never appears. |
| `/endpoint` | **Works.** "Change API endpoint / Server / OAuth App ID / Submit" visible. |
| `/analysis-tool` | **Works.** Header + `iframe src="https://bot-analysis-tool-belex.web.app/"`. |
| `/free-bots` | **Crashes.** React Router shows: *"Cannot destructure property 'dashboard' of useStore(...) as it is null."* |
| `/callback` | Loads the callback screen; a real login cannot be simulated here. |

Console (all pages): `manifest.json` 403 (preview proxy only), `oauth.deriv.com/oauth2/sessions/active` CORS block, and repeated `app-config-prod.firebaseio.com` calls.

---

## 5. Why the screens do not appear — exact causes

### Cause A — the six screens are not routes (design, not a bug)
`src/app/App.tsx` registers only `/`, `/endpoint`, `/callback`, `/free-bots`, `/analysis-tool`. Typing `/dashboard`, `/bot-builder`, `/chart` or `/tutorials` gives an empty Layout, because there is no route and no catch-all.

### Cause B — the tab bar only exists inside `Main`, which waits for live market data
`src/pages/main/main.tsx` renders the tab bar. `Main` is rendered by `src/app/app-content.jsx` **only after `is_loading` becomes false**. `is_loading` becomes false only after `retrieveActiveSymbols()` resolves.

**This is the main reason the screens are invisible.** On this network the Deriv socket is blocked, the request never settles, and the loader stays forever.

The exact chain:
1. `app-content.jsx` → `changeActiveSymbolLoadingState()` → `ApiHelpers.instance.active_symbols.retrieveActiveSymbols(true)`.
2. `active-symbols.js` → `await this.trading_times.initialise()`.
3. `trading-times.js` → `await this.ws?.send({ trading_times })` — returns a promise that never settles while the socket is down.
4. `app-content.jsx` has a 10-second watchdog **only in the other branch** (`else`, when the service object is missing). In the branch that actually runs, there is no timeout → `setIsLoading(false)` is never called.

### Cause C — the loader message is blank
`app-content.jsx` line 38: `is_eu_error_loading` starts as `true`, and `getLoadingMessage()` returns `''` while it is true. It only flips after `website_status` arrives, which needs the socket. Result: a silent loader with no text.

### Cause D — `/free-bots` crashes before the store exists
`src/hooks/useStore.tsx`: `StoreProvider` creates the store in `useEffect`, so `useStore()` returns `null` on the first render. `src/pages/free-bots/index.tsx` does `const { dashboard } = useStore();` → TypeError. It is the only route page that destructures the store, so only it crashes. The tab version is safe because it renders after the store is ready.

### Cause E — header "Free Bots" link leads into Cause D
`src/components/shared/utils/routes/routes.ts`: `free_bots: ${origin}/free-bots`. The header menu opens the crashing route.

### Cause F — `isTmbEnabled()` is used as a value, but it is a Promise
`src/components/layout/header/header.tsx`: `const is_tmb_enabled = isTmbEnabled() || window.is_tmb_enabled === true;`
`src/components/layout/header/mobile-menu/use-mobile-menu-config.tsx`: `window.is_tmb_enabled || isTmbEnabled()`.
A Promise is always truthy, so TMB is always treated as enabled and a new Firebase request starts on each render (the repeated calls in the console). This does not hide the tabs, but it corrupts the authentication branch.

### Cause G — no hash synchronisation
`src/pages/main/main.tsx` reads the hash **once** on first render (`init_render`) and writes `#tab` when the tab changes. There is no `hashchange` listener anywhere. Browser Back/Forward and hand-edited `#bot_builder` links do not switch tabs.

### Cause H — no route for tabs 1–4
Because only tab 5 and 6 have routes, a deep link like `/bot_builder` cannot work. The app only understands `/#bot_builder`.

---

## 6. Why it "sometimes" stays on a loading screen when switching pages

Seven different loaders exist, each with its own trigger:

| Loader | File | Shown when |
|---|---|---|
| `SuspenseWrapper` ChunkLoader ("Please wait while we connect to the server…") | `src/app/App.tsx` | The lazy `Layout` chunk is loading, or the route subtree suspends |
| AuthWrapper ChunkLoader ("Initializing…") | `src/app/AuthWrapper.tsx` | Reading OIDC parameters |
| AppRootLoader ("Loading…") | `src/app/app-root.tsx` | TMB check or `api_base.init()` not finished (5 s fallback) |
| AppContent ChunkLoader (blank message) | `src/app/app-content.jsx` | `is_loading` true — **the state seen now** |
| Page ChunkLoader ("Please wait, loading chart / tutorials / free bots / analysis tool…") | `src/pages/main/main.tsx` | Each lazy tab chunk |
| `AuthLoadingWrapper` full-screen `Loader` | `src/components/auth-loading-wrapper/index.tsx` | `isSingleLoggingIn` and TMB off |
| `BlocklyLoading` | `src/components/blockly-loading` | Blockly engine boot |

Switching **between tabs** normally does not restart the global loader — but these actions do a **full page load**, which restarts the entire startup chain and shows the loaders again:
- header links (`/free-bots`, `/analysis-tool`), Endpoint link, Callback return,
- language switch in the footer (`window.location.replace(...)` + `reload()`),
- any OIDC/TMB redirect,
- browser refresh.

On top of that, the Charts tab needs its own socket (`chart-api.js`). If it is closed, the chart stays on its own loading state while the rest of the page works. And when the socket drops, `connectionStatus !== OPENED` stops a running bot and clears the run panel (`src/pages/main/main.tsx`), which looks like a reset.

So: same code path, two different visible outcomes, depending on whether the Deriv socket answers at that moment. Here it never answers, so the loader never ends.

---

## 7. What is hidden by authentication, flags or conditional rendering

| Condition | File | Effect |
|---|---|---|
| `client.should_hide_header` | `header.tsx` | Header disappears for EU / bot-restricted countries |
| `is_logged_in` | `menu-items.tsx` | Desktop menu items (Cashier, Reports, Free Bots, Analysis Tool) hidden when logged out |
| `isAuthenticating / isAuthorizing / isSingleLoggingIn` | `header.tsx` | Login/account area replaced by a loader |
| `common.error` set | `app-content.jsx` | **`AppContent` returns `null` — the whole body disappears, header stays** |
| `is_eu_error_loading` | `app-content.jsx` | Empty loader text |
| Bot-restricted country list | `components/layout/header/utils.ts`, `app-store.ts` | Digital-options error screen replaces the body |
| `is_preview_on_popup`, `active_tour` | `bot-builder.tsx` | Bot Builder hidden in mobile preview / tour mode |
| OIDC gate | `components/layout/index.tsx` | Redirect to Deriv login when `logged_state=true` and no tokens |
| GrowthBook `cs_chat_whatsapp`, Firebase country list | header/footer | Hides WhatsApp and cashier links only |
| No feature flag hides any of the six tabs. | — | — |

Important: the tabs themselves are **not** behind login. A logged-out user should see all six tabs; only the header menu needs a login.

---

## 8. Relationship between the five routes and the six tabs

| Route | Tab equivalent | Relation |
|---|---|---|
| `/` | all six tabs | The route draws the shell; the tabs are internal state, not URLs |
| `/free-bots` | tab 4 | Same component, **different shell**: no Dashboard, no Bot Builder, no run panel; and it crashes (Cause D) |
| `/analysis-tool` | tab 5 | Same component, different shell; works, but the iframe is a third-party site |
| `/endpoint` | — | Utility screen, also linked from the footer |
| `/callback` | — | OIDC return handler only; no header/footer (`Layout` hides them on `/callback`) |

Tab state and URL are only loosely linked: `active_tab` lives in MobX + `localStorage`, the URL carries `#name`, and nothing keeps them in sync on Back/Forward.

---

## 9. Smallest safe corrections (proposed — not applied)

Ordered by effect. None of them changes trading logic, pages, components, routing structure or API integration.

1. **Make the loader time out (restores all six tabs).**
   `src/app/app-content.jsx`, `changeActiveSymbolLoadingState()`: run the existing 10-second watchdog in **both** branches, or wrap `retrieveActiveSymbols()` in `Promise.race` with a timeout that calls `setIsLoading(false)`.
   *Size: ~6 lines. Risk: low. If the socket is slow, the UI opens with empty market lists instead of hanging.*

2. **Stop `/free-bots` from crashing.**
   `src/pages/free-bots/index.tsx`: read the store safely, e.g. `const store = useStore(); if (!store) return null;` and use `store.dashboard`.
   *Size: 2 lines. Risk: low. Alternative (wider blast radius, not recommended): delay children in `StoreProvider`.*

3. **Make the loader message meaningful.**
   `src/app/app-content.jsx`: start `is_eu_error_loading` as `false`, or fall back to a text when it is `true`.
   *Size: 1 line.*

4. **Fix the Promise-as-value check.**
   `src/components/layout/header/header.tsx` and `mobile-menu/use-mobile-menu-config.tsx`: keep the result of `isTmbEnabled()` in state (or use `window.is_tmb_enabled`) instead of calling it during render.
   *Size: ~6 lines per file. Risk: medium (touches the auth branch). Do this after 1 and 2.*

5. **Sync the tab with the URL.**
   `src/pages/main/main.tsx`: add a `hashchange` listener that calls `setActiveTab(GetHashedValue(active_tab))`. Optionally pass `should_update_hash` to `<Tabs>`.
   *Size: ~8 lines. Risk: low.*

6. **Point header links at the tabs (optional).**
   Keep `free_bots` / `analysis_tool` routes as they are, but send the header items to `/#free_bots` and `/#analysis_tool` so users stay inside the tab shell.
   *Size: 2 strings. Risk: low.*

After 1 and 2, the six screens become visible and `/free-bots` becomes reachable. Everything else is polish.

---

## 10. What was verified vs not verified

**Verified by source reading:** every route, every tab, every navigation component, the startup chain, the failure causes, the absence of "About Builders".

**Verified at runtime:** `/endpoint` renders; `/analysis-tool` renders with its iframe; `/free-bots` throws the exact store error; `/` stops at the AppContent loader with an empty message.

**Not verified:** the tab bar was never seen on screen here, because the Deriv WebSocket is blocked in this sandbox and the loader never ends. The tab bar markup is present in `main.tsx` and `tabs.tsx`, but it was not observed in a browser. Login, chart and bot execution are likewise unverified.

---
