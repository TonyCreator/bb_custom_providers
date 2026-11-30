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

## Shared Proxies (N:1)

1. Switch to the **«Прокси»** tab to create named proxy profiles supporting `http://`, `https://`, `socks5://`, and `socks5h://` (with optional separate username/password).
2. Use **Test Proxy** to verify connectivity and latency.
3. Assign the same proxy profile to multiple providers. Updating a proxy's URL or credentials immediately applies to all linked providers; deleting a linked proxy prompts for confirmation and safely unbinds `proxyId` without deleting the providers.
