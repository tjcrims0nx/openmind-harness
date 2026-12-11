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
