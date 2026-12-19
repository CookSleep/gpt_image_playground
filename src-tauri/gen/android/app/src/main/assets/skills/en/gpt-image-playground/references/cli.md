# gpt-image-playground CLI Reference

You can invoke `gpt-image-playground` directly only if "Add to PATH" was checked during installation (reopen the terminal after PATH changes); otherwise use the full path, which defaults to `%LOCALAPPDATA%\GPT Image Playground\bin\gpt-image-playground.exe`.

Every command is executed by the running app, so the app must remain open. Use `-h` / `--help` to show usage and `--version` to show the version.

## parameters

```
gpt-image-playground parameters [--profile <profile-id>] [--model <model-id>] [--all]
                                [--format <format>] [--aspect-ratio <ratio>] [--resolution <tier>] [--with-images | --input-count <count>] [generation-flags] [--json]
```

Queries the parameter options shared with the app's parameter panel. By default it queries the active profile and model used by `generate`; `--profile` queries a specific profile, `--model` queries a specific model within that profile (defaults to the selected model when omitted), and `--all` lists all profiles and all of their models. `--all` cannot be combined with `--profile` or `--model`.

Available parameters, selectable values, and count limits vary by profile, model, whether reference images are attached, output format, aspect ratio, and resolution. For example, fal.ai GPT Image reference-image editing does not allow SVG output, and JPEG output does not allow transparent backgrounds.

By default, queries assume no reference images and the saved generation parameters. Pass `--input-count` to specify the number of reference images, or `--with-images` to query single-reference-image editing. You can combine this with `generate` flags such as size, quality, and format.

Each entry in JSON `profiles[].models[]` contains:

- `model`, `size_mode`: the model ID and size selection mode. `pixels` uses explicit width×height, `aspect-ratio` selects aspect ratio and resolution tier separately, and `seedream` additionally supports auto aspect ratio and custom width×height; see [Image Generation Parameters](settings.md#image-generation-parameters-params) for how to configure each mode.
- `parameters`: per-parameter metadata keyed by parameter name. `value` is the saved parameter adjusted for the query conditions. Explicitly queried format, aspect ratio, and resolution preserve the input value; when the queried combination is unavailable, the reason is reported in the model's `unavailable_reason`. `visible` indicates whether it is shown, `enabled` indicates whether it can be set, and `disabled_reason` explains why it is disabled.
- Enum parameters include `options` with `value`, `label`, `enabled`, and `disabled_reason` when applicable. Numeric parameters include `min` and `max`; when count or compression values are non-contiguous, `allowed_values` lists the valid integers; `nullable` indicates whether `null` is accepted; `hint` provides input guidance. `size.options` lists common sizes, while custom width×height can still be entered.
- `reference_images.max` is the maximum number of reference images for the current output format (`0` means reference images are not supported). `url_required_positions` lists 1-based positions of reference images that must be supplied via URL. `mask` indicates whether masks are supported (the CLI currently has no flag for uploading masks).

**Example query result**: A profile using the ByteDance provider (`provider: "bytedance"`) with Seedream 5.5, currently set to 2K, 1 PNG image, and no reference images. Running `parameters --json` returns a model snippet like:

```json
{
  "model": "doubao-seedream-5-5-261028",
  "size_mode": "seedream",
  "parameters": {
    "resolution": {
      "type": "enum",
      "value": "2K",
      "visible": true,
      "enabled": true,
      "options": [
        { "value": "1K", "label": "1K", "enabled": true },
        { "value": "1.5K", "label": "1.5K", "enabled": true },
        { "value": "2K", "label": "2K", "enabled": true }
      ]
    },
    "n": {
      "type": "integer",
      "value": 1,
      "visible": true,
      "enabled": true,
      "min": 1,
      "max": 10
    }
  }
}
```

In this example, `value` shows that `2K` and `1` image are currently selected; `options` lists the three available resolution tiers for this profile, and `min`/`max` specify the valid image count range.

## generate

```
gpt-image-playground generate <prompt> [--prompt <prompt>]… [--image <image>]… [--size <size>]
                              [--aspect-ratio <ratio>] [--resolution <tier>]
                              [--quality <quality>] [--complexity auto|low|medium|high] [-n <count>]
                              [--format png|jpeg|webp|svg|gif] [--frames <2-16>] [--frame-duration <20-2000>]
                              [--compression <0-100>] [--moderation auto|low] [--transparent] [--output <dir>] [--json]
```

Flag usage is listed below; query valid values for the active profile with `parameters --json`. Other generation parameters can be set via `settings set params.<key> <value>` — see [Settings Reference](settings.md).

| Flag | Description |
|---|---|
| `<prompt>` | Multiple words can be written directly without quotes |
| `--prompt` | Adds another prompt (repeatable); multiple prompts are submitted in the app's batch mode, and one failure does not affect others |
| `--image` | Reference image (repeatable): a local image file (`png`, `jpg`, `webp`, `gif`; relative paths resolve from the current working directory) or an image ID from history; the limit depends on the active model, and exceeding it returns an error without creating a task |
| `--size` | Explicit width×height such as `1536x1024`, or `auto`; built-in Seedream size mode also accepts resolution tiers. For custom aspect-ratio and tier modes, use the next two flags |
| `--aspect-ratio`, `--resolution` | Aspect ratio and resolution tier, e.g. `16:9`, `2K`; valid values depend on the active model or custom provider's size options; cannot be combined with `--size` |
| `--quality` | Quality tier; use an enabled value from `parameters.quality.options` |
| `--complexity` | Pre-render planning level; see `parameters.complexity` for availability |
| `-n` | Number of images per task |
| `--format`, `--compression` | Output format and compression quality; see `parameters.output_format` and `parameters.output_compression` |
| `--frames`, `--frame-duration` | GIF frame count and duration per frame in milliseconds (defaults: `9` frames, `200` ms) |
| `--moderation` | `auto` or `low` |
| `--transparent` | Transparent background; unsupported for `jpeg`, and also unsupported for `svg` and `gif` when a custom provider does not map `$params.background` |
| `--output` | Copies resulting images to this directory (created if missing); files are named `task-<task-id>`, with `-01`, `-02` suffixes when a task produces multiple images |

Omitted generation flags inherit the app's saved values; flags passed on the command line are saved for subsequent generations. While a batch is running, the app does not accept new generation requests.

**Query and generate example**: Assuming the active profile supports reference-image editing and JPEG output, query available parameters under those conditions first, then submit generation:

```
gpt-image-playground parameters --with-images --format jpeg --json
gpt-image-playground generate change the background to a beach --image D:\Pictures\cat.png --format jpeg
```

After submission succeeds, a line with the submitted task ID(s) is printed to stderr first; once all tasks finish, each task's result and image paths are printed. Image paths point to files in the app's data directory (named by image ID) and are read-only — do not modify, move, or delete them.

JSON:

```json
{"tasks":[{"task_id":"…","status":"done","image_ids":["…"],"files":["…"],"failed_images":0}],"submitted":1,"requested":1,"files":["…"]}
```

- `status` is `done`, `error` (with `error` describing the reason), or `deleted` (deleted by the user before completion).
- `submitted` less than `requested` means batch submission was stopped partway through.
- When `--output` is passed, `copied` is included with the copied file paths.
- Each succeeded task also includes `outputs`, using the per-item dimension and failure format described under `history` below.
- If all tasks fail, the command exits as an error.

## history

```
gpt-image-playground history [<task-id>…] [--limit <count>] [--offset <count>] [--json]
```

Lists tasks in reverse chronological order: task ID, status, prompt, parameters, API profile, model, creation time, reference and output image IDs, image paths, and failure reason. `--limit` is 1–50 (default `10`); `--offset` skips earlier entries for pagination. When task IDs are provided, only those tasks are returned, ignoring `--limit`, with any unfound IDs listed in `missing`.

`status` is `running`, `recovering`, `done`, or `error`. `params` contains the request parameters, and `outputs` lists each image result in order with a 1-based `index`:

```json
[{"index":1,"image_id":"…","width":1024,"height":1024,"aspect_ratio":"1:1","resolution":"1K"},{"index":2,"error":"Generation failed"}]
```

Saved images include `image_id`, `width`, `height`, `aspect_ratio`, and `resolution`. Aspect ratio and resolution tier are inferred from the file dimensions; if unreadable, all four dimension fields are `null`. Images that were generated but not downloaded include `url`, plus `download_error` if download failed. Failed items include `error`.

## result delete

```
gpt-image-playground result delete <task-id> <result-index> [--json]
```

Deletes a single image or failed record from a completed task, using an index from `history`'s `outputs[].index`. The last remaining item cannot be deleted individually — delete the entire task in the app instead. Indices shift after deletion, so re-read `history` before deleting another item.

If the image is still referenced by other tasks or conversations, its underlying file is kept. JSON: `{"task_id":"…","deleted_index":2}`.

## image

```
gpt-image-playground image <image-id-or-task-id> [--output <dir>] [--json]
```

Prints the file path(s) for an image (or all images of a task when given a task ID); `--output` saves an additional copy. JSON: `{"image_ids":[…],"files":[…]}`.

## settings

```
gpt-image-playground settings [--json]
gpt-image-playground settings set <key> <value> [--json]
```

`settings` prints preferences, image generation parameters, the active profile, API profiles (excluding API keys), custom providers, and proxy settings. See [settings.md](settings.md) for all fields.

`settings set` accepts three kinds of keys:

- Preferences use the key name directly, e.g. `batchPromptConcurrency`.
- Image generation parameters use the `params.` prefix, e.g. `params.quality`.
- Proxy settings use `proxy.mode` and `proxy.url`.

Value syntax: write `true` / `false` for booleans, bare numbers for numbers, JSON arrays for lists (e.g. `'["a","b"]'`), and plain text for everything else. To store a number as a string, pass a quoted JSON string such as `'"123"'`.

## profile

```
gpt-image-playground profile use <profile-id> [--json]
gpt-image-playground profile fetch-models [--id <profile-id>] [--append [model-id...]] [--json]
gpt-image-playground profile save <JSON> [--id <profile-id>] [--activate | --no-activate] [--json]
gpt-image-playground profile delete <profile-id> [--json]
```

`profile fetch-models` fetches the full model list from the active profile's provider and automatically filters out unsupported legacy or incompatible models; it prints one supported model ID per line, followed by any filtered models and their reasons at the end. Custom providers must configure model list mapping first; cursor-paginated endpoints also require the next-cursor path and query parameter name — see [Custom Provider](custom-provider.md). Use `--id` to target another profile, and `--json` to get an object with `profile_id`, `models`, and `unsupported_models`.

`--append` removes any legacy models in the existing list that are no longer supported, then deduplicates and appends the fetched supported models to the end, or appends specific models such as `profile fetch-models --append example-a example-b` (passing an unsupported model returns an error). When appending, it outputs the full saved list.

- `use` switches the active API profile and uses that profile's selected model.
- `save` creates a new profile when `--id` is omitted and activates it by default (`--no-activate` skips activation); with `--id`, it updates only the provided fields, and `--activate` also activates it. See [settings.md](settings.md) for fields, plus `apiKey`.
- Pass `-` for `<JSON>` to read from stdin, which is safer for longer payloads or values containing quotes:

```
echo '{"name":"My Profile","baseUrl":"https://api.example.com/v1","apiKey":"…","model":"gpt-image-2"}' | gpt-image-playground profile save -
```

To switch the model within a profile, update `selectedModel` to a value from that profile's model list; add `--activate` to activate the profile at the same time:

```
echo '{"selectedModel":"<model-id>"}' | gpt-image-playground profile save - --id <profile-id> --activate
```

## provider

```
gpt-image-playground provider save <JSON> [--id <provider-id>] [--json]
gpt-image-playground provider delete <provider-id> [--json]
```

`<JSON>` is the provider Manifest (see [custom-provider.md](custom-provider.md)) and also accepts `-` to read from stdin. With `--id`, the submitted full Manifest replaces the existing definition; read the current definition from `custom_providers` via `settings --json` before editing. Deleting a custom provider switches any API profiles using it back to the OpenAI-compatible API.

## Exit Codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Error: app is not running, or app returned an error (e.g. invalid parameters, all generations failed); reason is written to stderr |
| 2 | Invalid arguments; reason is written to stderr |

Interrupting a command (`Ctrl+C`, or termination by an AI tool) does not cancel tasks already started inside the app.
