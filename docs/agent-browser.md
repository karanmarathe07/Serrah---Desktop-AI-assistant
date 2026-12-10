# Agent Browser in Jarvis

Jarvis can drive web pages itself — read them, click, fill forms, test and debug them — through
[Vercel Agent Browser](https://agent-browser.dev/) (`agent-browser`), a CLI that controls an isolated
Chrome/Chromium over the DevTools protocol. This complements the desktop tools; it does not replace them.

| Need | Tool |
| --- | --- |
| Show the user a page in *their* browser | `open` |
| Read a plain page as text/markdown | `web_fetch` |
| Read, click, fill, test or debug a page (JS apps, forms, after login-free flows) | `browser_*` (this) |
| Work in a native app (Finder/Explorer, Mail, Figma, …) | `act_in_app`, `read_window`, `take_screenshot` |

The automation browser is a **separate Chromium with its own profile**: it never uses the user's Chrome
profile, cookies or logins, and never silently signs in anywhere. If a task needs the user's logged-in
session, use the desktop tools in their browser instead.

## Install and verify

```powershell
npm i -g agent-browser
agent-browser --version          # e.g. agent-browser 0.45.0
agent-browser doctor             # checks the browser download, FFmpeg (for recording), etc.
```

The first `browser_open` downloads Chromium for Agent Browser (~150 MB) and can take a while; after that
launches are fast and reused through a per-session daemon.

Optional, for `browser_record` only: install [FFmpeg](https://ffmpeg.org/) (with libvpx/libx264) and put
it on `PATH`. Everything else works without it; `browser_record` says so when FFmpeg is missing.

### How Jarvis finds it

`resolveAgentBrowser()` in `showcase/tauri/sidecar/agent-browser.mjs` looks, in order:

1. `JARVIS_AGENT_BROWSER` — a path to the executable (a `.js` entry is run with the current Node;
   a Windows `.cmd` wrapper is resolved to its native `.exe`; `.ps1` shims are refused).
   `JARVIS_AGENT_BROWSER=off` turns the feature off entirely.
2. The package next to the running Node (`<node dir>/node_modules/agent-browser`), then the npm
   prefix / `%APPDATA%\npm`, then the usual global locations. On Windows the native
   `agent-browser-win32-<arch>.exe` in the package's `bin/` is preferred.
3. `agent-browser` on `PATH` (again, the native executable, never the `.cmd`).

If nothing resolves, no `browser_*` tools are offered — Jarvis keeps working with its other tools.
Nothing is ever run through a shell: the adapter uses `execFile` with an argument array, so `@refs`,
spaces and quotes in text can't be mangled by PowerShell/`cmd` parsing.

## Architecture

```
model ──► browser_* tool ──► createBrowserTools() ──► createAgentBrowser() ──► execFile(agent-browser …)
                                                   (agent-browser.mjs)         --session jarvis-… --json <command>
```

- **Adapter** (`showcase/tauri/sidecar/agent-browser.mjs`): one session object per chat/agent. Commands on
  a session are **serialized** (a click and the snapshot after it happen in the model's order); different
  agents use different sessions and run in parallel. Every call has a timeout (45 s default; open/screenshot
  60 s, a11y 90 s, an explicit `browser_wait` timeout gets its own budget), bounded output (2 MB), and
  cancellation via the call's `AbortSignal`. The CLI's one-line JSON (`{success, data, error}`) is parsed
  from the last stdout line; `success:false` becomes a readable error. Output shown to the model is clipped
  (snapshots ~45 k chars, reads/eval ~30 k, text reads 60 k).
- **Tools** (`createBrowserTools()`): Zod schemas and handlers with Jarvis's confirm flow for risky clicks
  and sensitive fields. Registered by `createTools()` in `tools.mjs` **only when a browser session is
  asked for and Agent Browser resolves** — `browserSession: 'main'` for the chat (`sidekick.mjs`),
  `browserSession: 'agent-<id>'` for a background agent (`agentrun.mjs`). `createTools()` also returns
  `closeBrowser()`, called when the app quits and when a background agent ends.
- **Sessions**: `--session jarvis-<id>` (`jarvis-main`, `jarvis-agent-a3`, …). Agent Browser keeps a
  daemon per session with separate cookies/storage. `browser_close` ends it; a leftover session can be
  closed by hand with `agent-browser --session jarvis-main close` (list them with
  `agent-browser session list`).

## Tools

Verified against agent-browser 0.45.0. Anything not listed is not a command in that version and is not
offered — notably `react` and `vitals` do not exist there, so there is no React-inspection or
Core-Web-Vitals tool.

| Group | Tools |
| --- | --- |
| Navigate | `browser_open` (url optional, `new_tab`), `browser_back`, `browser_forward`, `browser_reload` |
| Read the page | `browser_snapshot` (refs `@e1`…, interactive by default, `full` for everything), `browser_get` (`title`, `url`, `text`, `html`, `value`, `attr`, `count`, `box`, `styles`) |
| Interact | `browser_click` (button/modifiers/`--new-tab`), `browser_fill`, `browser_type`, `browser_press`, `browser_select`, `browser_wait`, `browser_scroll` |
| Debug | `browser_eval` (JS, result returned), `browser_console`, `browser_errors`, `browser_network` |
| Look | `browser_screenshot` (page or selector), `browser_accessibility_audit` (axe) |
| Manage | `browser_tab` (list/new/select/close), `browser_record` (`start`/`stop`, .webm/.mp4), `browser_close` |

Workflow the model is told to follow: `browser_open` → `browser_snapshot` → act by `@ref` →
`browser_snapshot` again after anything that changes the page (refs go stale). `browser_get` with a
selector keeps reads small; `browser_wait` beats guessing with screenshots after async loads.

## Which agents get which tools

| Agent | Browser tools |
| --- | --- |
| Main chat | all of them |
| maker | all of them (build a page, then test/debug it in the automation browser) |
| researcher | navigate/read/follow: open, snapshot, get, back/forward/reload, click, wait, scroll, tab, close (no typing, no eval, no recording) |
| organizer | none (its work is files and notes) |
| operator | interact: open, snapshot, get, click, fill, type, press, select, wait, scroll, screenshot, tab, close — plus its desktop tools for native apps (no eval/console/network/record/a11y) |

Lite mode never includes browser tools (`lite.mjs`). The classification lives in `TYPE_TOOLS` in
`agents.mjs`; if Agent Browser isn't installed, none of these are offered to anyone.

## Security

- **URLs** go through `checkBrowserUrl()` in `safety.mjs`: `http:`/`https:` only — `javascript:`,
  `file:`, `data:`, other schemes, malformed addresses and links with credentials are blocked.
  Local development addresses (`localhost`, `127.0.0.1`, LAN IPs) **are** allowed here, unlike
  `web_fetch`: the page runs in the agent's own isolated browser, not in the user's Chrome, and testing
  a locally-built page is a core use. Plain addresses are normalized (`example.com` → `https://…`,
  `localhost:3000` → `http://…`).
- **Risky clicks** (delete, pay, send, sign out, … — the `RISKY_CLICK` list) and **password/payment
  fields** ask the user first, by the field's snapshot label. Reading a password/payment field's value
  is refused outright.
- **`browser_eval`** cannot read `document.cookie`, `localStorage`/`sessionStorage`, `indexedDB`,
  credentials or password fields — scripts that try are refused before they run.
- **Secrets never come back**: network headers (request and response) are never returned — only method,
  status, type and the (redacted) URL. Token-looking values are redacted from URLs, console/error text,
  page text and eval results, and secret-named JSON fields are hidden. Typed text is never echoed in
  tool results, and the activity log stores only its length (`redactArgs` in `safety.mjs`).
- **Recording** writes a file, so it needs "Allow File Edits & Commands" on like other file-writing tools, and
  its path goes through `checkWrite` (inside the home folder; overwriting an existing recording outside the
  working folder asks first).

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| No `browser_*` tools at all | Agent Browser isn't installed/found: `npm i -g agent-browser`, or set `JARVIS_AGENT_BROWSER` to its path. `JARVIS_AGENT_BROWSER=off` disables the feature deliberately. |
| First open is slow / fails downloading Chrome | Run `agent-browser doctor`, or `agent-browser open https://example.com` once by hand to fetch the browser, then ask Jarvis again. |
| `browser_record` says FFmpeg is missing | Install FFmpeg (libvpx + libx264) on `PATH`. All other browser tools work without it. |
| "Element not found" / a ref does nothing | The page changed since the snapshot. Call `browser_snapshot` again and use the fresh `@ref`s (or a CSS selector). |
| A wait/select/click times out | The page is waiting on something (a download, a slow API). Widen with `browser_wait`, check `browser_console`/`browser_errors`/`browser_network`, or reload. |
| A session seems wedged | `browser_close`, or by hand: `agent-browser --session jarvis-main close`. |
| The page needs the user's login | The automation browser has no logins by design. Use the desktop tools (`open`, `act_in_app`) in the user's own browser. |

## Extending it

Only expose commands verified against the installed CLI (`agent-browser <command> --help`, then a real run):

1. Add a method to the adapter in `agent-browser.mjs` (argument array, `--session … --json`, timeout,
   redaction/clipping if it returns page data).
2. Add the tool in `createBrowserTools()` with a Zod schema; confirm risky/sensitive actions through the
   `confirm` callback; add slow tools to `SLOW_TOOLS` in `tools.mjs`.
3. Classify it for agents in `agents.mjs` (`TYPE_TOOLS`) with a glyph in `GLYPH`, and redact secret-bearing
   arguments in `redactArgs` (`safety.mjs`) if it takes typed text or URLs with tokens.
4. Cover it in `test/browser.test.mjs` (fake CLI) — and a live step when it touches a real page.

Not implemented, deliberately: React DevTools-style inspection and Web Vitals (not commands in 0.45.0),
MCP serving (the sidecar's native tools are the interface), cookie/profile import or persistent sign-in,
and file upload/download tools.

## Tests

```powershell
cd showcase\tauri\sidecar
node test/browser.test.mjs        # fake-CLI unit/integration + wiring; live local-page pass if installed
$env:JARVIS_BROWSER_LIVE = 'off'  # skip the live pass
node test/agents.test.mjs; node test/toolschema.test.mjs; node test/safety.test.mjs
```

The live pass serves a controlled page on `127.0.0.1` (ephemeral port) and drives the real CLI through
open/snapshot/fill/click/select/type/eval/console/network/screenshot/tabs/back/forward/a11y and the
failure paths. If Agent Browser (or its Chrome) isn't available, it reports itself skipped; the fake-CLI
tests still pin the argument arrays, session isolation, serialization, redaction and confirm behaviour.
