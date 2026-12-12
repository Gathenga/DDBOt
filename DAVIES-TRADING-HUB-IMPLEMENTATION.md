# DAVIES TRADING HUB — Implementation Status

Last updated: Phase 3 complete. Phase 2 (OAuth) is postponed to the final phase.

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

### Phases 4 to 12 — not started

Dashboard redesign, bulk trader, risk calculator, trading journal, D-Circles analysis,
AI scanners, manual trader, sound centre, health centre, settings, responsive navigation,
About Builders page.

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

1. Redesign the dashboard and build the 14-item responsive navigation (Phase 4).
2. Continue with Phases 5 to 12 in order.
3. Return to Phase 2 (OAuth) in the final phase: register the Deriv app, set
   `DERIV_APP_ID` and the redirect URI, then add a secure token exchange endpoint.
