# dsh-ptc-lite

The PTC-Lite mode as one installable bundle: two agent presets, the
system-prompt trim they ride with, the plugin that makes search results terse,
and the plugin that retries the transient Windows file-mutation failure.

Everything here used to be inline in
`C:\Users\korac\.dsh\profiles\web\cordis.patch.yml` (a ~200-line preset
declaration) plus a profile-local `plugins/trim-system-prompt.mjs`. The profile
now keeps only the deployment preference for *which* preset is selected —
`@deepseek-ai/dsh-agent-preset-registry` with `selectedDefault: ptc-lite` — and
this package owns the rest.

## What it adds

| Row | Kind | What it does |
|---|---|---|
| `preset-ptc-lite` | `@deepseek-ai/dsh-agent-preset` | Declares the `ptc-lite` preset: PTC mode with `goal`/`todo`/plan mode/`present`/workflow removed, and a native Windows bash on Windows |
| `preset-ptc-lite-cordis` | `@deepseek-ai/dsh-agent-preset` | The same composition plus `cordis_inspect`, plugin-manager and plugin-market tools, a Harness-customization persona, and the Web surface section kept |
| `prompt-trim` | `dsh-ptc-lite/trim-system-prompt` | Drops a deny list of prompt sections and trims the generated SDK text |
| `compact-search` | `dsh-ptc-lite/compact-search` | Shadows `grep`/`glob`/`read`/`bash`/`job_output` per agent: compact strings, with `read`'s opt-in `format: 'raw'` |
| `fs-retry` | `dsh-ptc-lite/fs-retry` | Wraps the `edit`/`write`/`apply_patch` dispatch and retries only `ReplaceFileW` EIO (Win32 1175) five times, after 0.3/0.6/1.0/2.0/4.0 s |
| `ptc-runtime` (override) | `@deepseek-ai/dsh-ptc-runtime-node` | Raises `run_code`'s default outer deadline from 120 s to the runtime ceiling, 600 s |

## Windows shell: `dsh-bash-native`

PTC-Lite no longer follows the deployment's shell. It used to gate its
`tool-bash`/`tool-pwsh` rows on the `gitBashShell` service that the Git for
Windows bundle publishes, which made the preset depend on that bundle's executor.
On Windows the preset now carries its own shell:

- a `shell-native` realm group isolates the `shell` service (so no other preset's
  executor is displaced) and mounts `dsh-bash-native` — a native POSIX bash with
  no MSYS runtime and no Git for Windows install;
- the harness `@deepseek-ai/dsh-tool-bash` is mounted **inside** that group, so
  its `inject: ['shell']` resolves the native engine;
- off Windows the group is disabled and the top-level `tool-bash` row keeps
  base's switch (bash on POSIX);
- `tool-pwsh` is gone from the preset: on Windows the shell is bash, and off
  Windows base already disables PowerShell.

`dsh-bash-native` must be installed in the profile on Windows
(`dsh plugin --profile web add dsh-bash-native`); it is declared as an optional
peer dependency so a POSIX-only install can skip it. `requireEngineOnLoad: true`
(and `confine: true`) mirrors the configuration of bash-native's own presets: a
Windows host whose engine cannot be resolved fails the preset at mount instead of
offering a `bash` tool that fails on every call.

## The result policy

PTC mode hands the model's program each tool's **canonical value**. So the bytes
the model actually reads are whatever its own `console.log` prints — and the
host's `grepMaxMatches: 250` / `globMaxResults: 100` are *rendering* caps that
never fire for a `run_code` sub-dispatch. One measured wide search
(`grep "fn "` over a vendored Rust tree) returned 1,613 matches = 226,235 B
≈ 56k tokens in a single call.

The fix is structural rather than advisory: `compact-search` re-registers the
five tools in each agent's own scope with `output.schema = { type: 'string' }`
— `read` included, with an opt-in `format: 'raw'` argument instead of an extra
output field — which `renderToolsSdk` projects into the SDK as typed bindings.
The model's existing habit (`console.log(await tools.grep(...))`) already prints
compact text, and no new tool name has to be remembered.

| Tool | Printed | Lifeboat |
|---|---|---|
| `grep` | per-file groups, 40 matches (max 5 per file, path order), then a count header with "search too broad, narrow it" | none needed: re-running narrower is the fix |
| `glob` | 60 paths + the same instruction | none needed |
| `read` | every line, verbatim, `N⇥text`, plus the host's paging footer; `format: 'raw'` returns only the untouched original file slice | the window's own `offset`/`limit` |
| `bash` | stdout verbatim, or a 6,000-char window (40% head / 60% tail) when there is more of it; markers only when something notable happened | the host `spillPath`, else a log this plugin writes first |
| `job_output` | a 4,000-char window (same 40/60 split) | every read is appended to `<session>/jobs/<job_id>.log` first |

