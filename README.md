# dsh-ptc-lite

PTC-Lite mode for DeepSeek Harness as one installable bundle: the `ptc-lite`
and `ptc-lite-cordis` agent presets, a system-prompt trim, compact tool results,
and a retry for the transient Windows file-mutation failure.

[中文说明](README.zh.md)

## Requirements

- DSH `>=0.2.3-alpha.3`.
- **Windows:** `dsh-bash-native`. The preset mounts its own native bash there and
  fails at mount rather than offering a `bash` that cannot work. On POSIX it is
  neither installed nor needed.
- A deployment spill budget that lets the preset's read caps through:
  `spill-policy: maxInlineTokens: 55000` in the profile's patch file. With the
  default budget, large reads are trimmed again downstream.

## Install

```console
dsh plugin --profile web add dsh-ptc-lite
dsh plugin --profile web add dsh-bash-native   # Windows only
```

Then select the preset in the mode menu, or set it as the default in the
profile (`@deepseek-ai/dsh-agent-preset-registry` → `selectedDefault: ptc-lite`).

- A **new Session** picks it up; Sessions already open keep their preset until
  they switch. Compact results are registered per agent, so an old Session shows
  the host's structured tool values instead.
- **Update:** run the same `add` command again.
- **Remove:** select another preset *first* — removing the bundle leaves
  `selectedDefault: ptc-lite` pointing at a preset that no longer exists.
- **Development:** link the checkout instead (`dsh plugin --profile web add
  D:\Koracan\source\typescript\ptc-lite`); edits take effect after a host restart
  or a file rename.

## What the agent gets

| Area | Behaviour |
|---|---|
| Mode | PTC: the model writes a program and calls tools from inside `run_code`. `goal`, `todo`, plan mode, `present` and workflows are removed. |
| `run_code` deadline | 600 s (the runtime ceiling) instead of 120 s. |
| File mutations | `apply_patch` only — create, update, delete, move in one call. `edit` and `write` are disabled. |
| `read` | Numbered `N⇥text` view, up to 8,000 lines / 200 KB per call. `format: 'raw'` returns the untouched byte-exact slice for writing back. |
| `grep` / `glob` | 40 matches (max 5 per file, path order) / 60 paths, plus a count header and "search too broad, narrow it". Re-run narrower for more. |
| Long `bash` / `job_output` | A 6,000 / 4,000-character window plus a pointer to the full log. Every `job_output` read is appended to `<session>/jobs/<job_id>.log`, which the model can read. |
| Windows writes | `ReplaceFileW EIO (Win32 1175)` is retried up to 5 times (0.3 s → 4 s backoff, ~8 s total). Any other error fails immediately. Applies to the `ptc-lite` and `ptc-lite-cordis` presets by default; set the host `fs-retry` row's `config.allPresets: true` to apply it to every preset. |
| Prompt | Several sections dropped, including `harness:source` and `ui:deliverable-file-references`. |

## The two presets

`ptc-lite` is for working on the workspace. `ptc-lite-cordis` is the same
composition plus what it takes to customize the Harness itself: a customization
persona, `cordis_inspect`, live plugin-manager and plugin-market tools, and the
Web-surface prompt section kept. Everything else is identical.

## Layout

```
cordis.patch.yml            the bundle's patch layer (presets, plugin rows, runtime override)
trim-system-prompt/         system-prompt section removal
compact-search/             terse tool results (renderers + per-agent shadows)
fs-retry/                   Windows mutation retry
locale/, */locale/          Plugin Manager display metadata
```

## When something is off

- **No `bash` tool on Windows** — `dsh-bash-native` is missing; that failure is
  intentional, not a fallback.
- **Tool results are objects, not compact strings** — the Session was created
  before the install. Start a new one.
- **A large `read` still comes back cut** — the deployment's
  `spill-policy: maxInlineTokens` is still at its default.
