# OpenUI primary frontend

OpenUI is the primary chat-first interface for the built OMH desktop and local dashboard, with black and neon purple styling. There is no classic dashboard or fallback: `/classic` returns 404, and if the OpenUI build is missing the dashboard returns 503.

It uses the OpenUI `MarkDownRenderer` and `ThemeProvider` from `@openuidev/react-ui` 0.18.12, based on the user's [openui](https://github.com/tjcrims0nx/openui) fork (upstream [Thesys OpenUI](https://github.com/thesysdev/openui)). These packages are MIT-licensed; retain upstream attributions when distributing their source. The app uses its authenticated `/api/chat` route. Requests are JSON; streaming replies are newline-delimited JSON (`application/x-ndjson`).

## Development

Requires Node.js 22.12+ and the OMH local dashboard running at `127.0.0.1:4177`:

```sh
node scripts/omh-dashboard.mjs # from the repository root, separate terminal
cd frontend-next
npm install
npm run dev
```

Open `http://127.0.0.1:5180`. Vite proxies `/api/*` to the loopback dashboard. Configure provider credentials in the **server environment**, not React. The selected model controls the provider adapter through the existing validated `/api/chat` route.

Build the static client:

```sh
npm run build
```

The script copies `../assets/brand/app-icon.webp`, the official OMH emblem, into the generated frontend public assets. Do not commit the copied binary or any provider secrets.

## Current scope

- Proper mobile-sized chat with an always-visible composer, responsive navigation, provider selection and OpenUI markdown rendering. Installed desktop builds restore completed chat and drafts from an encrypted checkpoint when OS-backed storage is available.
- Explicit connection control for remote dashboard tokens; model keys stay on the server.
- The interface uses existing authenticated runtime APIs and includes the opt-in read-only evidence plugin controls.
- The chat composer renders reply chunks as they arrive and provides Stop. A partial reply interrupted by the provider is displayed as incomplete, not recorded as a completed response.
- Workspace, Agents, Tasks, Memory, Workflows, Plugins and Logs now read actual metadata from the authenticated `/api/state` endpoint. Runtime metadata views fail visibly if disconnected. Evidence plugin enable, disable and retry are separately authorized administrative operations; other privileged actions remain subject to existing runtime permissions.
- Authored React UI and styles are original OMH code; no OpenUI source files are copied into this repository.

## Release verification

Build with `npm run build` and run desktop/mobile browser smoke tests and module CI before publishing changes. Verify authenticated runtime routes, explicit provider selection, read-only evidence plugin lifecycle, and clean shutdown. Published beta checks are separate from candidate verification. For the candidate, run both Windows NSIS and Linux DEB installed checks, and report controlled and live-provider results separately.

### Streaming components and local inference

The dashboard streams reply text. OpenUI renders Markdown and supported OpenUI Lang components when present. The renderer uses the MIT-licensed OpenUI component library, including charts, tables, cards, tabs and forms. Component interactions can fill the composer. Submitting a new message remains an explicit user action.

For chat without a hosted API key, run Ollama on the dashboard machine, pull a local model (for example `ollama pull qwen3:4b`), and set `OMH_OLLAMA_MODEL=qwen3:4b` in the dashboard process environment. Select **Ollama (local)** and try “Show a table comparing three sorting algorithms.” The runtime connects to Ollama on loopback port 11434. Model downloads, memory requirements and model licenses vary. Hosted providers retain their own pricing.

Release portable packages include the built frontend. For a source build, run `npm install && npm run build` in `frontend-next` first, then `node scripts/package-portable.mjs linux --with-openui` from the repository root. There is no classic dashboard; `/classic` returns 404.

## Workspace visuals

The native desktop chat welcome screen has a first-party **Violet Field**:
a local WebGL contour shader over two violet washes, with a 20 px fading
dot grid. Its light follows a fine pointer inside that scene (12 px horizontal,
9 px vertical max) and responds to keyboard focus. It settles after the
entrance and redraws only on input or resize, capped to 24 fps and 960 × 600
pixels. An SVG contour fallback survives missing/lost graphics contexts. Only the empty
conversation mounts the field. Its four-second entrance settles to a static
frame; reduced motion gets the final frame immediately. High contrast and
forced colors omit the decorative layer. A separate **Chrome Edge** component adds a short, static
silver reflection to the composer itself. Neither component imports the other
or changes the chat orbs, which still reflect real provider state. Neither
adds network requests, a graphics dependency, model tools, or permissions.

These are local equivalents to the visual treatments in the
[23rd registry](https://www.23rd.dev/docs/getting-started), not copies of its
React items. Its published terms refer to a license per item; no such notice was
found for Shader Gradient, Shader Metal, or Live Orb at upstream commit
`0f6902a2375d7ba66b2de33905cfd6ce662fa192`. The licensed OMH chrome renderer
and all existing attributions are unchanged.