Why the sample is ordered by path rather than by discovery: ripgrep walks with
several threads, so the host's flat match array is in **completion** order.
Three identical `grep "fn "` calls over one tree returned the same 1,613 matches
in the same 73 files, yet started with `context_guard.rs`/`binary.rs`, then
`background_status.rs`/`binary.rs`, then `binary.rs`/`background_status.rs`
(measured with the packaged `rg` binary). A head window taken in that order
prints a different sample on every call while claiming to show "the first 40", so
the plugin sorts by `(path, lineNumber)` first: one call is repeatable, the
header is true, and `max 5 per file` keeps the window from collapsing onto one
dense file (measured: 4 of 73 files uncapped, 10 with the cap).

Two rules the code is built around:

- **Re-derivable output may be capped** (searches), because a too-broad search is
  a wrong search — and the cap says so loudly rather than quietly narrowing.
- **Non-re-derivable output may not** (shell stdout, job reads). Measured host
  behaviour: output below `maxOutputBytes` (64,000 B) comes back complete with
  `truncated: false` and `spillPath: null` — it exists nowhere else — so the rule
  is *never print less than you persist*.

`read` is never capped *by this plugin*: it is content the model asked for, and
a partial answer only forces a second read (only the JSON envelope is dropped
from the default view). It stays a **single string** in every mode: the default
view above, or — with the opt-in `format: 'raw'` — the original file slice for
the call's `offset`/`limit` (through EOF when `limit` is omitted), read back from
the file rather than from the lossy canonical window. Line endings, trailing
whitespace, a BOM and lines longer than `readMaxLineLength` therefore survive
byte-for-byte, with no line numbers, header or footer — raw mode is for writing
the text back or handing it to another tool unchanged. The modes are mutually
exclusive on purpose: a careless `console.log(await tools.read(...))` prints one
copy of the file, never the numbered view and the raw text together.

Two other layers do bound the default view, and in PTC both apply:

1. the host's per-call read caps (`readLimit`, `readMaxBytes`,
   `readMaxLineLength`), which cut the VALUE itself;
2. `dsh-spill-policy`'s `maxInlineTokens`, which bounds the model-facing result
   and exempts exactly one tool by name (`exec.name === "read"`) — so a native
   `read` is exempt while the same bytes inside a `run_code` result are not.

