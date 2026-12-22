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

## Auto-Update

The **Auto-update** switch sits next to the **Обновить** button in the **Custom Providers** header. A gray switch means auto-update is off. A green switch means the plugin checks GitHub once a day at 04:00 server-local time and installs an update automatically: `git fetch`, reset or fast-forward, `npm install` when the manifest changed, `bb plugin build .`, and `bb plugin reload custom-providers`.

- Enabling the switch runs one check immediately.
- A bb-managed copy under `<dataDir>/plugins/custom-providers/` resets to `origin/main`; manual edits in that copy are discarded.
- A source checkout such as `~/bb_custom_providers` updates only when its working tree is clean and fast-forwards with `git pull --ff-only`.
- The last check time, result, and message live in `bridge-data/auto-update.json`; hover the switch to read them.
- The setting is `autoUpdate` (default `false`). It also appears in **Settings → Installed plugins → Custom Providers** and accepts `bb plugin config custom-providers set autoUpdate true`.

## Configuring OpenAI-Compatible Providers

1. Open **Custom Providers** in the BB navigation sidebar (or **Settings → Installed plugins → Custom Providers**).
2. In the **«Провайдеры»** tab, click **Add Provider** and fill in:
   - **Display Name**: Human-readable name (1–80 chars).
   - **ID**: Slug (`^[a-z0-9][a-z0-9-]{1,63}$`), auto-generated or custom; checked for collisions with existing BB providers.
   - **Base URL**: OpenAI-compatible endpoint (`http://` or `https://`, e.g. `https://api.openai.com/v1`).
   - **Fallback Base URL** (optional): Backup endpoint URL automatically used for `/models`, chat/responses/messages streaming, thread titles, and voice transcription when the primary endpoint fails with a network error, timeout, HTTP `408`/`429`, or `5xx` (never mid-stream after output has already started, and never on `401`/`403` auth errors or user cancellation).
   - **API Key**: Stored only in `0600` `secrets.json` on the host (optional for local endpoints like Ollama/LM Studio).
   - **Proxy**: Optional shared proxy profile from the **«Прокси»** tab.
   - **Default Model**: Optional fallback model used if `/models` is unreachable.
3. Click **Test Connection** (`GET <baseUrl>/models`). Active providers are registered dynamically in BB without restarting or reloading the plugin, with isolated `model/list` catalogs per provider.

## Reasoning Effort Discovery

`GET <baseUrl>/models` can return two lists: the OpenAI-style `data` array and a Codex-style `models` catalog. The plugin reads both and merges them by model id (`id`, `name`, or `slug`). Each `models[]` entry can carry `supported_reasoning_levels` (`[{ "effort": "high" }]`) and `default_reasoning_level`. BB then shows exactly those levels for the model and marks the discovery as `known`.

Non-BB effort names map to the closest BB level: `minimal` → `low`, `thinking` → `medium`, `extra_high` → `xhigh`, `very_high` → `max`. Unknown names are dropped. A model without catalog metadata keeps the 3-level fallback (`low`, `medium`, `high`, default `medium`, discovery `unknown`).

## Context Window Resolution

On the first request of a session the bridge resolves the context size of the selected model, so BB shows the correct context fill from turn 1. The lookup order is:

1. `model/list` cache for the pair `providerId:model`.
2. `GET <baseUrl>/models`: the `context_window` of that exact model.
3. The stored value from `model-context-windows.json` in the plugin data dir.
4. The manual **Context window** provider setting.

A size from `/models` persists per provider model in `model-context-windows.json`, so the next session keeps it after a worker restart. When the stored size equals the freshly fetched size, the record stays untouched: the file content and its timestamp do not change. A missing size retries after 5 minutes. The size reaches BB in the `usage` delta (`modelContextWindow`) and the `contextWindow` delta (`size`, `used`), and it also lands in `context-usage.json`.

## Responses API and Client Profiles

Some gateways disable `POST /chat/completions` and accept only whitelisted coding clients. Two provider settings cover that:

- **API mode** — `chat` (default) keeps `/chat/completions`; `responses` sends the OpenAI Responses API (`POST /responses`). The plugin converts chat history into `input` items, flattens tool definitions, and streams text, reasoning, function calls, and usage back to BB.
- **Client profile** — `generic` (default), `codex`, or `opencode`. A profile adds the headers that CLI sends (`originator`, `User-Agent`, `version`). The Codex profile also sends the BB thread id as `session_id`, so one thread looks like one Codex session.

Both settings live in the provider form and travel with the provider config. Example: `lamer` (`https://api.xingchiapi.com/v1`) needs API mode `responses` and client profile `codex`. That gateway answers `400 chat_completions_disabled` to chat completions and `403 client_not_allowed` to plain clients.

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

## Throughput and Limits

The plugin measures every model request in the provider bridge and shows the result inside the thread composer.

- **Composer action row.** The plugin adds one composer action, «Скорость и контекст», through `app.composer.customize`. bb draws it in the composer's action row right before the voice, stop and send controls, so it sits inside the input box next to the microphone. It shows the rate of the thread's last request as `N t/s` and a circular dial of the session's context fill with the percent beside it. The collapsed single-line composer hides plugin actions, as it hides bb's own `+` menu.
- **Context colours.** The dial is green below 60%, amber from 60% to 85%, and red at 85% and above. Hover it for used and total tokens.
- **Panel strip.** The «Скорость и лимиты» strip above the panel tabs shows, per provider, the last and average rate, total measured output, the number of samples, and every known quota window.

### How a rate is measured

The bridge records each request: start, first streamed token, end, and the provider's `usage.outputTokens` (an estimate from the visible text when a gateway streams no usage block).

