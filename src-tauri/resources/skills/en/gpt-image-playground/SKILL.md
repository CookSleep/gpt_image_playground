---
name: gpt-image-playground
description: Generate and edit images with the user's GPT Image Playground app on this Windows PC through its `gpt-image-playground` CLI, and read or change everything in the app's settings (API profiles and keys, models, providers, custom providers, image parameters, batch prompts, proxy and other preferences). Use when the user asks to draw, generate, edit or restyle an image (e.g. "draw a...", "generate an image of...", "edit this image to...", "generate with GPT Image Playground") or look up past results in its history; also when they want to add or switch an API profile, set an API key, change the model, size, quality or other parameters, or configure a custom image API provider in the app.
---

# Generate Images and Manage Settings with GPT Image Playground

GPT Image Playground is an image generation app on the user's PC. Its CLI `gpt-image-playground` operates directly on the running app: image generation uses the active API profile and parameters in the app and results appear in the app's history; changing settings behaves the same as using the Settings page and updates the UI immediately.

## Invocation

- If "Add to PATH" was checked during installation, invoke `gpt-image-playground` directly; otherwise use the full path, which defaults to `%LOCALAPPDATA%\GPT Image Playground\bin\gpt-image-playground.exe`. See [references/cli.md](references/cli.md) for flags and JSON fields.
- The app must remain open. If the CLI reports that the app is not running, ask the user to open it and try again.

## Image Generation

First run `parameters --json` to inspect the parameter panel for the active profile and model: current values, available options, numeric ranges, and disabled reasons. Use `--input-count` to specify the number of reference images, and combine with generation flags such as `--format` or `--quality` to query options under those conditions.

Command examples:

```
gpt-image-playground generate an orange cat lying on a keyboard
gpt-image-playground generate change the background to a beach --image D:\Pictures\cat.png --size 1536x1024
gpt-image-playground generate --prompt "spring forest" --prompt "winter forest" -n 2
gpt-image-playground generate a sandy beach --aspect-ratio 16:9 --resolution 2K
```

- `generate` waits until all images finish generating and often takes several minutes — **always run it in the background**, then read the output once it finishes.
- After submission, it first prints the task ID(s), and when finished it prints the file path of each generated image, which can be opened directly. These files live in the app's data directory and are read-only — do not modify, move, or delete them; to save a separate copy, pass `--output <dir>`.
- Multiple `--prompt` flags are submitted together using the app's batch mode. While a batch is running, the app does not accept new generation requests; wait for it to finish.
- `--image` specifies reference images: local image file paths or image IDs from history (repeatable). The maximum count depends on the currently active model; exceeding the limit returns an error without creating a task.
- Flags like `--size`, `--quality`, and `-n` are saved as the app's active parameters and reused by subsequent generations; if you only want to use a value once, change it back afterward.
- To compare profiles, run `parameters --all --json`; to inspect a specific model, run `parameters --profile <profile-id> --model <model-id> --json`. Use `profile use <profile-id>` to activate a profile; to switch the model within a profile, update `selectedModel` with `profile save` (see [CLI reference](references/cli.md#profile)).
- Use `--aspect-ratio` and `--resolution` for aspect ratio and resolution tier; valid values depend on the active profile, and they cannot be used together with `--size`.
- Failures print the reason. Errors like authentication, quota, or content moderation will not succeed on retry — report them directly to the user.
- If the command is interrupted, generation continues inside the app: check results with `history <task-id>...` instead of regenerating.

## History

- `history` lists tasks in reverse chronological order, including task ID, prompt, parameters, image IDs, and image file paths; `history <task-id>...` shows only those tasks.
- `params` contains the request parameters; `outputs` lists each result item by index, with actual width/height plus inferred aspect ratio and resolution tier for succeeded items, and error messages for failed items. When image dimensions cannot be read, the dimension fields are `null`.
- `image <image-id-or-task-id>` prints the image file path(s).
- When the user asks to delete a specific result item, first inspect current indices with `history`, then run `result delete <task-id> <result-index>`. Only completed tasks are supported, and the last remaining item cannot be deleted individually; re-read indices after deletion.
- The user can copy task IDs and image IDs for you from the task details view in the app.

## Viewing and Changing Settings

Only change settings when the user asks, and state what will be changed beforehand; deletions cannot be undone, so confirm first. Query image generation options with `parameters --json`, and inspect all other current settings with `settings --json`. See [references/settings.md](references/settings.md) for each setting's meaning.

| Goal | Command |
|---|---|
| Change preferences, image parameters, or network proxy | `settings set <key> <value>` |
| Switch the active API profile | `profile use <profile-id>` |
| Fetch the full model list from the active profile's provider and optionally append to the profile | `profile fetch-models` (add `--append` to append) |
| Create or update an API profile, switch its model, or set an API key | `profile save <JSON>` (add `--id <profile-id>` to update) |
| Delete an API profile | `profile delete <profile-id>` |
| Integrate a third-party image API | Run `provider save <JSON>` first, then create an API profile using it; see [references/custom-provider.md](references/custom-provider.md) |
| Delete a custom provider | `provider delete <provider-id>` |

- API keys are write-only and cannot be read back; never repeat the user's key in your replies.
- Preset profiles marked `locked` only allow changing the API key and selected model.
- The app normalizes invalid values; rely on the actual saved values returned in the output.
- Clearing data, importing/exporting backups, cloud sync, and changing the data directory can only be performed in the app UI.

## Notes

- Pass `--json` when parsing output; non-ASCII characters are escaped as `\uXXXX`, so it parses reliably under any code page.
- Before reading plain-text output directly in Windows PowerShell 5.1, run `[Console]::OutputEncoding = [Text.Encoding]::UTF8` to avoid garbled non-ASCII text.
- Exit codes: `0` success, `1` error (app not running or app returned an error), `2` invalid arguments; error details are written to stderr.
