# `bb-plugin-custom-providers`

Lightweight BB IDE plugin (`custom-providers`) for adding custom OpenAI-compatible LLM providers, testing connections, assigning colored SVG icons, and routing traffic through a shared N:1 proxy pool.

## Build & Install

Run from inside `bb-plugin-custom-providers/`:

```bash
npm install
npm run typecheck
npm test
bb plugin build .
bb plugin install . --yes
```

Verify the plugin is running:

```bash
bb plugin list --json
```

### Installing on Another Mac

1. Copy the `bb-plugin-custom-providers/` directory to the target Mac (you can omit `node_modules/` and `dist/`).
2. On the target Mac, run:

```bash
cd bb-plugin-custom-providers
npm install
npm run typecheck
npm test
bb plugin build .
bb plugin install . --yes
```

All configuration and secrets are stored per-installation in BB's plugin `dataDir` (`secrets.json` with `0600` permissions); no local machine paths are hardcoded.

## Configuring OpenAI-Compatible Providers

1. Open **Custom Providers** in the BB navigation sidebar (or **Settings → Installed plugins → Custom Providers**).
2. In the **«Провайдеры»** tab, click **Add Provider** and fill in:
   - **Display Name**: Human-readable name (1–80 chars).
   - **ID**: Slug (`^[a-z0-9][a-z0-9-]{1,63}$`), auto-generated or custom; checked for collisions with existing BB providers.
   - **Base URL**: OpenAI-compatible endpoint (`http://` or `https://`, e.g. `https://api.openai.com/v1`).
   - **API Key**: Stored only in `0600` `secrets.json` on the host (optional for local endpoints like Ollama/LM Studio).
   - **Proxy**: Optional shared proxy profile from the **«Прокси»** tab.
   - **Default Model**: Optional fallback model used if `/models` is unreachable.
3. Click **Test Connection** (`GET <baseUrl>/models`). Active providers are registered dynamically in BB without restarting or reloading the plugin, with isolated `model/list` catalogs per provider.

## Colored Icons

- New providers start in `unverified` state with a neutral `iconTint`.
- After a successful connection test, the provider transitions to `verified` and automatically receives a color preset from the built-in light/dark `iconTint` palette.
- You can change the SVG icon (`cpu`, `spark`, `globe`, `bolt`, `cube`, `terminal`, `layers`, `orbit`) and color at any time via the icon picker; changes apply immediately in BB.

## Client Profile (Codex CLI impersonation)

Some gateways (for example `api.xingchiapi.com`) answer `403 client_not_allowed` to generic
OpenAI clients and allow only approved coding agents. Each provider has a **Client profile**
setting:

- **Generic** (default): sends only `Authorization`, `Content-Type`, and `Accept`.
- **Codex CLI**: also sends `originator: codex_cli_rs`, `User-Agent: codex_cli_rs/<version> (...)` ,
  `version`, and `session_id` (the BB thread ID). The endpoint then treats the request as a Codex
  CLI request.
- **OpenCode**: also sends `originator: opencode`, `x-opencode-version`, and
  `User-Agent: opencode/<version> (...)` for gateways that allow only OpenCode.

Use **Codex CLI** only with the Responses API mode and a streaming endpoint, because the gateway
expects the Codex request shape. Set it in the provider form, or from the CLI:

```bash
bb plugin rpc call custom-providers update_provider \
  --input-file <(echo '{"id":"lamer","clientProfile":"codex"}')
```

## OpenRouter Provider Routing

OpenRouter can route one model to many upstream providers. A provider whose Base URL or name
contains `openrouter` gets a **OpenRouter provider routing** section in the provider form.

- Each row binds one model id to an ordered list of upstream provider slugs.
- The model key `*` applies to every model of this provider. An exact model key wins.
- **fallbacks** off sends `allow_fallbacks: false`: OpenRouter must not switch providers.
- The plugin sends `provider: { order: [...], allow_fallbacks: bool }` in the Chat Completions
  request body. No other API mode sends it.
- Providers without `openrouter` in the URL or name never send the `provider` field.

Set routes from the CLI:

```bash
bb plugin rpc call custom-providers update_provider \
  --input-file <(echo '{"id":"openrouter","modelProviderRouting":{"anthropic/claude-sonnet-4":{"order":["anthropic"],"allowFallbacks":false}}}')
```

## Shared Proxies (N:1)

1. Switch to the **«Прокси»** tab to create named proxy profiles supporting `http://`, `https://`, `socks5://`, and `socks5h://` (with optional separate username/password).
2. Use **Test Proxy** to verify connectivity and latency.
3. Assign the same proxy profile to multiple providers. Updating a proxy's URL or credentials immediately applies to all linked providers; deleting a linked proxy prompts for confirmation and safely unbinds `proxyId` without deleting the providers.

## Company logos

The icon picker includes original, full-color company SVGs. Brand icons preserve their colors and ignore tint presets.

- CheapVibeCode: https://ru.cheapvibecode.ru/assets/logo-mark.svg
- Xingchi API (lamer endpoint): https://api.xingchiapi.com/logo.svg

Existing providers use these logos through the appearance setting. Generic icons remain available.