- When the stream covers at least 60% of the request, the rate uses the streaming window only, so the first-token wait is excluded (`окно: поток`).
- A gateway that buffers the whole body or answers with one JSON object has no streaming window; the rate then covers the whole request (`окно: весь запрос`).

Samples live in `<bridge-data>/speed-stats.jsonl`, which the plugin keeps at 4000 rows. Two RPC methods read them: `speed_stats` for one thread and `speed_overview` for every provider.

### Context fill

The bridge records `used` and `size` per thread into `<bridge-data>/context-usage.json` and reads the window from the provider's `/models` answer (`context_length`, `context_window`, `max_context_length`, or `max_model_len`). Set «Контекстное окно модели (токены)» in the provider form when the endpoint reports no window. The RPC method `context_usage` returns the fill; the composer falls back to bb's own context record when the plugin has none.

### Limit windows

- **Antigravity account.** Hover over the context dial or generation rate in an Antigravity ACP thread to see quotas and reset times. The thread's machine runs `agy usage --json` directly. To specify the official CLI path on a particular machine, set `antigravityUsageCliHostId` and `antigravityUsageCliPath`.
- **Provider headers.** Any `*ratelimit-limit-*`, `*ratelimit-remaining-*`, and `*ratelimit-reset-*` header is parsed into a window with a percent and a reset time, and stored in `<bridge-data>/rate-limits.json`.
- **Token budget.** A provider form field «Бюджет вывода за 30 дней (токены)» counts the plugin's own measurements against a budget you set. Leave it empty for no window.

Both reach BB through the `provider/usage` bridge request, so the bundled **Provider usage** card (sidebar footer and Settings → Installed plugins) lists each custom provider with its windows. `bb settings usage --json` prints the same data from the CLI.

## Company logos

The icon picker includes original, full-color company SVGs. Brand icons preserve their colors and ignore tint presets.

- CheapVibeCode: https://ru.cheapvibecode.ru/assets/logo-mark.svg
- Xingchi API (lamer endpoint): https://api.xingchiapi.com/logo.svg

Existing providers use these logos through the appearance setting. Generic icons remain available.

## Antigravity ACP Connection

`acp-antigravity` runs the official Google Antigravity CLI as `agy acp` with one account in the user's real home directory. The CLI manages authentication. Custom Providers does not copy OAuth tokens or configure a proxy or VPN.

1. Install the official `agy` CLI. BB searches `PATH` and `~/.local/bin`. Set `antigravityAgyCommand` to the absolute path of `agy` or `agy.exe` if needed.
2. Open **Custom Providers → Antigravity**. If you need to sign in, choose **Войти через agy**. The plugin starts `agy login --no-browser`. Open or copy the Google OAuth link, paste the code and choose **Завершить вход**. **Отмена** stops the pending login.
3. Check the account and model count. Choose **Подключить** or **Обновить регистрацию** to register `antigravity` in `provider-acp` → `customAgents`. Auto-setup does this on startup by default. Disabling registration opts out until you enable it again. It does not sign you out.
4. Run **Проверить handshake (Doctor)** to test ACP `initialize` over stdio.

The entry uses `args: ["acp"]`, `dialect: "antigravity"`, and no `icon` or `logo`. It sets `AG_LS_PROXY`, `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and all four lowercase equivalents to empty strings. Sign-in, status, Doctor and quota commands remove these variables from their process environment. This does not change system network settings.

```sh
bb custom-providers antigravity status --json
bb custom-providers antigravity enable
bb custom-providers antigravity doctor --json
bb custom-providers antigravity disable
```

## Gemini Web Image Generation

The plugin registers the agent tool `gemini_web_image_generate`. It generates and edits images through the signed-in Gemini web session at `gemini.google.com`. The tool needs no Gemini API key. It returns the image inline and saves the file.

- The runner uses direct HTTP over the saved Google cookies first. When the cookies expire, it falls back to a warm Chrome CDP daemon.
- The profile lives in `<dataDir>/plugins/custom-providers/gemini-web-profile`. On first use the plugin copies the cookie cache of the `gemini-images` plugin, so an existing sign-in keeps working.
- Every result goes to `<dataDir>/plugins/custom-providers/gemini-web-output/` and is served by the local route `/api/v1/plugins/custom-providers/http/gemini-web-image?file=<name>`. Pass `outputPath` to also write the image inside the thread workspace.

Tool arguments: `prompt` (required), `mode` (`generate` or `edit`), `sourceImagePath` or `sourceImageBase64` for edits, `referenceImagePaths` or `referenceImages`, `aspectRatio` (`1:1`, `16:9`, `9:16`, `4:3`, `3:4`), `resolution` (`auto` or `WxH`), `transport` (`auto`, `http`, `cdp`), `timeoutSeconds`, `outputPath`, `systemPrompt`.

Settings:

- `geminiWebProxy` — `none` (direct), `auto` (read `antigravity-pool/egress.json`), or a proxy URL.
- `geminiWebTransport` — `auto` (HTTP cookies, then CDP fallback), `http`, or `cdp`.
- `geminiWebTimeoutSeconds` — maximum wait for one generation (30–600, default 240).

Panel tab **Custom Providers → Gemini Web** shows readiness, profile path, cookies, CDP state, proxy, and transport. It has buttons to check status, sign in, and stop the CDP daemon.

```sh
bb custom-providers gemini-web status --json
bb custom-providers gemini-web login [--proxy auto|none|<url>] [--timeout 600]
bb custom-providers gemini-web generate "a red cube" --aspect 1:1 --output out.png --json
bb custom-providers gemini-web stop
```
