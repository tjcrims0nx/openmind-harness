# OpenMind Harness on Render: private chat demo

This branch is a chat-only demo. It does not start the desktop dashboard,
MCP, task or schedule workers, or an Electron profile. Conversations exist
only in the browser tab and are sent to the configured provider. Logging in
uses a single operator access token, not multi-user accounts. Do not share
the token publicly or use this demo for sensitive data.

## Choosing a model in the web preview

Choose a personal provider and apply a key in **Settings → Providers**. The
button beside the attachment control shows the active provider and model.
Open it to check the applied key automatically. Search the returned names, star
favorites or pick a recent model. The picker asks before clearing an existing
conversation, draft or attachment. Cancel keeps the active chat. A key change
clears that connection's preferences. Reloading clears all tab-only state.

Discovery runs when you open the picker for a personal connection, switch to
one inside the picker, click **Refresh**, or click **Discover models** in
Settings. Typing a key never makes a request. A metadata lookup sends no chat
content and cannot prove inference access or quota. The shared connection
shows only the operator-set model and never queries the host key's catalog.
The named-provider lookup uses fixed catalog
routes on the *same origin as the existing chat adapter*: [Gemini](https://ai.google.dev/api/models),
[OpenAI](https://developers.openai.com/api/reference/resources/models/methods/list),
[Anthropic](https://platform.claude.com/docs/en/api/models/list),
[Groq](https://console.groq.com/docs/api-reference), [DeepSeek](https://api-docs.deepseek.com/api/list-models/),
[Moonshot](https://platform.moonshot.ai/docs/api/list), and
[OpenRouter](https://openrouter.ai/docs/api_reference/models). Together, Qwen and Z.AI use
the same HTTPS catalog paths as their native provider adapters. Providers
can deny or omit listing even when text chat is available. No catalog redirects, pagination links,
shared keys, or logging of provider replies. A partial result is identified
where the provider indicates pagination or the display cap is reached.

Each named BYOK provider initially allows only its existing default. An operator can explicitly add
chat-capable models using the comma-separated
`OMH_PUBLIC_<PROVIDER_ID_IN_UPPERCASE>_MODELS` environment variable. Invalid
configuration fails closed. Discovery returns the intersection of those
approved IDs and a bounded catalog page. It never silently switches models.
Unsupported personal model IDs fail before upstream. A visitor may still
choose an approved model explicitly if discovery is unavailable.

For **Custom endpoint → OpenAI-compatible**, the existing approved HTTPS origin
and canonical chat URL remain mandatory. Discover derives the sibling
`/models` path from that exact API prefix and makes a single browser-direct
GET after a click. No visitor URLs are fetched by Render. Manual model IDs work
when a provider doesn't implement discovery or CORS. The Anthropic custom
adapter retains its fixed Messages URL and reviewed model list.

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

### Public preview: copy a reply

In the guest preview, **Copy reply** appears beneath completed assistant
messages. It copies the complete original reply to the device clipboard through
the browser's secure-context Clipboard API, including Markdown and fenced
code. The UI reports success or explains how to copy manually if clipboard
access fails. It does not copy a user message, a reply that is still streaming,
or an incomplete reply. There are no reply or fenced-code download buttons
under generated responses. Sent-file attachments retain their own downloads.

Local, offline browser verification (no real model calls or provider keys):
```sh
npm --prefix frontend-next run build -- --mode render-byok
python frontend-next/scripts/smoke-render-copy-reply.py
python frontend-next/scripts/smoke-render-composer.py
```

### Public preview: custom endpoint (OpenAI-compatible text chat)

In the `render-byok` guest app, open Settings → **Custom endpoint**. Enter
the provider's HTTPS API base URL or full `/chat/completions` URL, a model ID
supported by that API, and a limited-scope personal Bearer key. Review the
normalized destination and authorize it, then use the endpoint. The app
only sends a chat when you press Send. Opening the picker sends a catalog request to that same approved API prefix.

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

### Custom endpoint protocols

The **Custom endpoint** window also supports **Anthropic · Messages (via
Render)**. Choose the protocol before entering a key. Unlike OpenAI-compatible
browser-direct requests, this selector uses the existing, fixed Anthropic
Messages adapter: your personal API key and chat text are sent over HTTPS to
Render for the request and forwarded only to
`https://api.anthropic.com/v1/messages`. Harness does not store the key. You
must expressly approve the selected destination and transmission before sending
a message. No browser-access override header, external URL relay, credential
fallback or provider spoofing is used. The approved direct-browser CSP origins
remain unchanged.

Choose one of the documented active legacy Claude API model IDs:
`claude-haiku-4-5`, `claude-sonnet-4-6`, or `claude-opus-4-6`. Availability
and billing are determined by your own Claude API account. The selector
canonicalizes only the exact official Messages endpoint or equivalent
official base URL; other hosts, paths, and models are rejected.

The existing named Anthropic provider continues using its original default
model and the original Messages format, and existing OpenAI-compatible
custom providers continue direct, bounded text chat. Switching protocols clears
the unsubmitted key and consent; changing the active provider clears the
previous custom credential and conversation context. Reload also clears them.

Official references:
[Messages API guide](https://platform.claude.com/docs/en/build-with-claude/working-with-messages),
[Anthropic TypeScript SDK browser security information](https://github.com/anthropics/anthropic-sdk-typescript),
[Haiku 4.5](https://platform.claude.com/docs/en/models/haiku-4-5/overview),
[Sonnet 4.6](https://platform.claude.com/docs/en/models/sonnet-4-6/overview),
[Opus 4.6](https://platform.claude.com/docs/en/models/opus-4-6/overview).

Verify locally using the same Render-mode build and
`python frontend-next/scripts/smoke-render-protocol-selector.py`.
This test contacts only a loopback Render server whose official Anthropic
upstream transport is an inert injectable fixture; it does not contact
Anthropic or establish live account/model availability.