Measurements on a 158,133 B / 3,712-line file: with the shipped caps a plain
`read` returned lines 1-1192 (51,338 printed characters, the rest cut by
`readMaxBytes: 51200`), and `maxInlineTokens: 12500` (~50,000 characters) trimmed
that window by only about 1 KB — so the read cap, not the policy, was the wall.
This preset raises the read caps for its own agents (8,000 lines / 200 KB) and the
deployment's patch file matches the budget (`spill-policy: maxInlineTokens:
55000`); the same read now arrives whole (175,529 characters, `(End of file -
total 3712 lines)`). Widening layer 2 is deployment-wide on purpose: a second
policy mounted inside the preset would only add a tighter bound.

### Reading a host definition after DSH 0.2.3

`compact-search` installs its string-valued shadows by copying each host tool's
definition. DSH 0.2.3 moved `ctx.tools.get(name, agent)` onto the selected root
registry, and a PTC root exposes only its `run_code` entry — verified against
the installed code and the live service: `getAll(agent)` is `['run_code']` and
`get('grep', agent)` is `undefined`. The plugin therefore copied nothing and
installed no shadows, so in PTC mode `grep`/`glob`/`read`/`bash`/`job_output`
handed the program the host's structured values instead of compact strings.

The scope's **registration view** is still there: it is the source `setRoot()`
hands to every root (`ToolsService.registrations`, `{ get(name, scope),
getAll(scope) }`), and a root resolves its own bindings through it. That is the
question this plugin actually asks — *which definition would `grep` resolve to
for this Agent* — and it answers it under either root. The plugin now tries the
documented `get()` first (right wherever it answers: every 0.2.2-or-earlier
host, and every native root) and falls back to that view, locating it by exact
field and then by shape so a rename upstream is survivable. When neither
answers, `shadowInto` logs one warning instead of failing silently — a missing
shadow is invisible in every later step, which is exactly how 0.2.3's break
presented.

The fallback reads a field that `@deepseek-ai/dsh-tools` types as private, so it
is the one line here that an upstream refactor can break. Two things bound that
risk: the warning makes a future break loud on the next Session, and `read`'s
`format: 'raw'` (the feature no supported hook can restore, because the tool
schema is the host's) stays in the copy path rather than being redesigned away.
The supported alternatives were measured and rejected: replacing the rendered
**content** in a scoped `tools/post-execute` restores compact printing — the PTC
runtime shows a binding's content text on direct inspection
(`PtcInspectableValue`) — but leaves the structured value and the SDK signature
in place and cannot add `read`'s argument; replacing the **value** is revalidated
against the host's own `output.schema`, so it cannot change a tool's output
contract either. `fs-retry` could take the first route precisely because it only
needs to re-run a body, not to reshape a result.

## Windows mutation retry

On Windows, an existing file is published through `ReplaceFileW`
(`@deepseek-ai/dsh-fs-local`). While another process briefly holds the
destination — an editor indexing it, an antivirus scanner, a file watcher —
that call returns `ERROR_UNABLE_TO_REMOVE_REPLACED` (1175), which the backend
reports as `ReplaceFileW EIO (Win32 1175)`. The host has no retry on this path,
so a transient race fails an otherwise correct `edit`, `write` or
`apply_patch`.

DSH 0.2.3 moved `ctx.tools.get()` onto the selected root registry, and a PTC
root exposes only its `run_code` entry, so the pre-0.2.3 shadow (copy the
inherited definition, replace `execute`) no longer resolved anything and the
retry silently stopped. `fs-retry` now registers one `tools/execute` listener on
the preset row's scope — the registry's documented around-dispatch waterfall
("for timeout, retry, or metrics") — and re-runs the resolved definition body
(`exec.definition.execute`) after a transient failure. Cordis admits only one
`next()` per listener, so the body is called directly with the same parsed
arguments and execution object the pipeline would have used; the pipeline
normalizes its value through the host definition, so the SDK signature, the
renderer and the diff-card hooks remain the host's own and the discarded first
failure never becomes visible.

Only that one error is retried; every other failure (stale version, unread
target, permission denial, unrelated I/O) passes through immediately, so the
plugin never slows a real failure down. At most five retries follow the first
attempt, with 0.3 s, 0.6 s, 1.0 s, 2.0 s and 4.0 s of backoff — six attempts in
total, about eight seconds before the error is surrendered. The tail is
measured, not guessed: session logs from the affected Windows host show
recoveries after 0.3 s (the common case), after 0.9 s, and after 2.1 s, and the
holds that outlived the earlier ~1.9 s budget are exactly the ones that still
surfaced as 1175. The whole tool body re-runs per attempt, which re-resolves the
write intent and stale-version guard: a failed `ReplaceFileW` leaves the
destination untouched, so the retry sees the same file, while a file that changed
in between correctly fails the guard instead of being overwritten. A multi-file
`apply_patch` that already committed an earlier operation returns a successful
partial report instead of throwing, so it is never retried — only the no-change
refusal (the first operation failed and every later one was skipped) is.

If every attempt fails, the last real error is thrown back into the pipeline, so
the model still reads `ReplaceFileW EIO (Win32 1175)` and can act on it.

## One mutation surface

DSH 0.2.3 gives `tool-fs` per-tool switches, and the Web surface disables the
host-level `tool-fs` row, so disabling a tool in the preset really removes it
for that preset's agents. PTC-Lite keeps `apply_patch` (create, update, delete,
move — one call, one diff card) and turns `edit`/`write` off:

```yaml
- id: tool-fs
  config:
    write: false
    edit: false
    applyPatch: true   # defaults to the resolved `edit` value
