# DAVIES TRADING HUB — Implementation Status

Last updated: Phase 1 complete, Phase 2 started.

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

### Phase 2 — Account and authentication (started)

- `DERIV_APP_ID` environment variable added (`rsbuild.config.ts`,
  `src/components/shared/utils/config/config.ts`). Fallback to the current ids.
- Not done: full OAuth Authorization Code + PKCE flow, token exchange on a backend,
  account switching, balance display, five-currency display conversion.

Blocker: the owner must register a Deriv OAuth application and supply the client id and
the exact redirect URI. The current repo has no backend, so the code exchange step needs
a small server or a serverless function. Nothing secret can live in the browser.

### Phases 3 to 12 — not started

Theme engine, dashboard redesign, bulk trader, risk calculator, trading journal,
D-Circles analysis, AI scanners, manual trader, sound centre, health centre, settings,
responsive navigation, About Builders page.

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

1. Register the Deriv OAuth application; set `DERIV_APP_ID` and the redirect URI.
2. Add a minimal secure token exchange endpoint.
3. Build the shared theme engine and settings store (Phase 3).
4. Redesign the dashboard and build the responsive navigation (Phase 4).
5. Continue with Phases 5 to 12 in order.
