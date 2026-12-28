# Power Mode Typer - Developer Guide

> **本文件是唯一的开发主文档**（CLAUDE.md 只留指向这里的指针）。
> 所有项目文档改动只需要维护这一个文件。

**Startup:** `docker compose up -d --build` (do NOT use npm)

## Project Overview
Gamified text editor with particle effects, screen shake, and combo tracking. Built with React 19, TypeScript, Tailwind CSS.

## Core Features
- **Multi-Page Documents**: Google-Docs-mobile-style bottom rail — add/switch/rename/delete pages (see "Multi-Page Documents" section)
- Particle System (canvas-based, spawns at caret position)
- Screen Shake (intensity scales with combo count)
- Combo System with Dynamic HUD (follows cursor position)
- 4 Themes: Mesh (default, animated Paper Shaders MeshGradient background reacting to typing), Retro Terminal, VS Code, Modern Wild White
- Markdown Preview, Copy to Clipboard, Send to Server
- **Markdown stack**: `react-markdown` + `remark-gfm` (tables/strikethrough/task lists) + `rehype-raw` + `rehype-highlight` (syntax colors in `index.html` per theme); ```mermaid fences render via `components/MermaidDiagram.tsx` (zoom/fullscreen viewer). Preview only mounts in preview mode (typing performance).
- **User Authentication**: Login/logout with NextAuth 5 credentials provider
- **Multi-Device Sync**: Real-time sync via WebSocket (requires login)
- **Line-Number Gutter**: left gutter in edit mode; numbers only on non-empty lines, wrap-aware (hidden mirror div measures per-logical-line height), scroll-synced with the textarea
- **Effects Toggle**: settings panel "Power Mode / Plain Mode" switch (`config.effectsEnabled`, persisted in localStorage `powerConfig`) disables shake/combo/particles/HUD for a plain editing experience
- **Mesh Color Settings**: settings panel "COLORS" section (mesh theme only): four `<input type="color">` pickers (1 = base background, 2–4 = moving gradient spots) + a "TEXT" picker (editor text color) + a Reset button; palette edits apply imperatively via `setUniforms`, all values persist in localStorage `powerConfig.meshColors` / `powerConfig.meshTextColor`; loaded values are sanitized (`sanitizeMeshColors` / `sanitizeHexColor` in `App.tsx` — malformed values fall back to defaults)
- **AI Text Completion** (login-only, default off): DeepSeek FIM ghost-text suggestions while typing — see the "AI Text Completion" section below
- **Text-to-Speech** (login-only): speaker button reads the current page aloud via free Microsoft Edge TTS (no API key) — see the "Text-to-Speech" section below
- Responsive Design

## Tech Stack
- React 19 + TypeScript
- Tailwind CSS (CDN) + Lucide React Icons
- HTML5 Canvas for particles (`requestAnimationFrame`)
- WebGL shaders: `@paper-design/shaders` **exact pin `0.0.84`** (MeshGradient for the mesh theme)
- CSS Keyframes for UI shake
- Deployment: Docker + Nginx (multi-stage build)

## Core Architecture

### State Management (App.tsx)
- Uses `useState` + `useRef` for performance
- **Critical:** Particles stored in `particlesRef.current` NOT `useState` to avoid render cycle overhead
- Key state: `pages` + `activePageId` (multi-page documents), `combo`, `config`, `caretY`, `hudSide`
- **`text` is derived**, not stored: `activePage.content`. Update page content ONLY via `updateActiveContent()` — there is no `setText` anymore
- **Authentication state**:
  - `user: User | null` - Current logged-in user (null if not authenticated)
  - `showLoginModal: boolean` - Controls login modal visibility
  - `loginForm: { email, password }` - Login form input values
  - `loginError: string` - Error message to display in modal
  - `isLoggingIn: boolean` - Loading state during login process

### Authentication System
**NextAuth 5 Credentials Provider** with localStorage session persistence:

**Login Flow:**
1. User clicks Lock icon → modal opens
2. Fetch CSRF token from `/api/auth/csrf`
3. Submit email/password to `/api/auth/callback/credentials` with `redirect: 'manual'`
4. Request includes: `{csrfToken, email, password}` (form-encoded)
5. Check for `opaqueredirect` response type or 302/301 status (indicates success)
6. On success, fetch user session from `/api/auth/session`
7. Backend sets HttpOnly session cookie
8. User info stored in `localStorage` for session persistence
9. Modal closes, Send button becomes visible

**No Page Redirect:**
- Login completes without page refresh using `redirect: 'manual'`
- Prevents NextAuth from redirecting to wrong URL
- Session fetch happens client-side after successful login

**Session Management:**
- On app mount: check `localStorage` for stored user data
- On logout: clear `localStorage` and call `/api/auth/signout` with callbackUrl
- Send API requires authentication (401 triggers re-login prompt)
- All authenticated requests use `credentials: 'include'` to send cookies

**User Data Structure:**
```typescript
interface User {
  id: string;        // User ID (string for NextAuth)
  email: string;     // User email (used for login)
  name?: string;     // Optional display name
}
```

**UI Components:**
- **Login Button**: Lock icon (logged out) → Display name or email + X icon (logged in)
  - Shows `user.name` if available, otherwise `user.email`
- **Send Button**: Only visible when `user` state exists
- **Undo Button**: Only visible when `user` state exists, requires authentication
- **Sync Status**: Status dots only, no cloud icon (only visible when logged in)
  - Green: Connected, Red: Disconnected, Yellow (pulsing): Pending changes
- **Workspace Dropdown** (FolderKanban icon, logged in): WhiteNote send-target picker for `/api/messages` (`hooks/useWorkspaces.ts`), custom themed fixed-position popup
- **Header Toolbar**: single line on all viewports; on narrow screens it scrolls sideways (swipe) instead of wrapping, and pins to the right edge (`.header-tools` CSS in `index.html`)
- **Login Modal**: Email input (not username), theme-specific styling, backdrop blur, Enter key support
  - Terminal theme: `[ LOGIN ]` header, electronic blue borders
  - VS Code theme: Clean dark modal with blue accents
  - Modern theme: White modal with gold borders

### Caret Tracking (utils/caret.ts)
Uses **Mirror Div Strategy** to get exact cursor position:
1. Creates hidden `<div>` copying textarea's computed styles
2. Inserts text up to cursor (`selectionStart`)
3. Appends `<span>` for cursor
4. Calculates span coordinates relative to viewport

### Dynamic HUD
- Vertical: Follows `caretY`
- Horizontal: Flips side based on cursor X position (left 50% → shows right, right 50% → shows left)

## Multi-Page Documents（多页面）

Google-Docs-mobile-style bottom page rail: edit several pages in one session and switch between them from the footer.

**Data model** (`types.ts`): `EditorPage { id, title, content }`. App keeps `pages: EditorPage[]` + `activePageId`; `text` is derived from the active page so copy/send/preview/gutter/char-count keep working unchanged.

**UI** (`components/PageRail.tsx`):
- Footer in the body flex column (below `<main>`, `<main>` is `flex-1 min-h-0` and shrinks to make room)
- **Collapsed by default**: a small chevron toggle sits bottom-center of the screen; tap to expand (chevron flips to down and moves above the rail, centered), tap again to collapse. Purely manual — independent of the mobile soft keyboard; state resets to collapsed on reload
- Expanded: horizontally swipeable row of page cards (title + first-line preview) + trailing borderless **+** button → new page appended at the end and activated; expanding the rail or adding a page scrolls to the trailing **+** button; switching pages scrolls the selected card into view
- Tap card → switch page (textarea scroll + gutter transform reset to top)
- Pencil on the active card → inline rename (Enter/blur commits, Esc cancels, empty titles rejected)
- Trash on the active card → two-tap confirm (2.5s window); the only remaining page can't be deleted; deleting the active page activates the nearest neighbor
- Theme styling follows the 4 themes like every other surface; `.page-rail` CSS in `index.html` mirrors the header-toolbar swipe pattern

**Persistence & sync** (`utils/pages.ts`):
- Pages persist to localStorage `crazytypewriter_pages_v1` (works logged-out; also the local cache when logged in)
- The whole collection is serialized as a tagged JSON envelope `{"type":"crazytypewriter/pages","v":1,"pages":[…]}` and travels through the **existing single-document sync channel** — the sync server stores content as an opaque string, so zero backend changes
- Legacy plain-text server content (pre-multi-page documents) is auto-detected (envelope parse fails) and lands in the active page
- Undo restores the previous server version of the whole collection (same envelope rules)
- Limits: `MAX_PAGES` = 50; default titles `Page N` continue from the highest N already present (stays unique after deletions)

## AI Text Completion（AI 补全）

DeepSeek FIM (Fill-In-the-Middle) ghost-text completion for prose: pause while typing and a dimmed suggestion appears inline at the caret; **Tab** accepts, **Esc** dismisses, caret movement / clicking elsewhere dismisses. Default **off**; the sidebar "AI COMPLETION" toggle only renders for logged-in users.

**Login gating is enforced twice:**
1. Frontend: the toggle is rendered only when `user` exists, and the hook's `enabled` flag is `config.aiComplete && !!user` — guests never fire requests
2. Backend: `POST /api/ai/complete` runs `validateSession` (identity from the verified WhiteNote session cookie only) — guests and expired sessions get 401

**Architecture (key must never reach the browser bundle):**
- `sync-server/src/routes/ai.ts` — the ONLY place the DeepSeek key is used (`DEEPSEEK_API_KEY` env, injected via docker-compose into the sync-server container). Forwards `{prompt, suffix}` to `https://api.deepseek.com/beta/completions` (model `deepseek-flash`, override with `DEEPSEEK_MODEL`), returns `{text}`. Server-side caps: prompt tail 4000 chars / suffix head 1200 chars / `max_tokens` 64 / upstream timeout 8s; per-user throttle: sliding 30 req/min + 1 concurrent request (429 otherwise); upstream error bodies are never echoed (generic 502)
- `nginx/default.conf` — `location /api/ai/` proxies to `sync-server:3001` (legacy identity headers blanked, same as the sync location)
- `hooks/useAiComplete.ts` — debounce (600ms) + fetch + accept/dismiss state. `request()`/`accept()` read value + caret from the **live textarea element**, never from the React closure (the notifyInput closure is created in the render before the last keystroke's commit — a captured `text` lags one keystroke behind). Apply-time guards: document unchanged + caret still collapsed at the captured offset, else the suggestion is dropped. IME compositions (`setComposing`) pause the whole flow
- Ghost overlay (`App.tsx` + `.ai-ghost-overlay*` CSS in `index.html`) — an absolutely positioned mirror of the textarea's box model (same hand-written font class, `config.fontSize`, identical padding incl. gutter inset, `line-height: 1.625`); renders `text.slice(0, caret)` as a transparent span followed by the dimmed suggestion, so wrapping matches the textarea pixel-for-pixel; `scrollbar-gutter: stable` reserves the same room as the textarea's scrollbar; scroll-synced via `scrollTop` in the textarea's `onScroll` + on mount
- Accept chip ("Tab ⇥", bottom-left of the editor box) — tap-friendly accept for touch devices that have no Tab key
- Setting: `config.aiComplete` in localStorage `powerConfig` (default `false` in `DEFAULT_CONFIG`); a 401 surfaces "Login required for AI completion" under the toggle for 4s


## Text-to-Speech（语音朗读）

The speaker button in the header plays or pauses the current page. The settings sidebar also provides play, pause, previous sentence, next sentence, and skip to the next non-empty spoken line. Navigation highlights its destination and waits for Play; Pause fades the highlight out and preserves the audio position for resume. Active and selected sentences have black backgrounds and white text in all four themes, in both the editor and Markdown preview. Requires login. Backed by Microsoft Edge's Read Aloud endpoint through the `node-edge-tts` npm package — **free and keyless**, no API key or env var needed. Upstream is an unofficial Microsoft service: if it changes/breaks, the endpoint answers 502 and the feature degrades harmlessly.

**Login gating is enforced twice:**
1. Frontend: the speaker button (header) and "TEXT TO SPEECH" settings group render only when `user` exists; `useTts`'s `enabled` flag is `!!user` and the hook stops playback on logout
2. Backend: `POST /api/tts/speak` runs `validateSession` — guests and expired sessions get 401

**Architecture:**
- `sync-server/src/routes/tts.ts` — `POST /api/tts/speak` with `{ text, voice? }` → `audio/mpeg` bytes. Voice allowlist (`TTS_VOICES`: 5 zh-CN neural voices + `en-US-AriaNeural`; unknown voice falls back to `zh-CN-XiaoxiaoNeural`), text capped at 1000 chars per chunk, upstream timeout 15s, per-user throttle 60 req/min + 1 in-flight (429 otherwise), same Origin allowlist guard as `routes/ai.ts`; upstream error bodies are never echoed (generic 502)
- `nginx/default.conf` — `location /api/tts/` proxies to `sync-server:3001/api/tts/` (identity headers blanked; `proxy_read_timeout 30s`)
- `hooks/useTts.ts` — plays sentences through one shared `Audio` element with next-chunk prefetch, revokes blob URLs, and resets on page switches and logout. When the current page changes, including after sync, playback restarts from the same sentence if it can still be identified in the updated text. Paused and selected sentences keep their position and wait for Play. If the sentence disappears, playback stops. Switching voices during playback restarts the current sentence with the new voice. While paused or after selecting a sentence, switching voices keeps that position and waits for Play. HTTP errors clear after 5s.
- `utils/ttsText.ts` — strips Markdown syntax while tracking source ranges and original line numbers. Long sentences use multiple audio requests of up to 1000 characters without changing the highlight or navigation unit.
- `App.tsx` and `utils/ttsPreview.ts` — the editor mirrors the textarea for the highlight and keeps it aligned on scroll. The Markdown preview uses source offsets in its rendered text nodes. Both follow the highlighted sentence as playback advances.
- Setting: `config.ttsVoice` in localStorage `powerConfig` (default `zh-CN-XiaoxiaoNeural`, sanitized against `TTS_VOICES` on load). Keep the voice list in sync between `hooks/useTts.ts` and `sync-server/src/routes/tts.ts`.

## Theme System
Four themes in cyclic rotation: Mesh → Terminal → VS Code → Modern → Mesh
- **Mesh (default):** Animated WebGL MeshGradient background (Paper Shaders) that reacts to typing; main surfaces are transparent so the gradient shows straight through, all main-UI text color user-settable (default ice blue), no CRT effects
- **Terminal:** Electronic blue (#00BFFF) monochrome, CRT effects, block cursor
- **VS Code:** Dark theme, clean flat design, thin cursor
- **Modern:** White background, neon pink/cyan/yellow accents, random particle colors

**Mesh theme implementation:**
- `components/MeshBackground.tsx` — full-viewport background layer (fixed, z-0). Mounts the **vanilla** `ShaderMount` from `@paper-design/shaders` (pinned exact `0.0.84`; upstream ships breaking changes under 0.0.x) with `meshGradientFragmentShader` — not the React wrapper, which rebuilds uniforms on every prop change
- Keystrokes bump `typingEnergyRef` (0..1, +0.12 per key, ~450ms half-life decay in a rAF loop). Energy drives `speed` / `u_distortion` / `u_swirl` via imperative `setSpeed()` / `setUniforms(partial)` — typing never re-renders React. The bump happens in `handleInput` **before** the `effectsEnabled` gate, so the background responds in Plain Mode too
- WebGL2 unavailable → `ShaderMount` constructor throws → static CSS gradient fallback (`.mesh-fallback` in `index.html`); the fallback gradient is rebuilt inline from the current palette, so user color edits show there too
- Palette: default `MESH_DEFAULT_COLORS` (exported from `MeshBackground.tsx`, index 0 = base, 1–3 = spots); user-adjustable via the config sidebar (see Mesh Color Settings above), applied through the `colors` prop → `setUniforms({ u_colors, u_colorsCount })`
- `prefers-reduced-motion: reduce` → shader mounted with `speed 0` + fixed frame (no rAF loop, no typing reaction)
- ShaderMount pauses itself when the tab is hidden or the layer leaves the viewport (library behavior)
- Mesh UI surfaces use hand-written classes in `index.html` (`.mesh-btn`, `.mesh-box`, `.mesh-range`, `.mesh-scrollbar`, `.mesh-panel`, `.mesh-item-*`, `.mesh-markdown-preview`, `.login-*-mesh`) — same rule as `bg-terminal-green`: dynamically rendered rows must not rely on Tailwind CDN runtime generation
- **Transparent main surfaces:** editor box (`.mesh-box` = outline only), header, page rail, and rail cards have **no fill** — the animated gradient is the background everywhere (owner request). Only overlays that must stay readable over arbitrary content keep a fill (config sidebar, workspace dropdown `.mesh-panel`, login modal). Markdown preview headings/blockquote inherit the text color (`color: inherit`)
- **UI text color** (`meshTextColor`, hex, default `#9fd8ff`): fifth picker labeled "TEXT" in the COLORS section; applies to **all main-UI text** — header (POWER title, MAX STREAK, username, all tool icons), page rail (cards, rename input, chevron/add/action buttons), editor + preview, line-number gutter. Mechanism: the app container carries the color as an inline style and every mesh surface inherits (no Tailwind text-color classes; `.mesh-btn` is `color: inherit`); dim variants use `opacity-*` instead of separate colors, so the whole chrome follows one setting. Persisted in localStorage `powerConfig.meshTextColor`, sanitized on load (`sanitizeHexColor` in `App.tsx` — single `#rrggbb` or fallback). Reset colors restores palette + text color together. Excluded (solid panels keep fixed colors): config sidebar (`.mesh-sidebar` re-pins the inherited color to `#9fd8ff`), workspace dropdown, login modal, and the level-reactive combo HUD (follows `MESH_LEVEL_COLORS` like the particles)
- **No `backdrop-filter` on touch-scrollable surfaces** (header toolbar, page rail + cards, editor box): blurred layers break touch dragging (reproduced: same CDP touch drag scrolled the terminal rail but not the blurred mesh rail). These surfaces rely on the plain `overflow-x: auto` pattern shared by all themes (`.header-tools` / `.page-rail` in `index.html`). Blur stays only on static overlays without scrollable content (config sidebar, login modal)

**Implementation (all themes):**
- `themeMode` state: `ThemeMode = 'mesh' | 'terminal' | 'vscode' | 'modern'` (defined in `types.ts`, shared with components); initial value `'mesh'`, not persisted (resets to Mesh on reload)
- Theme-specific color arrays: `MESH_LEVEL_COLORS`, `TERMINAL_LEVEL_COLORS`, `VSCODE_LEVEL_COLORS`, `MODERN_LEVEL_COLORS`
- Helper function: `getLevelColors(theme, level)`
- Theme flags: `isMesh`, `isTerminal`, `isVSCode`, `isModern`
- Modern theme uses `MODERN_NEON_COLORS` for random particles regardless of power level

## Power Levels (Combo Thresholds)
| Level | Threshold | Effects |
|-------|-----------|---------|
| None | 0-9 | Minimal effects |
| Power | 10-29 | Light screen shake |
| Super Power | 30-59 | Moderate shake |
| Many Power | 60+ | Intense shake + "use with caution" warning |

Colors differ per theme (electronic blue/blue/neon), Modern theme has expanded neon palette at higher levels.

## Key Files
- `App.tsx` - Main component, state management, particle physics, NextAuth authentication logic
- `types.ts` - TypeScript interfaces (PowerConfig, Particle, User, EditorPage, SyncStatus, ThemeMode)
- `utils/caret.ts` - Cursor position tracking
- `utils/pages.ts` - Multi-page envelope serialization/parsing + localStorage persistence
- `hooks/useAiComplete.ts` - AI ghost-text completion hook (debounce/fetch/accept)
- `sync-server/src/routes/ai.ts` - DeepSeek FIM proxy (login-gated, key stays server-side)
- `hooks/useTts.ts` - Text-to-speech hook (chunking/fetch/sequential audio playback)
- `sync-server/src/routes/tts.ts` - Edge TTS proxy (login-gated, keyless)
- `utils/mermaidViewer.ts` - Plain-DOM mermaid renderer with zoom/pan/fullscreen (mermaid v12, dynamic import)
- `components/MermaidDiagram.tsx` - React wrapper for mermaidViewer, wired via ReactMarkdown `pre` override
- `components/PageRail.tsx` - Bottom multi-page switcher (add/switch/rename/delete)
- `hooks/useSync.ts` - WebSocket sync hook
- `hooks/useWorkspaces.ts` - WhiteNote workspace selector (send target)
- `nginx/default.conf` - SPA routing + API proxy (`/api/` → external server via `POST_HOST` env var)
- `docker-compose.yml` - Port mapping `5111:80` (untracked local `compose.override.yaml` may remap, e.g. 15111)

## Important Development Notes

### Subagent Concurrency Limit (hard rule)
- **Due to token plan rate limiting, dispatch at most 4 subagents at a time** (≤ 4 concurrently alive Agent tasks)
- More than 4 tasks must run serially in batches: wait for the previous batch to complete before dispatching the next one

### Security Hardening
- **nginx upstream TLS verification** (`nginx/default.conf`): all three external proxy locations (`/api/auth/`, `/api/messages`, `/api/workspaces`) set `proxy_ssl_verify on` + system CA bundle + `proxy_ssl_verify_depth 2`. Requires `POST_HOST` to be `https://` and a publicly trusted upstream certificate — upstream is `https://whitenote.goldierill.com` (migrated from `whitenote.goldie-rill.top`). With an `http://` POST_HOST (local dev tunnel) the directives are inert.
- **CORS fail-closed** (`sync-server/src/server.ts`): an unset/empty `CORS_ORIGIN` disables CORS entirely (same-origin needs no CORS headers) instead of falling back to `*` with `credentials: true`.
- **Undo CSRF backstops** (`sync-server/src/routes/documents.ts`): `POST /api/sync/documents/undo` requires the request `Origin` to be in the `CORS_ORIGIN` allowlist (browsers always send Origin on POST) and a `Content-Type: application/json` body (HTML forms can't send JSON). The client sends `body: '{}'` accordingly.
- **No client-asserted identity anywhere**: the socket handshake sends no `auth` payload (`hooks/useSync.ts`), the undo call sends no `x-user-id`/`x-username` (`App.tsx`), and nginx blanks those legacy headers (`proxy_set_header x-user-id ""`). Identity is derived solely from the verified session cookie (`sync-server/src/middleware/authMiddleware.ts`).
- **Markdown preview sanitization** (`App.tsx`): plugin order is `rehypeRaw → rehypeSanitize (extended GitHub schema) → rehypeHighlight`. Raw HTML in markdown is sanitized (script/iframe/srcdoc/on*-handlers dropped); `language-*` classes on code fences survive (mermaid detection + highlight still work — highlight runs after sanitize so its hljs classes are never stripped).
- **No build-time API keys**: `vite.config.ts` has no `define` block — API keys must never be inlined into the public bundle.

### Performance
- Particles MUST use `particlesRef.current` - never `useState` (causes input lag)
- `utils/caret.ts` DOM read/write is expensive - keep efficient
- Avoid heavy computations in `handleInput` (high-frequency keydown events)

### Adding New Themes
1. Update `ThemeMode` type in `types.ts`
2. Create color constant array (e.g., `NEWTHEME_LEVEL_COLORS`, `NEWTHEME_NEON_COLORS`)
3. Update `getLevelColors()` and all color helper functions
4. Add theme flag and update all conditional rendering (including `components/PageRail.tsx`)
5. Update theme toggle button logic
6. Add CSS styles in `index.html` (cursor, buttons, scrollbar, markdown preview)
7. **Add login modal CSS classes** for the new theme:
   - `.login-modal-{themename}` - Main modal container
   - `.login-header-{themename}` - Modal header
   - `.login-input-{themename}` - Email/password input fields
   - `.login-btn-{themename}` - Login button
   - `.login-error-{themename}` - Error message display

### Adding New Levels
1. Update `PowerLevel` enum in `types.ts`
2. Update `LEVEL_COLORS` and `COMBO_THRESHOLDS` in `App.tsx`
3. Add shake keyframe in `index.html` if needed

### Layout Changes
- Main container uses `relative`, HUD uses `absolute`
- Body flex column: header → `<main>` (`flex-1 min-h-0`) → `PageRail` footer; the editor wrapper is `h-full` inside `<main>`
- Watch `scrollTop` and `window.scrollY` interactions when modifying layout

### Authentication Security
**DO:**
- Use `credentials: 'include'` for all authenticated requests (enables cookie handling)
- Use `redirect: 'manual'` in fetch to prevent NextAuth from redirecting to wrong URL
- Check `response.type === 'opaqueredirect'` or status 302/301 to detect successful login
- Store only non-sensitive user info in `localStorage` (`{id, email, name}`)
- Use `type="email"` for email inputs and `type="password"` for password inputs
- Let browser handle HttpOnly cookies automatically
- Always fetch CSRF token before submitting login credentials

**DON'T:**
- Store passwords or session tokens in `localStorage` (security risk)
- Manually extract or set cookies in JavaScript
- Send credentials in URL parameters
- Log passwords to console
- Follow NextAuth's redirects automatically (causes navigation to wrong URL)

**Error Handling:**
- Invalid credentials: Show error message in modal (don't close modal)
- Network errors: Show "Network error. Please try again." message
- Session expired (401): Clear localStorage, show login modal with error
- CSRF token fetch failure: Show "Network error" message
- Session fetch after login: Show error but keep user in logging-in state

**API Endpoints:**
All proxied through nginx to `https://whitenote.goldierill.com`:

- `GET /api/auth/csrf` - Get CSRF token for login
- `POST /api/auth/callback/credentials` - Submit login credentials
- `GET /api/auth/session` - Get current user session
- `POST /api/auth/signout` - Logout user
- `GET /api/workspaces` - List WhiteNote workspaces (send targets)
- `POST /api/messages` - Send message (requires authentication)
- `POST /api/sync/documents/undo` - Undo to previous document version (requires authentication)
- `POST /api/ai/complete` - DeepSeek FIM completion proxy (requires authentication; `{prompt, suffix}` → `{text}`)
- `POST /api/tts/speak` - Edge TTS speech proxy (requires authentication; `{text, voice?}` → `audio/mpeg`)

## Multi-Device Real-Time Sync

**Architecture:** WebSocket-based real-time synchronization (similar to Google Docs)

### How It Works
When 2+ devices login with the same account:
1. **Auto-sync**: Content syncs automatically after typing stops (configurable debounce, default 1.5s)
2. **Real-time updates**: WebSocket pushes changes instantly to other devices
3. **Persistence**: Content saved to SQLite database, survives browser closure
4. **Conflict resolution**: Optimistic locking with version numbers (Last-Write-Wins)

The synced `content` string is the multi-page JSON envelope (see "Multi-Page Documents"); the server treats it as opaque.

### Tech Stack
- **Backend**: Node.js + Express + Socket.io + SQLite (sql.js)
- **Frontend**: socket.io-client + custom `useSync` hook
- **Deployment**: Docker container at `sync-server:3001`

### Key Files
- `sync-server/` - Backend sync service
  - `src/config/database.ts` - SQLite database management
  - `src/models/UserDocument.ts` - Document model with version tracking
  - `src/socket/index.ts` - WebSocket event handlers
  - `src/services/syncService.ts` - Sync logic and conflict resolution
  - `src/routes/documents.ts` - REST API endpoints
- `hooks/useSync.ts` - React hook for WebSocket connection and sync logic
- `nginx/default.conf` - WebSocket proxy configuration (`/socket.io/`)

### Configuration
Environment variables (`.env`):
- `VITE_SYNC_DEBOUNCE_MS` - Debounce delay in ms (default: 1500)
  - Controls how long after typing stops before auto-sync
  - Lower values = faster sync but more server requests
  - Higher values = less frequent sync but better performance
- `DEEPSEEK_API_KEY` - DeepSeek API key for AI text completion (sync-server only; empty/unset → the endpoint answers 503 and the feature is dead but harmless)

### WebSocket Events
**Client → Server:**
- `content:update` - Send updated content (pages envelope) with version
- `sync:request` - Request current document content

**Server → Client:**
- `content:loaded` - Initial document content on connection
- `content:updated` - Real-time update from another device
- `sync:success` - Update successful, includes new version
- `sync:conflict` - Version conflict detected
- `sync:error` - Sync operation failed

### Sync Status Indicators
Visual feedback in header (visible when logged in):
- **Green dot** - Connected to sync server
- **Red dot** - Disconnected from server
- **Yellow dot (pulsing)** - Pending changes waiting to sync
- **Dots pulse** - Currently syncing
- **Refresh Button** (RefreshCcw icon, logged in) - Force-reconnect a dead socket and pull latest content (`refreshSync` in `useSync`); connection also auto-revives on tab visibility change / network recovery (`visibilitychange` + `online` listeners; `reconnectionAttempts: Infinity`)

### Important Implementation Notes
**Critical: Stable Function References**
- All callbacks passed to `useSync` MUST be wrapped in `useCallback`
- Prevents WebSocket reconnection on every render
- `applySyncedContent` (App.tsx) resolves the target page via `activePageIdRef` instead of closing over state, precisely so its identity never changes
- Example: `const applySyncedContent = useCallback((content) => { … }, []);`

**Device Identification:**
- Each device gets unique ID stored in `localStorage` (`sync_device_id`)
- Prevents sync loops when receiving own updates
- Generated automatically on first visit

**Conflict Detection:**
- Client sends content with current version number
- Server checks version before updating
- Mismatch returns conflict error with server content
- Current implementation: Server wins (can be enhanced with user prompt)

**Performance:**
- Debouncing reduces server load significantly
- WebSocket connection persists for duration of session
- Updates only triggered on text changes, not every keystroke

## Android APK（安卓打包）

APK 是线上站点的全屏 WebView 壳（Capacitor remote-URL mode），启动即加载 `https://typer.goldierill.com/`。网页版 / Docker / nginx 零改动——所有 API 都是同源相对路径，NextAuth Cookie 与 socket.io 在 WebView 里照常工作。

**新增文件：**
- `capacitor.config.ts` — appId `top.goldierill.crazytypewriter`、`server.url` 指向线上站点、SystemBars 深色
- `mobile-www/` — Capacitor 必需的 webDir 占位页（实际不显示）
- `android/` — 生成的安卓工程（manifest 已加 `adjustResize` 软键盘适配）
- `scripts/generate-android-icons.py` — 用 Pillow 重画全部 mipmap/启动图（站点蓝 #25AEF3 + 白色键盘图形）

**构建（一次性环境：JDK 21 + Android SDK `/root/Android/Sdk`）：**
```bash
python3 scripts/generate-android-icons.py   # 仅图标改动时需要
cd android && ./gradlew assembleRelease
# 产物: android/app/build/outputs/apk/release/app-release.apk
```

**升级发新版的两个硬性要求：**
1. 用**同一个 keystore** 签名：`android/crazytypewriter.keystore` + `android/keystore.properties`（均已 gitignore，**务必离线备份**；丢失则手机必须卸载重装才能装新版）
2. `android/app/build.gradle` 里 `versionCode` 递增（1 → 2 → …）