```

This is configuration only, confined to the preset, and removes the two tools'
guidance sections with their registrations; no other preset is affected.
`fs-retry` still lists `edit` and `write`, so re-enabling them needs no plugin
change.

## The Cordis customization preset

`ptc-lite-cordis` is the `ptc-lite` composition plus what an agent needs to
customize the running Harness rather than only the workspace. Its plugin-tree
delta is exactly four things, and a test (`the two presets differ only by the
documented deltas`) flattens both trees and fails on any other drift:

1. **Persona.** The prefix gains
   `You are a coding agent powered by the {{model}} model. You help the user customize DeepSeek Harness itself.`
   above the base behavioral lines. `{{model}}` is a registered prompt variable
   (`agent-loop`), interpolated strictly at assembly.
2. **Customization tools.** `tool-cordis` registers `cordis_inspect` (the
   read-only runtime API directory; it reads the host's `cordis-host-runner`
   registry). `@deepseek-ai/dsh-plugin-manager/tools` and
   `@deepseek-ai/dsh-plugin-market/tools` add live profile management and market
   search; both wait for `profileContext`, so they stay out of a run with no
   profile to edit.
3. **Prompt trim.** Its `prompt-trim` row passes
   `deniedSections: [harness:source, ui:deliverable-file-references]` — the base
   list minus `app:web-surface` — because this agent is meant to work on the Web
   UI and needs the surface paragraph. The plugin's default list still contains
   `app:web-surface`, so `ptc-lite` is unchanged.
4. **Terse results.** `compact-search` gets `presetId: ptc-lite-cordis`, so its
   selection gate belongs to this preset rather than the base one.

Everything else — Windows-native shell group, read caps, `apply_patch`-only
mutation surface, `fs-retry`, compaction, delegation, web, presentation — is
byte-identical to `preset-ptc-lite`. A preset's `plugins` is a literal entry
list, so the block is a copy; the drift test is the guard.

## Scope: PTC-Lite only

`fs-retry` needs no gate: it listens on `tools/execute`, a scope-filtered event
whose carrier routes up the calling Agent's scope chain, so a listener mounted on
this preset's row hears only Agents composed with this preset — including a
Session created under another preset and switched here afterwards. A Session
that switches away leaves the preset scope in its chain and stops matching.

`compact-search` still re-registers a host tool in each agent's **own** scope
layer. That layer is keyed by the agent, not by the preset, so it is one rebind
away from outliving the preset that justified it. Its confinement is therefore
built into the plugin rather than assumed from event routing:

- `agent/created` **is** scope-filtered by DSH: its carrier routes up the agent's
  scope chain, so only a plugin mounted under the agent's own preset revision
  hears it. The plugin additionally re-checks
  `agentPresets.composedPreset(agent.ctx)` when that service is available.
- `agent-preset/selected` is **not** filtered. The preset registry re-emits it
  on the host context (`ctx.emit('agent-preset/selected', …)` in
  `dsh-agent-preset-registry`), and a preset row is mounted at boot whether or
  not any Session uses it, so every mounted preset hears every Session's switch.
  The plugin gates on the committed identity: the event names the preset it
  selected, and only `config.presetId` (default `ptc-lite`, restated in
  `cordis.patch.yml`; the Cordis preset restates its own id) may install
  shadows. Selecting another preset installs nothing at all.
- Leaving the preset **unregisters** that agent's shadows. The plugin keeps one
  disposer list per Session; a selection for a foreign preset releases it, and
  `agent/disposed` drops the entry (so a long-lived preset does not retain dead
  agent contexts). Without this, a Session switched from PTC-Lite to another
  preset while any PTC-Lite Session kept the preset mounted would keep a
  string-valued `grep` and a `format`-carrying `read` in its own layer.

`presetId` is the only knob: a deployment that renames the preset id updates the
row's config, not the plugin code.

## Layout

```
cordis.patch.yml                 the bundle's patch layer (2 presets + 3 plugin rows + the host runtime override)
trim-system-prompt/index.js      prompt trim plugin
compact-search/index.js          terse-result plugin (renderers + shadow registration)
fs-retry/index.js                Windows mutation retry plugin (tools/execute wrapper)
*/locale/{en,zh}.json, */icon.svg   Plugin Manager display metadata
test/                            node --test suites, fixtures taken from host schemas
```

## Install and update

Published to npm as [`dsh-ptc-lite`](https://www.npmjs.com/package/dsh-ptc-lite)
(ISC):

```console
# in the DSH plugin manager, or equivalently:
dsh plugin --profile web add dsh-ptc-lite

# Windows only: the native bash engine the preset mounts
dsh plugin --profile web add dsh-bash-native
```

For development against this checkout, link it instead — edits are live after a
host restart (or a file rename — see the gotcha below):

```console
dsh plugin --profile web add D:\Koracan\source\typescript\ptc-lite
```

The profile's `package.json` then carries
`"dsh-ptc-lite": "link:D:/Koracan/source/typescript/ptc-lite"` and
`dsh-ptc-lite` in `dsh.profile.bundles`. Removing it (`remove_bundle`) leaves
`selectedDefault: ptc-lite` pointing at a preset that no longer exists, so
restore the inline declaration or select another preset first.

## Verification

```console
cd D:\Koracan\source\typescript\ptc-lite
node --test

