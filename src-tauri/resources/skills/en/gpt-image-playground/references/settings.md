# Settings Reference

Sections returned by `settings --json` and how to modify them. When updating, only provide the fields you want to change.

## Image Generation Parameters (params)

Parameters shown below the home prompt input; flags passed to `generate` are also saved here. Update with `settings set params.<key> <value>`.

Run `parameters --json` first to inspect available options, ranges, and disabled reasons for the active profile; use `parameters --all --json` to compare other profiles. `params` in `settings --json` reflects the saved values.

| Key | Meaning and valid values |
|---|---|
| `size` | Explicit width×height such as `1536x1024`; see `parameters.size.options` for auto and tier values. See the size mode table below for usage; dimensions are normalized by app rules |
| `aspect_ratio` | Aspect ratio; see `parameters.aspect_ratio.options` for valid values such as `auto`, `16:9` |
| `resolution` | Resolution tier; see `parameters.resolution.options` for valid values (case-insensitive input) |
| `google_search`, `image_search` | Google Search and Image Search toggles (boolean) for Google image models that support search or custom providers with mapped search parameters |
| `thinking_level` | Gemini thinking level: `auto` uses the model default; other options vary by model and API capabilities |
| `quality` | Quality tier; see `parameters.quality.options` in query results |
| `complexity` | Pre-render planning level; see `parameters.complexity` for availability and options |
| `output_format` | Output format; see `parameters.output_format.options` |
| `frame_count`, `frame_duration_ms` | GIF frame count (`2`–`16`, default `9`) and duration per frame in milliseconds (`20`–`2000`, default `200`) |
| `output_compression` | `0`–`100`, compression quality for `jpeg` and `webp`; `null` leaves it unspecified |
| `moderation` | `auto`, `low` |
| `safety_tolerance` | Safety tolerance for fal.ai Nano Banana models, `1`–`6` (`1` strictest, `6` most permissive, default `4`) |
| `n` | Number of images generated per task; maximum depends on the active profile |
| `background` | Background option for GPT Image, Seedream 5.5, and Nano Banana 3; see `parameters.background.options` |
| `watermark` | Seedream watermark toggle (boolean, default `false`) |
| `transparent_output` | Transparent background; unsupported for `jpeg`, and also unsupported for `svg` and `gif` when a custom provider does not map `$params.background` |

How size is configured depends on `size_mode` returned by `parameters`:

| `size_mode` | How to configure |
|---|---|
| `pixels` | Set `size`, e.g. `1536x1024`; pass `auto` when automatic sizing is supported |
| `aspect-ratio` | Set `aspect_ratio` and `resolution` separately using values from the query options |
| `seedream` | For a fixed aspect ratio, set `aspect_ratio` and `resolution` so the app computes width×height; to let the model choose the ratio, set `aspect_ratio` to `auto`; for custom dimensions, set `size` directly |

**Size configuration example**: Suppose a profile returns `size_mode: "seedream"`, with `16:9` in available aspect ratios and `2K` in available tiers. Setting `aspect_ratio: "16:9"` and `resolution: "2K"` computes fixed dimensions, whereas setting `size: "2K"` uses auto aspect ratio so the model decides the image shape. Setting `resolution` alone after custom dimensions also switches back to auto aspect ratio. Within a single command, `size` cannot be combined with `aspect_ratio` or `resolution`.

## Preferences (settings)

Update with `settings set <key> <value>`.

