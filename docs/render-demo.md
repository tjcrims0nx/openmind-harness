# OpenMind Harness on Render: private chat demo

This branch is a chat-only demo. It does not start the desktop dashboard,
MCP, task or schedule workers, or an Electron profile. Conversations exist
only in the browser tab and are sent to the configured provider. Logging in
uses a single operator access token, not multi-user accounts. Do not share
the token publicly or use this demo for sensitive data.

## Render Dashboard

Create **New → Web Service**, select the GitHub repository and the branch
`demo/render-openui`, then set:

| Field | Value |
| --- | --- |
| Name | `omh-openui-demo` (or another available name) |
| Language | Node |
| Instance type | Free |
| Root directory | Leave empty (repository root) |
| Build command | `npm --prefix frontend-next ci --include=dev && npm --prefix frontend-next run build -- --mode render-demo` |
| Start command | `node scripts/omh-render-demo.mjs` |
| Health check path (Advanced) | `/healthz` |
| Auto-deploy | Off, unless you want later changes deployed automatically |

In **Environment Variables**, set:

- `NODE_VERSION`: `24.24.0`.
- `OMH_WEB_ACCESS_TOKEN`: a new cryptographically random value (at least
  43 URL-safe characters). For example, generate one locally with
  `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`.
  Save it in your password manager; it goes into OpenUI's **Connect** dialog.
- `GEMINI_API_KEY`: a dedicated server-side Gemini key.
- `OMH_CHAT_GEMINI_MODEL`: the exact `gemini-...` model ID available to your
  key. There is no fallback model or OpenRouter dependency.
- Optional `OMH_DEMO_DAILY_LIMIT`: defaults to 20 chat requests per UTC day,
  per process. One reply can stream at a time. The counter resets on a restart,
  so use your provider's own quota/billing controls to enforce a spending limit.

Render supplies `PORT` and `RENDER_EXTERNAL_URL`; the service uses the latter
for strict origin checks. Use the service's initial `onrender.com` URL rather
than a custom domain with this configuration. The Render **management API
key is not needed**. Do not paste it or model credentials into OpenUI or
commit them to Git. Hosting and model usage have separate limits.

Once you choose to deploy, open the service URL on your iPhone. Enter the demo
access token, select Gemini, send a message, and check that it streams. Send a
second message and use **Stop** while it is streaming. Refresh the page and
check that it asks for the token again and doesn't show the previous chat.
Render Free goes to sleep during inactivity, so allow time for the first load.

[Render Web Services](https://render.com/docs/web-services) ·
[Environment variables](https://render.com/docs/configure-environment-variables) ·
[Free limits](https://render.com/docs/free)

### Public preview: custom endpoint (OpenAI-compatible text chat)

In the `render-byok` guest app, open Settings → **Custom endpoint**. Enter
the provider's HTTPS API base URL or full `/chat/completions` URL, a model ID
supported by that API, and a limited-scope personal Bearer key. Review the
normalized destination and authorize it, then use the endpoint. The app
only sends a model request when you press Send.

The browser connects directly and does not send the key or chat to the Render
server. The target must support the web preview's origin under CORS, including
the Authorization and Content-Type headers. A failed direct connection does
not silently fall back to a proxy. The key is held in the tab only, and clears
on reload, when switching away from the custom provider, or when Forgotten. Custom endpoints currently support text only and
bounded non-streaming chat completions; the named providers retain their
existing chat and attachment features.

OpenAI (`https://api.openai.com`) and Groq (`https://api.groq.com`) are the
default approved custom API origins. Use the provider's documented API base
URL (for Groq, `https://api.groq.com/openai/v1`). Browser access and the
selected model/key must still be supported by the provider.

An administrator may supply additional individually vetted public HTTPS
origins in the environment variable `OMH_PUBLIC_CUSTOM_ORIGINS`, separated by
commas (up to ten); never include a key, path, port, wildcard or private host.
This changes the preview's exact Content Security Policy allowlist at startup,
not a server-side fetch/proxy allowlist. Verify the provider domain and browser
CORS support before approving. Redirects, IP literals, obvious intranet
hostnames, HTTP, embedded credentials, and query/fragment URLs are rejected.
The preview requests no local-network permissions.

Local verification (no provider account/key or paid inference required):

```sh
node --test modules/custom-provider.test.mjs modules/omh-render-demo.test.mjs modules/chat-files.test.mjs
npm --prefix frontend-next run build -- --mode render-byok
python frontend-next/scripts/smoke-render-custom-provider.py
```

The browser smoke uses inert intercepted HTTPS fixtures only and verifies a
controlled connection failure and redirect rejection; it does not establish
real-provider availability or CORS support. Client-side hostname validation
is not DNS address verification; administrators must vet any additional origin.