# the one premise the design rests on, against the installation's real renderer:
DSH_TOOLS_DIR="C:/Users/korac/AppData/Local/mise/installs/npm-deepseek-ai-dsh/<version>/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tools" node --test test/sdk-render.test.mjs

# every row this bundle mounts still exists in the installed DSH and accepts its config:
node --test test/patch-rows.test.mjs

# the retry wrapper and each shadow signal, against the installation's real Cordis,
# plus the retry inside the real tool pipeline (deferred while DSH is unavailable):
node --test test/host-wiring.test.mjs test/fs-retry-wiring.test.mjs test/fs-retry-pipeline.test.mjs

# the tool-registry lookup both shadow paths rest on, against the installation's
# real ToolsService and a real PTC root:
node --test test/tool-registry.test.mjs
```

`dsh` exports `DSH_INSTALL_DIR` for every command it runs, so inside a DSH
session the last two commands need no environment at all; elsewhere set it to
`…/node_modules/@deepseek-ai/dsh` yourself, or they skip.

The first command covers the renderers against canonical host shapes,
registration behavior, the prompt trim, the retry schedule and error
classification (including the real `dsh-fs-local` wrapper when
`DSH_INSTALL_DIR` is available), and the manifest/exports/display resources.
The second proves with the real `renderToolsSdk` that
`output.schema = { type: 'string' }` renders as a string binding, that `read`'s
opt-in `format` enum appears as a documented `"view" | "raw"` argument on a
string-returning binding, and that the host's structured output would have
rendered as a nested object instead. The
third is the upgrade guard: it resolves every specifier in `cordis.patch.yml`
against a real installation and runs each plugin's own `Config` schema, so a
release that deletes an exports subpath or renames a config key fails here
instead of as a preset that silently disappears from the mode menu. The fourth
mounts `compact-search` on a real Cordis app and checks that both
`agent/created` and `agent-preset/selected` produce the shadows, that a foreign
preset's selection (and a foreign Agent's `agent/created`) produces nothing,
that leaving the preset unregisters them, and that disposing the plugin removes
them. The fifth does the same for `fs-retry`'s scope confinement through a real
`tools/execute` waterfall (a sibling preset's Agent is not wrapped, a Session
switching away stops matching, and disposing the plugin removes the listener).
The sixth drives the wrapper through the public `ctx.tools.execute()` entry
point, proving the retried value is normalized by the host definition and a
persistent 1175 still reaches the model as an error. The seventh mounts the real
`ToolsService`, selects a real `PtcToolRegistry` as its root, and pins both halves
of the 0.2.3 change: the documented lookup returns `undefined` for `grep` under
that root, and the shadow that `compact-search` installs anyway is what the root
binds for the Agent (string-valued, delegating to the host body, gone when the
plugin instance is disposed). The upgrade guard also
flattens both presets and fails if they differ by anything but the four
documented `ptc-lite-cordis` deltas. Run the live ones against the new version
right after every DSH upgrade.

End-to-end acceptance of `compact-search` needs an agent created after the change
(its shadow is registered per agent); `fs-retry` is installed with the preset
itself. The acceptance run of 2026-10-14 gives the shape of it; a fresh run
repeats those six checks in a new PTC-Lite session, and is the read-out worth
repeating after a host upgrade — the seam above is the one part a DSH release
can break:

1. `typeof (await tools.grep({pattern:'fn ', path:'<a wide tree>'}))` prints
   `string` — the canonical value really is a string;
2. that same wide `grep` prints a count header + "narrow it", byte-identical on
   repeated calls (measured: 1,613 matches in 73 files, 2,940 chars / 51 lines
   for 40 printed matches);
3. `seq 1 8000` returns a window plus a pointer whose file holds all 8,000 lines
   — below the host spill threshold, so the log is this plugin's;
4. `seq 1 60000` does the same with the host's own spill file (348,894 B,
   60,000 lines);
5. `tools.bash({ run_in_background: true })` still returns a job id, and
   `job_output` appends each read to `out/<session>/jobs/<job_id>.log`;
6. `tools.read({ file_path: …, limit: 5 })` prints `N⇥text` plus the host footer,
   and `tools.read({ file_path: …, limit: 5, format: 'raw' })` returns exactly the
   original five lines including their line endings — both are one string, and
   the argument is `file_path`, not `path`; a plain `read` of a 158 KB file
   returns all 3,712 lines (175,529 characters) with no cap footer in the default
   view, instead of the 1,192-line window the shipped `readMaxBytes: 51200`
   produced.