| Key | Meaning |
|---|---|
| `showAllProfilesInModelList` | Show all API profiles and their models in the home input model selector (default `false`) |
| `showBatchPrompt` | Show multi-prompt batch submission on the home page |
| `batchPromptEnabled` | Enable batch submission: prompts separated by two blank lines in the input box are split into separate tasks |
| `batchPromptMode` | `queue` (submit one by one) or `concurrent` (submit concurrently) |
| `batchPromptConcurrencyLimited`, `batchPromptConcurrency` | Whether to cap concurrency during concurrent submission, and the concurrency limit |
| `clearInputAfterSubmit` | Clear the prompt input after submitting a task |
| `persistInputOnRestart` | Restore the last prompt input on restart |
| `enterSubmit` | When `true`, press Enter to submit; otherwise `Ctrl+Enter` |
| `reuseTaskApiProfileTemporarily` | When reusing a task's settings, temporarily use that task's API profile |
| `saveTasksToActiveFavoriteCollection` | Automatically add tasks created or retried on a favorites collection page to that collection; retried tasks also keep the original task's collections (tasks created in the overview or "All favorites" are added to the default collection) |
| `alwaysShowRetryButton` | Show the retry button on succeeded tasks as well |
| `retryMode` | Retry behavior: `new` creates a new task, `overwriteFailed` overwrites failed tasks, `overwriteAll` overwrites any task (requires `alwaysShowRetryButton`) |
| `allowPromptRewrite` | Allow the model to rewrite and optimize prompts |
| `imagePromptHints` | Append image generation prompt hints: prepends an image-generation prefix to native Gemini image requests and appends search instructions when Google Search or Image Search is enabled; disabling it still keeps the search tools active |
| `referenceImageEditAction` | Default action for "Edit image" in reference image preview: `ask` (prompt every time), `sketch` (sketchboard), or `mask` (mask editor) |
| `taskCompletionNotification` | Send a system notification when a task completes or fails |
| `autoCheckUpdate` | Check for updates on startup |
| `writeLogFile` | Write warnings and errors to the log file |
| `saveLocationMode` | Download save location: `ask` every time, or `default` to save directly to the default folder |
| `zipDownloadRoutes` | Entry points that bundle downloads into a ZIP archive: `task-selection` (multi-selected tasks), `favorite-collection-selection` (multi-selected favorites), `image-context-menu-all` ("Download all" in image context menu), `task-detail-all` ("Download all" in task details), `task-detail-partial` (partial step images in task details), `agent-round-all` (all images in an Agent round) |
| `privacyModeShortcut` | Keyboard shortcut to toggle privacy mode, e.g. `Ctrl+Shift+H`; empty string disables it |
| `colorMode` | `system`, `light`, `dark` |
| `language` | Interface language: `auto` (follow system), `zh-CN` (Simplified Chinese), or `en` (English) |
| `uiFont`, `monoFont` | UI and monospace fonts: `default`, `builtin`, `system`, `custom`; when `custom`, specify font names in `uiFontName` and `monoFontName` |
| `providerOrder` | Display order of providers in the provider dropdown (array of provider IDs) |
| `agentApiConfigMode` | API configuration used by in-app Agent chat: `off` uses the active profile, `native` uses a dedicated Responses API profile, `hybrid` separates text and image models (text model supports Responses API, Google, or New API text model profiles) |
| `agentTextProfileId`, `agentImageProfileId` | API profile IDs for Agent chat's text model and image model |
| `agentWebSearch` | Allow web search in Agent chat (requires model and API support) |
| `agentMaxToolRounds` | Maximum number of tool calls per round in Agent chat |
| `agentMathFormattingPrompt` | Append math formatting instructions in Agent chat |
| `agentScrollToBottomAfterSubmit` | Scroll to the bottom after sending a message in Agent chat |

## API Profiles (profiles)

Update with `profile save <JSON> --id <profile-id>`, including only the fields to modify.

| Field | Meaning |
|---|---|
| `name` | Profile name |
| `provider` | `openai` (OpenAI-compatible), `google` (Google), `xai` (xAI), `bytedance` (ByteDance), `new-api` (New API — preferred for New API channels), `sb2api-async` (sub2api async), `fal` (fal.ai), `imagineart` (ImagineArt), or a custom provider ID. Changing the provider restores the previously saved URL and models for that provider on this profile |
| `baseUrl` | API endpoint URL, e.g. `https://api.openai.com/v1`. When ending with `/`, API paths are appended directly without adding `/v1`. For New API, enter the site URL (trailing `/v1`, `/v1beta`, etc. are stripped automatically) |
| `apiProxy` | Use the deployment's server-side API proxy (web-only feature; unused in the desktop client) |
| `apiKey` | API key (write-only) |
| `apiMode` | `images` (Images API) or `responses` (Responses API, requires a text model that supports the `image_generation` tool) |
| `model` | Model ID list, separated by `, ` |
| `selectedModel` | Currently selected model for this profile, used when the profile is active; must be in the `model` list |
| `showInModelList` | Show this profile and its models in the home input model selector (default `false`); the active profile is always visible, and all profiles are shown when `showAllProfilesInModelList` is enabled |
| `reasoningEffort` | Text model reasoning effort: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` |
| `imageGenerationModel` | Image model used by the `image_generation` tool under Responses API; leave empty for the API default |
| `svgModel` | SVG authoring model; defaults to `gpt-6.2-sol` under Images API when empty, or the outer Responses model / default authoring model under Responses API; unnecessary for models with native SVG support |
| `svgReasoningEffort` | Independent reasoning effort for the SVG authoring model: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; omit to use the authoring model's default |
| `streamImages`, `streamPartialImages` | Streaming transport (supported by OpenAI-compatible, New API, and Google; enabled by default for Google and Responses mode) and requested number of partial step images (`0`–`3`, OpenAI-compatible and New API GPT Image requests only); Responses API GIF requests can stream task status and final results without partial images |
| `transparentBackgroundMethod` | Transparent background method: `api` (native API) or `local` (local post-processing) |
| `responseFormatB64Json` | Request Base64 image data from the API; when unset, defaults to off in the desktop client and on in the web app only for `x.ai`, `volces.com`, `bytepluses.com` and their subdomains; once explicitly set, it does not change with the URL |
| `codexCli` | Codex CLI compatibility mode |
| `timeout` | Request timeout in seconds |

Output entries also include read-only fields: `id`, `apiKeySet` (whether an API key is configured), `models` (parsed model list), `active` (whether active), `preset` (whether preset), and `locked` (preset and locked).

## Network Proxy (proxy)

- `mode`: `system` (follow system), `none` (disabled), or `custom`.
- `url`: proxy URL when using `custom`, e.g. `http://127.0.0.1:7890`.

When switching to a custom proxy, run `settings set proxy.url <url>` first, then `settings set proxy.mode custom`.

## Custom Providers (custom_providers)

Modify with `provider save` and `provider delete`; see [custom-provider.md](custom-provider.md) for the Manifest format.
