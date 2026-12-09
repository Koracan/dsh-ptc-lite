/**
 * Terse-by-default search, file, shell and job results for the `ptc-lite` preset
 * (part of `dsh-ptc-lite`).
 *
 * ## Why a shadow rather than a helper
 *
 * In PTC mode the model's program receives a tool's CANONICAL value, so the
 * bytes the model ends up seeing are whatever its own `console.log` prints from
 * that value. A helper module under a new name would be a new name to remember,
 * and the default action stays `console.log(await tools.grep(...))` with the
 * host's structured value. This plugin instead re-registers `grep`, `glob`,
 * `read`, `bash` and `job_output` under their existing names in each agent's own
 * scope, with
 *
 *     output.schema = { type: 'string' }
 *
 * for every shadowed tool — including `read`, whose output stays one string and
 * gains a mutually exclusive `format: 'view' | 'raw'` argument instead of an
 * extra raw field. `renderToolsSdk` projects those schemas through
 * `jsonSchemaToTs`, so the generated SDK declares
 * `grep(args: …) => Promise<string>` — the signature itself is the tutorial,
 * and the model's existing habit produces compact text with no new vocabulary.
 * This also closes the one cap the host cannot apply:
 * `grepMaxMatches`/`globMaxResults` are RENDERING caps, and PTC binds the
 * canonical value, so they never fire for a `run_code` sub-dispatch. A measured
 * wide `grep "fn "` over `vendor/fastctx/src` returned 1,613 matches =
 * 226,235 B (~56k tokens) in one call; a too-broad search is a wrong search, so
 * this plugin caps it and says so loudly.
 *
 * ## Why the printed sample is ordered here
 *
 * ripgrep walks with several threads, so `value.matches` arrives in COMPLETION
 * order, not path order: three identical `grep "fn "` calls over
 * `vendor/fastctx/src` returned 1,613 matches in 73 files EVERY time, but began
 * with `context_guard.rs`/`binary.rs`, then `background_status.rs`/`binary.rs`,
 * then `binary.rs`/`background_status.rs`. The SET is stable; the ORDER is not.
 * A head window taken in arrival order therefore prints a different sample on
 * every call, under a header claiming to show "the first 40" — a claim the tool
 * cannot keep, and one that makes a repeated call look like a changed world. So
 * the flat list is ordered by `(path, lineNumber)` here, which makes the call
 * repeatable and the header true, and the window additionally caps matches per
 * file: with no per-file cap the measured window covered 4 of 73 files (the
 * alphabetically first ones, whichever they are), while `max 5 per file` covers
 * 8-10 for about 200 more characters.
 *
 * ## Per-tool policy: cap only what can be re-derived
 *
 * | tool | printed | lifeboat |
 * |---|---|---|
 * | `grep` | per-file groups, 40 matches (max 5 per file, path order), count header + "too broad, narrow it" | none needed: re-running is the fix |
 * | `glob` | 60 paths + the same instruction | none needed |
 * | `read` | the numbered lines + host footer; `format: 'raw'` returns only the untouched original slice | the window's own `offset`/`limit` |
 * | `bash` | exit markers + a 6,000-char head/tail window | the host `spillPath`, else a log this plugin writes |
 * | `job_output` | a 4,000-char window | every read is appended to `<session>/jobs/<job_id>.log` first |
 *
 * Every log this plugin writes lives under `~/.dsh/ptc-helpers/out/<session-id>/`.
 * The session split is load-bearing rather than cosmetic: a job id is a short
 * per-session counter (`bash-332`), so two sessions in one host can hold the
 * same id, and a shared directory would make the second session append into the
 * first session's file while the printed pointer still claimed to be that
 * session's complete read.
 *
 * Shell stdout is the case that cannot be compressed freely: it is not
 * reproducible by re-running the command. Measured host behaviour on this
 * machine: output below `maxOutputBytes` (64,000 B) comes back in full with
 * `truncated: false` and `spillPath: null` — the text exists nowhere else — so
 * the rule here is NEVER PRINT LESS THAN YOU PERSIST. A host `spillPath` is the
 * lifeboat; without one this plugin writes the complete text before printing a
 * window and its path. `job_output` gets the same treatment because a stream
 * read CONSUMES its output and never repeats it.
 *
 * `read` is deliberately never capped *here*: it is content the model asked for,
 * and a partial answer only forces a second read. Only the JSON envelope
 * (`{"number":N,"text":"…"}`) is dropped from the default view. With
 * `format: 'raw'` the same tool returns the original file slice for the call's
 * `offset`/`limit` (through EOF when `limit` is omitted), read from the file
 * itself so line endings, whitespace and lines longer than the host's
 * `readMaxLineLength` keep their exact bytes. The two modes are mutually
 * exclusive: a careless `console.log(await tools.read(...))` therefore prints
 * one copy of the content, never the numbered view and the raw text together.
 *
 * That promise is bounded by two layers this plugin does not own, and in PTC
 * mode both of them bite:
 *
 * 1. the host's own per-call read caps — `readLimit` lines, `readMaxBytes`
 *    bytes, `readMaxLineLength` per line — which end the VALUE with
 *    `(Output capped. Showing lines …)` when they apply;
 * 2. `dsh-spill-policy`'s `maxInlineTokens`, which bounds the model-facing
 *    result. It exempts exactly one tool by name
 *    (`lib/index.js`: `exec.name === "read"`), so a native `read` arrives whole
 *    while the SAME bytes inside a `run_code` result — which is what PTC mode
 *    sends — get trimmed to a head/tail window plus a spill notice.
 *
 * The shipped numbers made the second layer nearly decorative and the first one
 * the wall: `readMaxBytes: 51200` cut a plain `read` of a 158,133 B file at line
 * 1192 of 3712, and `maxInlineTokens: 12500` (the estimator charges 4
 * characters per token, so ~50,000 characters) removed only the last ~1 KB of
 * that window. This preset therefore raises the caps for its own agents
 * (`readLimit: 8000`, `readMaxBytes: 204800`) and the deployment matches them
 * (`spill-policy: maxInlineTokens: 55000`): the same read now arrives whole —
 * 3,712 lines, 175,529 printed characters, footer `(End of file - total 3712
 * lines)` and no `(Omitted …)` notice. No preset-level row can widen layer 2: a
 * second policy instance only adds a tighter bound, so that number lives in the
 * deployment's patch file.
 *
 * ## Mounting
 *
 * A preset child row, registered AFTER the rows it shadows (`tool-fs`,
 * `tool-fs-search`, `tool-bash`, `tool-jobs`). A same-layer duplicate throws
 * ("duplicates within one layer fail"), so this plugin registers into each
 * agent's OWN scope, which shadows the preset's standing layer:
 * `agent.ctx.tools.register(definition)` puts the shadow in the nearest layer of
 * that agent's chain. Nothing else can do it: a preset row cannot re-register
 * `read` in its own layer, and the SDK is rendered from the registry.
 *
 * Two signals drive it, because an agent reaches this preset in two ways:
 *
 * - `agent/created` (serial, so the registration lands before the first prompt
 *   assembly) — a Session created with this preset already selected;
 * - `agent-preset/selected` — a blank Session is created with the deployment's
 *   default preset, so the Agent EXISTS before the user picks this one; the
 *   selection recomposes that same Agent and never re-emits `agent/created`.
 *   Without this second listener every session started through the mode menu
 *   would silently keep the host's structured tools.
 *
 * The registrations are tied to this plugin instance with `ctx.effect`, so a
 * preset switch away from this one tears the shadows down with the rows that
 * created them (otherwise a stale string-valued `grep` would outlive the
 * preset that justifies it).
 *
 * ## Confined to this preset
 *
 * `agent/created` arrives scope-filtered — the agent's carrier routes up the
 * scope chain, so only a plugin mounted under the agent's own preset revision
 * hears it. `agent-preset/selected` does NOT: the registry re-emits it on the
 * HOST context (`dsh-agent-preset-registry/src/index.ts`, `ctx.emit(...)`),
 * which admits every mounted preset's listeners, and a preset row is mounted at
 * boot whether or not any Session uses it. A selection handler that acted on
 * that event alone would therefore shadow agents belonging to OTHER presets:
 * picking "standard" in a blank Session while any PTC-Lite Session exists would
 * give that Session string-valued `grep` and a `format`-carrying `read`.
 *
 * Two rules keep the shadow inside the preset:
 *
 * 1. the committed selection is gated on identity — the event names the preset
 *    it selected, and only the row's own `config.presetId` (default `ptc-lite`)
 *    may install shadows. The optional `agentPresets.composedPreset(agent.ctx)`
 *    check is the same test read from the authoritative binding.
 * 2. leaving the preset removes what this plugin put in that agent's OWN scope.
 *    That layer is keyed by the agent, not by the preset, so it survives a
 *    rebind; the plugin-instance effect alone only runs when the preset
 *    REVISION is retired (bundle removed or replaced, profile reload, restart),
 *    and a revision whose last Session left stays mounted. A `Map` of
 *    per-Session disposers closes that gap, and `agent/disposed` drops the
 *    entry so a long-lived preset does not retain dead agent contexts.
 *
 * Verified facts this file depends on (`@deepseek-ai/dsh-tools` 0.2.3-alpha.3):
 * `renderToolsSdk` renders `output.schema` via `jsonSchemaToTs`; a `run_code`
 * dispatch binds the root's definitions for `exec.agent` and hands the program
 * `result.value` — wrapped in a `PtcInspectableValue` when the value is an
 * object and the result content is text — and `get(name, scope)` takes the
 * agent as its `ScopeKey`; the shell result's `stdout.text` is already a
 * truncated TAIL window whenever `stdout.spillPath` is set. For the
 * confinement: the registry declares and emits
 * `agent-preset/selected(sessionId, agentPreset)` — the preset id is the
 * second argument, and the emit carries no scope carrier; and
 * `agentPresets.composedPreset(agent.ctx)` reads the live binding through the
 * agent's scope parent.
 *
 * ## Reading the inherited definition after 0.2.3
 *
 * 0.2.3 made `ctx.tools.get(name, scope)` a ROOT lookup
 * (`ToolsService.get` → `selectRoot(scope).get(name, scope)`). A native root
 * still answers the scope's registrations, but this preset selects a PTC root,
 * which offers exactly one entry (`run_code`) and no other name at all — so
 * every `get()` in this file returned `undefined`, `shadowInto` found nothing
 * to copy, and the shadows stopped installing, silently. The upgrade guide
 * states the limit plainly: only `run_code` is listed under a PTC root, and
 * "nothing on `ctx.tools` lists a PTC root's bindings"
 * (`docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots`).
 *
 * The scope's registration view itself did not go away. It is the source
 * `setRoot()` hands to every root, kept as `ToolsService.registrations` —
 * `{ get(name, scope), getAll(scope) }`, whose `get` is the very `registered()`
 * that answered the pre-0.2.3 lookup, restrictions and inclusions included. It
 * answers the only question this plugin asks ("what would this Agent run for
 * `grep`?") under either root, and it is what a PTC root resolves its own
 * bindings through. {@link inheritedDefinition} therefore tries the documented
 * `get()` first — right, and free, wherever the root is native — and falls
 * back to that view, locating it by exact field and then by shape so a rename
 * is survivable. When neither answers, `shadowInto` warns once instead of
 * failing silently: a missing shadow is otherwise invisible in every later
 * step, which is exactly how this breakage presented.
 *
 * Nothing else can restore the contract for a PTC program. Only a registered
 * definition decides what a binding RETURNS — the SDK signature and the
 * canonical value the program prints both come from it — and only this
 * plugin's own scope can register one under a host tool's name. The supported
 * hooks reach the other projections only: a scoped `tools/post-execute` may
 * replace the model-facing content, and `exec.definition` hands a policy the
 * host definition, which is why `fs-retry` could migrate to that waterfall and
 * this plugin cannot.
 *
 * @module ptc-lite/compact-search
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Cordis plugin name. */
const name = 'compact-search'

/** The registry this plugin shadows rows in. */
const inject = ['tools']

// ── budgets ──────────────────────────────────────────────────────────────────

/**
 * Built-in budgets. The row's `config` may override any of them, and every
 * budget is applied when an AGENT is created (the shadow is frozen into that
 * agent's scope), so a config-only edit reaches subsequently created agents
 * through a live reload — no restart, unlike a code edit.
 */
const DEFAULTS = {
  /** Matches printed by one `grep`; the header states the total regardless. */
  grepMaxMatches: 40,
  /**
   * Matches printed for any ONE file before the window moves on. Without it a
   * single dense file can take the whole `grepMaxMatches` budget, and then the
   * sample says nothing about the other files: measured over
   * `vendor/fastctx/src` (`grep "fn "`), 40 matches span 4 of 73 files uncapped
   * (whichever sort first) and 8-10 files at 5 per file.
   */
  grepPerFileMatches: 5,
  /** Paths printed by one `glob`. */
  globMaxPaths: 60,
  /** Characters printed for one shell result. */
  shellMaxChars: 6000,
  /** Characters printed for one `job_output` read. */
  jobMaxChars: 4000,
  /**
   * Fraction of a printed window taken from the HEAD; the rest comes from the
   * tail. Weighted toward the tail because these are process streams: the start
   * is a command echo and progress noise, while the verdict — an `error:`
   * summary, `FAILED`, a passing/failing count, the end of a traceback — is at
   * the end. Files (`read`) are the opposite and are never windowed at all.
   */
  headShare: 0.4,
}

/** Largest file this plugin reads whole before windowing by bytes instead. */
const MAX_SCAN_BYTES = 256 * 1024

/** Chunk size of the line-range reader that backs `read`'s `format: 'raw'`. */
const RAW_CHUNK_BYTES = 64 * 1024

/**
 * Reject a budget that would print nothing, or a nonsense share.
 * @param value - the candidate value.
 * @param label - the config key, for the error message.
 * @returns the same value.
 */
function requirePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`compact-search: config.${label} must be a positive integer, got ${JSON.stringify(value)}`)
  }
  return value
}

/**
 * Validate one window share.
 * @param value - the candidate value.
 * @param label - the config key, for the error message.
 * @returns the same value.
 */
function requireShare(value, label) {
  if (typeof value !== 'number' || !(value > 0) || !(value < 1)) {
    throw new Error(`compact-search: config.${label} must be a fraction between 0 and 1, got ${JSON.stringify(value)}`)
  }
  return value
}

/**
 * Resolve the row's budget overrides against {@link DEFAULTS}.
 *
 * This package exports no `Config` schema — that needs a schemastery dependency
 * a `link:`-installed bundle on another drive cannot resolve — so the shape is
 * validated here instead, and a bad value fails the mount loudly rather than
 * silently printing the wrong amount.
 * @param config - the row's raw `config`, or nothing.
 * @returns the complete budget set.
 */
function resolveConfig(config = {}) {
  return {
    grepMaxMatches: requirePositiveInteger(config.grepMaxMatches ?? DEFAULTS.grepMaxMatches, 'grepMaxMatches'),
    grepPerFileMatches: requirePositiveInteger(config.grepPerFileMatches ?? DEFAULTS.grepPerFileMatches, 'grepPerFileMatches'),
    globMaxPaths: requirePositiveInteger(config.globMaxPaths ?? DEFAULTS.globMaxPaths, 'globMaxPaths'),
    shellMaxChars: requirePositiveInteger(config.shellMaxChars ?? DEFAULTS.shellMaxChars, 'shellMaxChars'),
    jobMaxChars: requirePositiveInteger(config.jobMaxChars ?? DEFAULTS.jobMaxChars, 'jobMaxChars'),
    headShare: requireShare(config.headShare ?? DEFAULTS.headShare, 'headShare'),
  }
}

/** Where output that cannot be re-derived is kept. */
const OUT_DIR = path.join(os.homedir(), '.dsh', 'ptc-helpers', 'out')

/** Marks a definition this plugin registered, so a re-announced agent is not double-wrapped. */
const SHADOW = Symbol.for('dsh.ptc-lite.compact-search.shadow')

/** Host hooks typed against the host's canonical value, which this plugin replaces with a string. */
const VALUE_SHAPED_HOOKS = ['presentationMeta', 'presentResult', 'finalizeContent', 'projectContent']

/** The instructions this plugin prints where a capped result needs an action rather than a summary. */
const TOO_BROAD = 'search too broad, narrow it with a more specific pattern or an include glob'
const TOO_MANY_PATHS = 'search too broad, narrow it with a more specific pattern'

// ── primitives ───────────────────────────────────────────────────────────────

/**
 * Keep a cut off a split surrogate pair, which would print as a replacement
 * character.
 * @param text - the string being cut.
 * @param index - the cut position.
 * @returns `index`, moved one code unit when it lands inside a pair.
 */
function safeCut(text, index) {
  if (index <= 0) return 0
  if (index >= text.length) return text.length
  const code = text.charCodeAt(index)
  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index
}

/**
 * Drop one trailing newline. Every printed window is followed by an omitted
 * marker or a pointer that starts its own line, so a window ending exactly on a
 * line boundary would otherwise print an empty line between the two.
 * @param text - the window text.
 * @returns `text` without its final newline.
 */
function trimTrailingNewline(text) {
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

/**
 * Count lines the way `wc -l` does: a trailing newline ends the last line
 * rather than starting an empty one. (The naive `split('\n').length` reports
 * one line too many for every newline-terminated stream, which is how a
 * `seq 1 8000` log came to claim 8,001 lines.)
 * @param text - the complete text.
 * @returns its line count.
 */
function countLines(text) {
  if (text.length === 0) return 0
  const breaks = text.split('\n').length - 1
  return text.endsWith('\n') ? breaks : breaks + 1
}

/**
 * One session's log root. Job ids are a short per-session counter (`bash-332`),
 * so two sessions in one host can hold the SAME id: sharing a directory would
 * make the second session append into the first session's file, and the pointer
 * printed as "the complete read" would name a contaminated log.
 * @param session - the calling agent's id, or `undefined` for a call with no agent.
 * @returns the absolute directory holding that session's logs.
 */
function sessionRoot(session) {
  const id = typeof session === 'string' && session.length > 0 ? session : '_anonymous'
  return path.join(OUT_DIR, id.replace(/[^\w.-]+/g, '_').slice(0, 96))
}

/**
 * Keep the head and the tail of `text`, stating exactly how much was left out.
 * @param text - the complete text.
 * @param max - the printed character budget.
 * @param share - fraction of the budget taken from the head.
 * @returns `text` unchanged when it fits, else a head/tail window.
 */
function clamp(text, max, share = DEFAULTS.headShare) {
  if (text.length <= max) return text
  const head = safeCut(text, Math.floor(max * share))
  const tailStart = safeCut(text, text.length - (max - head))
  return `${trimTrailingNewline(text.slice(0, head))}\n[... ${tailStart - head} chars omitted ...]\n${text.slice(tailStart)}`
}

/**
 * A printed window that is about to be followed by a pointer line: the window's
 * own trailing newline would otherwise leave a blank line in the middle of the
 * result.
 * @param text - the complete text.
 * @param max - the printed character budget.
 * @param share - fraction of the budget taken from the head.
 * @returns the window, without the trailing newline.
 */
function windowed(text, max, share) {
  return trimTrailingNewline(clamp(text, max, share))
}

/**
 * Write text to the calling session's log directory: the lifeboat for anything
 * that cannot be re-derived by re-running a command.
 *
 * A failed write returns `undefined` rather than throwing: a full disk, a
 * read-only home or a hostile ACL must not turn a command that already ran into
 * a failed tool call. The caller decides what to print instead.
 * @param root - this session's log root.
 * @param label - short file-name stem describing what was persisted.
 * @param text - the complete text to keep.
 * @returns `{ path, bytes, lines }` for the printed pointer, or `undefined`.
 */
function persist(root, label, text) {
  try {
    fs.mkdirSync(root, { recursive: true })
    const stem = label.replace(/[^\w.-]+/g, '_').slice(0, 40)
    const file = path.join(root, `${Date.now()}-${stem}.log`)
    fs.writeFileSync(file, text)
    return { path: file, bytes: Buffer.byteLength(text, 'utf8'), lines: countLines(text) }
  } catch {
    return undefined
  }
}

/**
 * Append one job read to its per-job file. A stream read consumes its output,
 * so this file is the only copy that survives — and it is keyed by session as
 * well as job, because a job id is only unique inside its own session.
 *
 * A failed append returns `undefined` rather than throwing, for the same reason
 * `persist` does: the read is already consumed, so the caller must still be able
 * to hand the model the text it would otherwise lose.
 * @param root - this session's log root.
 * @param jobId - the job whose output was read.
 * @param text - the text of this read.
 * @returns `{ path, bytes }` after the append, or `undefined`.
 */
function appendJobLog(root, jobId, text) {
  try {
    const file = path.join(root, 'jobs', `${jobId.replace(/[^\w.-]+/g, '_')}.log`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, text.endsWith('\n') ? text : `${text}\n`)
    return { path: file, bytes: fs.statSync(file).size }
  } catch {
    return undefined
  }
}

/**
 * Read a bounded window of a large file without loading it: whole when small
 * enough, else its first and last bytes.
 * @param file - the file to window.
 * @param budget - approximate byte budget for the window.
 * @param share - fraction of the budget taken from the head.
 * @returns `{ text, bytes }`, or `undefined` when the file cannot be read.
 */
function readWindow(file, budget, share = DEFAULTS.headShare) {
  try {
    const size = fs.statSync(file).size
    if (size <= MAX_SCAN_BYTES) return { text: fs.readFileSync(file, 'utf8'), bytes: size }
    const headBytes = Math.floor(budget * share)
    const tailBytes = budget - headBytes
    const fd = fs.openSync(file, 'r')
    try {
      const head = Buffer.allocUnsafe(headBytes)
      fs.readSync(fd, head, 0, headBytes, 0)
      const tail = Buffer.allocUnsafe(tailBytes)
      fs.readSync(fd, tail, 0, tailBytes, size - tailBytes)
      return {
        text: `${trimTrailingNewline(head.toString('utf8'))}\n[... ${size - headBytes - tailBytes} bytes omitted ...]\n${tail.toString('utf8')}`,
        bytes: size,
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return undefined
  }
}

/**
 * Read an inclusive 1-based line range as the file stores it.
 *
 * The host's canonical `read` value is a lossy view: it strips `\r`, truncates
 * lines at `readMaxLineLength`, and may omit lines entirely at a byte cap. Raw
 * mode must not repeat any of that, so this scans the file in chunks and copies
 * the exact bytes of lines `offset`-`end`, including each line's own terminator.
 * Memory is proportional to the returned range, not to the file.
 * @param file - the absolute path named by the host's canonical value.
 * @param offset - first line, 1-based.
 * @param end - last line, inclusive.
 * @returns the exact original text of the range, or `''` when it is empty.
 */
function readLineRange(file, offset, end) {
  if (offset < 1 || end < offset) return ''
  const fd = fs.openSync(file, 'r')
  try {
    const pieces = []
    let line = 1
    let capturing = offset === 1
    for (;;) {
      const buffer = Buffer.allocUnsafe(RAW_CHUNK_BYTES)
      const bytes = fs.readSync(fd, buffer, 0, buffer.length, null)
      if (bytes === 0) break
      let start = capturing ? 0 : -1
      let stop = bytes
      let finished = false
      for (let index = 0; index < bytes; index += 1) {
        if (buffer[index] !== 0x0a) continue
        if (line === end) {
          stop = index + 1
          finished = true
          break
        }
        line += 1
        if (line === offset) {
          capturing = true
          start = index + 1
        }
      }
      if (capturing && stop > start && start >= 0) pieces.push(buffer.subarray(start, stop))
      if (finished) break
    }
    return Buffer.concat(pieces).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * The original text of the window the caller asked for.
 *
 * `offset`/`limit` are taken from the CALL ARGUMENTS, not from the canonical
 * value, because the canonical window is bounded by the host's caps. A missing
 * `limit` means "to the end of the file"; an explicit one is clamped to the
 * file's line count. Line endings, trailing whitespace, a BOM and long lines all
 * survive. Only when the path cannot be read here (a non-local backend, or a
 * file that vanished) does this fall back to joining the canonical line texts.
 * @param value - the canonical read window.
 * @param args - the call's arguments, whose `offset`/`limit` define the range.
 * @returns the exact text of the range.
 */
function readRaw(value, args) {
  const lines = Array.isArray(value?.lines) ? value.lines : []
  const fallback = lines.map(line => String(line?.text ?? '')).join('\n')
  const offset = Number.isInteger(args?.offset) && args.offset > 0
    ? args.offset
    : Number.isInteger(value?.offset) && value.offset > 0 ? value.offset : 1
  const totalLines = Number.isInteger(value?.totalLines) ? value.totalLines : offset + lines.length - 1
  const limit = Number.isInteger(args?.limit) && args.limit > 0 ? args.limit : undefined
  const end = limit === undefined ? totalLines : Math.min(totalLines, offset + limit - 1)
  if (end < offset || typeof value?.path !== 'string' || value.path === '') return fallback
  try {
    return readLineRange(value.path, offset, end)
  } catch {
    return fallback
  }
}

/**
 * The model-facing text of a host render, or `''` when it renders nothing usable.
 */
function hostText(definition, args, value) {
  const render = definition?.output?.render
  if (typeof render !== 'function') return ''
  try {
    const blocks = render(args, value)
    if (!Array.isArray(blocks)) return ''
    return blocks.map(block => (block?.type === 'text' ? String(block.text ?? '') : '')).join('')
  } catch {
    return ''
  }
}

/**
 * The host's own paging footer,  positionally out of its rendered text
 * (whose last line is the footer, before a closing `</content>`). Reusing it
 * keeps the wording — including the "Output capped" case, which depends on the
 * host's `readLimit` — from drifting away from the tool's own contract.
 * @param definition - the inherited `read` definition.
 * @param args - the call's arguments.
 * @param value - the canonical read window.
 * @returns the footer line, or `undefined` when the host text is unusable.
 */
function hostFooter(definition, args, value) {
  const text = hostText(definition, args, value)
  if (text === '') return undefined
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '</content>') lines.pop()
  const last = lines[lines.length - 1]
  return typeof last === 'string' && last.startsWith('(') ? last : undefined
}

// ── renderers ────────────────────────────────────────────────────────────────

/**
 * Canonical order for a flat match list: path, then line number.
 *
 * ripgrep walks with several threads, so the host's array is in COMPLETION
 * order; only its set repeats between identical calls. Sorting here is what
 * lets the header claim an order without lying about it.
 * @param left - one match.
 * @param right - another match.
 * @returns the comparator result.
 */
function compareMatches(left, right) {
  const leftPath = String(left?.path ?? '')
  const rightPath = String(right?.path ?? '')
  if (leftPath !== rightPath) return leftPath < rightPath ? -1 : 1
  const leftLine = Number(left?.lineNumber ?? 0)
  const rightLine = Number(right?.lineNumber ?? 0)
  return leftLine === rightLine ? 0 : leftLine - rightLine
}

/** Group matches by file in path order, cap the total and the per-file share, and state the remainder loudly. */
function renderGrep(value, args, inherited, exec, budgets = DEFAULTS) {
  const max = budgets.grepMaxMatches
  const perFileMax = budgets.grepPerFileMatches
  const matches = Array.isArray(value?.matches) ? value.matches : []
  if (matches.length === 0) return 'no matches'
  // Sorted even when nothing is dropped: which thread finished first must not
  // decide what the model reads.
  const ordered = [...matches].sort(compareMatches)
  const perFile = new Map()
  for (const match of ordered) {
    const file = String(match?.path ?? '')
    if (!perFile.has(file)) perFile.set(file, [])
    perFile.get(file).push(match)
  }
  // A result that fits is printed whole: no cap, so no ordering claim either.
  const limited = matches.length > max
  const shown = []
  let used = 0
  let shownFiles = 0
  for (const [file, hits] of perFile) {
    if (limited && used >= max) break
    const take = limited ? hits.slice(0, Math.min(perFileMax, max - used)) : hits
    if (take.length === 0) continue
    shownFiles += 1
    shown.push(`${file}\n${take.map(hit => `  ${hit.lineNumber}:${hit.line}`).join('\n')}`)
    used += take.length
  }
  const perFileNote = perFileMax < max ? `, max ${perFileMax}/file (${shownFiles} files)` : ''
  const header = used < matches.length
    ? `${matches.length} matches in ${perFile.size} files; showing ${used} in path order${perFileNote} — ${TOO_BROAD}`
    : `${matches.length} matches in ${perFile.size} files`
  return `${header}\n${shown.join('\n')}`
}

/** Paths only, capped, with the remainder stated. */
function renderGlob(value, args, inherited, exec, budgets = DEFAULTS) {
  const max = budgets.globMaxPaths
  const paths = Array.isArray(value?.paths) ? value.paths : []
  if (paths.length === 0) return 'no paths'
  const header = paths.length > max
    ? `${paths.length} paths; showing the first ${max} — ${TOO_MANY_PATHS}`
    : `${paths.length} paths`
  return `${header}\n${paths.slice(0, max).join('\n')}`
}

/**
 * Numbered lines plus the host's paging footer; content is never dropped. The
 * budgets argument is accepted and ignored: `read` is content the model asked
 * for, and a window there would only force a second read.
 */
function renderRead(value, args, inherited, exec, budgets = DEFAULTS) {
  const lines = Array.isArray(value?.lines) ? value.lines : []
  const offset = Number.isInteger(value?.offset) ? value.offset : 1
  const last = lines.length > 0 && Number.isInteger(lines[lines.length - 1]?.number)
    ? lines[lines.length - 1].number
    : offset + lines.length - 1
  const totalLines = Number.isInteger(value?.totalLines) ? value.totalLines : last
  const footer = hostFooter(inherited, args, value)
    ?? (last < totalLines
      ? `(Showing lines ${offset}-${last} of ${totalLines}. Use offset=${last + 1} to continue.)`
      : `(End of file - total ${totalLines} lines)`)
  const body = lines.map(line => `${line.number}\t${line.text}`).join('\n')
  return [`${value?.path ?? ''}`, body, footer].filter(part => part !== '').join('\n')
}

/**
 * Drop this plugin's `format` argument before handing arguments to the host:
 * the host's own `read` definition never declared it, and its render must keep
 * seeing the tool contract it owns.
 * @param args - the call's arguments.
 * @returns the same arguments without `format`.
 */
function withoutFormat(args) {
  if (args === null || typeof args !== 'object' || !Object.hasOwn(args, 'format')) return args
  const { format: _format, ...rest } = args
  return rest
}

/**
 * The `read` shadow's string result: the numbered view by default, or the
 * original file slice when the caller opts into `format: 'raw'`. The two are
 * mutually exclusive on purpose — returning both would make the model's habitual
 * `console.log(await tools.read(...))` print the file twice.
 * @param value - the canonical read window.
 * @param args - the call's arguments, whose `offset`/`limit` bound `raw`.
 * @param inherited - the host's `read` definition, reused for its footer.
 * @returns the single string this call asked for.
 */
function readOutput(value, args, inherited) {
  return args?.format === 'raw'
    ? readRaw(value, args)
    : renderRead(value, withoutFormat(args), inherited)
}

/**
 * The noteworthy markers, in the host renderer's order and with the host's own
 * wording. A successful command therefore produces NO line of its own: the
 * string is exactly what the command printed, which keeps `JSON.parse` and
 * `--porcelain`-style consumers working, and matches both the host's renderer
 * and the deployment persona's promise that non-zero exits appear as
 * `[exit code: N]`.
 */
function shellStatus(value) {
  const markers = []
  if (value?.sandbox?.denied) markers.push(`[sandbox denied: ${value.sandbox.mode}]`)
  if (value?.timedOut) markers.push(`[timed out after ${value.timeoutMs}ms]`)
  if (value?.stopped !== undefined) markers.push(`[stopped: ${value.stopped}]`)
  if (typeof value?.signal === 'string' && value.signal.length > 0) markers.push(`[killed by signal: ${value.signal}]`)
  else if (typeof value?.exitCode === 'number' && value.exitCode !== 0) markers.push(`[exit code: ${value.exitCode}]`)
  if (value?.aborted === true) markers.push('[tool call aborted]')
  return markers.join(' ')
}

/**
 * One stream's text as printed: unchanged when it fits and is complete, else a
 * window whose complete text is named — the host's spill log when there is one,
 * otherwise a log this plugin writes before printing anything shorter.
 * @param text - the canonical stream text (already a tail window when truncated).
 * @param stream - the canonical stream object, holding `truncated`/`spillPath`.
 * @param root - this session's log root, used only when this plugin must persist.
 * @param budgets - the resolved budgets.
 * @returns the printed body, ending with a pointer whenever text was withheld.
 */
function shellStream(text, stream, root, budgets = DEFAULTS) {
  const max = budgets.shellMaxChars
  const body = text.replace(/\n$/, '')
  const truncated = stream?.truncated === true
  const spilled = typeof stream?.spillPath === 'string' ? stream.spillPath : undefined
  if (!truncated && text.length <= max) return body
  if (truncated) {
    // Whatever the host kept inline is a window of the stream, so the complete
    // copy — its spill file — is what the pointer must name, and the head of
    // that file is what the model most likely wants next.
    const window = spilled === undefined ? undefined : readWindow(spilled, max, budgets.headShare)
    if (window !== undefined) {
      return `${window.text.replace(/\n$/, '')}\n[full output: ${spilled} — ${window.bytes} B, complete on disk; read it with offset/limit or grep it]`
    }
    const kept = text.length <= max ? body : windowed(text, max, budgets.headShare)
    return `${kept}\n[output truncated by the host; ${spilled === undefined ? 'the complete text is unavailable' : `complete output: ${spilled}`}]`
  }
  const saved = persist(root, 'shell', text)
  if (saved === undefined) {
    // The lifeboat could not launch, so nothing may be withheld: this text is
    // not re-derivable, and the host's own inline ceiling (`maxOutputBytes`)
    // bounds the fallback at what the host itself would have printed inline.
    return `${body}\n[all ${text.length} chars printed: this plugin could not write its log]`
  }
  return `${windowed(text, max, budgets.headShare)}\n[full output: ${saved.path} — ${saved.bytes} B, ${saved.lines} lines, written by this plugin; read it with offset/limit or grep it]`
}

/** Status line, stdout window, then stderr only when there is any. */
function renderBash(value, args, inherited, exec, budgets = DEFAULTS) {
  const root = sessionRoot(exec?.agent?.id)
  const max = budgets.shellMaxChars
  if (value?.kind === 'background') {
    return `background job ${value.jobId} — read it with job_output`
  }
  if (value?.kind === 'promoted') {
    const text = String(value.output ?? '')
    const saved = text.length > max ? persist(root, `promoted-${value.jobId}`, text) : undefined
    return [
      `[still running after ${value.timeoutMs}ms; moved to background job ${value.jobId}]`,
      saved === undefined ? text.replace(/\n$/, '') : windowed(text, max, budgets.headShare),
      saved === undefined ? '' : `[output so far: ${saved.path} — ${saved.bytes} B; read it with offset/limit]`,
    ].filter(part => part !== '').join('\n')
  }
  const stdout = String(value?.stdout?.text ?? '')
  const stderr = String(value?.stderr?.text ?? '')
  const parts = [shellStatus(value), shellStream(stdout, value?.stdout, root, budgets)]
  if (stderr.trim().length > 0) parts.push(`--- stderr ---\n${shellStream(stderr, value?.stderr, root, budgets)}`)
  const body = parts.filter(part => part.trim().length > 0)
  return body.length > 0 ? body.join('\n') : '(no output)'
}

/** Print a window, but only after the complete read is durable. */
function renderJobOutput(value, args, inherited, exec, budgets = DEFAULTS) {
  const max = budgets.jobMaxChars
  const id = typeof value?.job?.id === 'string' ? value.job.id : String(args?.job_id ?? 'unknown')
  const text = hostText(inherited, args, value) || String(value?.text ?? '')
  const saved = appendJobLog(sessionRoot(exec?.agent?.id), id, text)
  if (saved === undefined) {
    // A stream read is consumed, so printing less than all of it would be the
    // one way to lose it for good.
    return `${text.replace(/\n$/, '')}\n[this read is consumed and could not be appended to a log, so it is printed in full]`
  }
  return text.length <= max
    ? `${text.replace(/\n$/, '')}\n[appended to ${saved.path}]`
    : `${windowed(text, max, budgets.headShare)}\n[complete read appended to ${saved.path} — ${saved.bytes} B; read it with offset/limit]`
}

// ── registration ─────────────────────────────────────────────────────────────

/**
 * The one extra argument the `read` shadow adds. A single mutually exclusive
 * mode — not an extra output field — keeps a careless `console.log` to one copy
 * of the file: `view` is the old line-numbered text, `raw` is the original slice.
 */
const READ_FORMAT = {
  type: 'string',
  enum: ['view', 'raw'],
  description: "Result form. Omit or use 'view' for the line-numbered text with path and paging footer. Use 'raw' for the exact original file slice with whitespace and line endings preserved. Raw is for writing the text back or passing it on, not for printing in full.",
}

/**
 * Add `format` to the inherited `read` parameter schema without mutating the
 * inherited definition (it is shared by every agent and by other presets).
 * @param parameters - the host `read` parameters as JSON Schema.
 * @returns a copy carrying the `format` option.
 */
function readParameters(parameters) {
  return {
    ...parameters,
    properties: { ...(parameters?.properties ?? {}), format: READ_FORMAT },
  }
}

/**
 * One shadowed tool: its renderer, plus — only for `read` — the extra `format`
 * parameter, the view/raw selector, and the filter that keeps `format` out of the
 * arguments handed to the host.
 */
const SHADOWS = {
  grep: { render: renderGrep },
  glob: { render: renderGlob },
  read: { render: renderRead, produce: readOutput, parameters: readParameters, hostArgs: withoutFormat },
  bash: { render: renderBash },
  job_output: { render: renderJobOutput },
}

/**
 * The preset this plugin confines its shadows to, restated in the row's
 * `config.presetId` so a renamed preset keeps a single source of truth.
 */
const DEFAULT_PRESET_ID = 'ptc-lite'

/**
 * Validate the row's `presetId`.
 * @param value - the candidate preset identity, or nothing for the default.
 * @returns the preset identity this instance may shadow.
 */
function resolvePresetId(value) {
  if (value === undefined) return DEFAULT_PRESET_ID
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`compact-search: config.presetId must be a non-empty string, got ${JSON.stringify(value)}`)
  }
  return value
}

/**
 * Read the preset an Agent is composed with, when the deployment exposes it.
 *
 * Deliberately optional: this bundle also mounts in compositions without a
 * preset registry (preset-free deployments and the unit tests), and there the
 * scope-filtered `agent/created` signal is the membership proof instead.
 * @param ctx - the mounting composition's scope context.
 * @param agent - the agent to read.
 * @returns its preset id, or `undefined` when the service or the binding is absent.
 */
function composedPresetOf(ctx, agent) {
  return ctx.get?.('agentPresets')?.composedPreset?.(agent.ctx)
}

/**
 * Register one compact shadow of an inherited tool in an agent's scope.
 *
 * The inherited definition is captured NOW, from the agent's point of view:
 * re-reading it at call time would resolve this shadow itself (nearest layer
 * wins) and recurse. The host's value-shaped hooks are dropped rather than
 * copied, because they are typed against the host's canonical value and this
 * shadow hands them a string — `job_output`'s `finalizeContent`, for instance,
 * reads `value.text.length`.
 *
 * The budgets are captured the same way, so they belong to the agent rather
 * than to the plugin: an agent created after a config edit gets the new numbers,
 * while agents already running keep the ones they were built with.
 *
 * @param ctx - the mounting composition's scope context.
 * @param agent - the agent whose scope the shadow belongs to.
 * @param budgets - the resolved budgets for this agent.
 * @returns the disposers of the registrations this call created, outermost first.
 */
/**
 * Whether `value` is a tool-registry source: the `{ get, getAll }` pair every
 * root includes (`setRoot()` hands it the registrations this view resolves) and
 * every `include()` must supply.
 *
 * The service itself answers both names too, which is why the owner is excluded:
 * this exists to find the source INSIDE the service, not to accept the service.
 * @param value - the candidate.
 * @param owner - the service the candidate was read from.
 * @returns whether the candidate can resolve `(name, scope)`.
 */
function isResolutionSource(value, owner) {
  return value !== undefined && value !== null && value !== owner
    && typeof value === 'object'
    && typeof value.get === 'function'
    && typeof value.getAll === 'function'
}

/**
 * The registration view `ctx.tools` resolves a scope's tools through.
 *
 * `setRoot()` gives every root the same source — `ToolsService.registrations`,
 * `{ get(name, scope), getAll(scope) }` — and a root answers `getAll()` from it.
 * That is the view this plugin needs: which definition would `grep` resolve to
 * for this Agent. `ctx.tools.get()` stopped being it in 0.2.3, when it became a
 * lookup on the selected ROOT: a native root passes the question through to
 * these registrations, but a PTC root answers `run_code` and nothing else.
 *
 * Read by exact field first, then by shape, so a rename upstream leaves the
 * shadows working instead of silently vanishing for the second time.
 * @param tools - `ctx.tools`, the deployment's tools service.
 * @returns the source, or `undefined` when this host exposes none.
 */
function registrationSource(tools) {
  if (tools === undefined || tools === null) return undefined
  const named = tools.registrations
  if (isResolutionSource(named, tools)) return named
  for (const key of Object.getOwnPropertyNames(tools)) {
    const value = tools[key]
    if (isResolutionSource(value, tools)) return value
  }
  return undefined
}

/**
 * The definition one Agent's scope resolves for a tool name — what that Agent
 * would run if this plugin registered nothing.
 *
 * The documented `get(name, scope)` answers first: it is the right call wherever
 * the selected root is native, and it costs nothing to try. Where it answers
 * nothing, the registration view decides — either because the root is a PTC root
 * (which lists only `run_code`), or because no root is selected at all and the
 * 0.2.3 lookup throws `TOOL_REGISTRY_UNAVAILABLE`.
 * @param tools - `ctx.tools`.
 * @param agent - the Agent whose scope views the definition.
 * @param toolName - the tool name to resolve.
 * @returns the inherited definition, or `undefined` when this Agent has none.
 */
function inheritedDefinition(tools, agent, toolName) {
  try {
    const resolved = tools.get(toolName, agent)
    if (resolved !== undefined) return resolved
  } catch {
    // No root selected yet (0.2.3 throws TOOL_REGISTRY_UNAVAILABLE): the
    // registration view below is exactly what is still answerable.
  }
  return registrationSource(tools)?.get(toolName, agent)
}

/** Reported once per host process: a missing shadow is invisible in every later step. */
let definitionsMissingReported = false

function shadowInto(ctx, agent, budgets = DEFAULTS) {
  const disposers = []
  let resolved = 0
  for (const [toolName, behavior] of Object.entries(SHADOWS)) {
    const inherited = inheritedDefinition(ctx.tools, agent, toolName)
    if (inherited === undefined) continue
    resolved += 1
    if (inherited[SHADOW] === true) continue
    const shadow = {}
    Object.defineProperties(shadow, Object.getOwnPropertyDescriptors(inherited))
    for (const hook of VALUE_SHAPED_HOOKS) {
      Object.defineProperty(shadow, hook, { value: undefined, enumerable: true, configurable: true, writable: true })
    }
    Object.defineProperty(shadow, SHADOW, { value: true, enumerable: false })
    shadow.output = {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    }
    if (behavior.parameters !== undefined) {
      Object.defineProperty(shadow, 'parameters', {
        value: behavior.parameters(inherited.parameters),
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
    shadow.execute = async (args, exec) => {
      const value = await inherited.execute(behavior.hostArgs === undefined ? args : behavior.hostArgs(args), exec)
      return behavior.produce === undefined
        ? behavior.render(value, args, inherited, exec, budgets)
        : behavior.produce(value, args, inherited, exec, budgets)
    }
    // Owned by THIS plugin instance, not by the agent: a preset switch away
    // disposes these rows and must dispose their shadows with them.
    disposers.push(ctx.effect(() => agent.ctx.tools.register(shadow), `compact-search: ${toolName}`))
  }
  // Nothing resolved at all is the one failure this plugin cannot see from
  // inside: every later call keeps the host's structured value and nothing
  // complains. 0.2.3 broke the lookup this way, so say it out loud once.
  if (resolved === 0 && !definitionsMissingReported) {
    definitionsMissingReported = true
    const message = `compact-search: no host definition resolved for Agent ${String(agent?.id)} (expected ${Object.keys(SHADOWS).join(', ')}); ctx.tools.get() answers only the selected root's entries, and no registration view was found — the compact shadows are inactive`
    try {
      ctx.logger?.warn?.(message)
    } catch {
      // A composition without a logger has nowhere to report it; the warning
      // is a diagnostic, not a contract.
    }
  }
  return disposers
}

/**
 * Shadow the inherited search/file/shell/job tools once per agent scope,
 * confined to the preset that mounted this row.
 * @param ctx - the mounting composition's scope context.
 * @param config - the row's optional budget overrides and preset identity.
 */
function apply(ctx, config = {}) {
  const budgets = resolveConfig(config)
  const presetId = resolvePresetId(config.presetId)
  /** Session id → the shadows this instance registered in that agent's own scope. */
  const shadows = new Map()

  /**
   * Drop this instance's shadows for one Session.
   *
   * Idempotent and safe for a dead Agent: the disposers are the same ones the
   * plugin-instance effect would run, so a teardown that already happened makes
   * this a no-op.
   * @param sessionId - the Agent/Session id.
   */
  function release(sessionId) {
    const record = shadows.get(sessionId)
    if (record === undefined) return
    shadows.delete(sessionId)
    for (const dispose of record.disposers) dispose()
  }

  /**
   * Shadow one Agent, but only while it is composed with this preset.
   * @param agent - the agent to shadow.
   */
  function install(agent) {
    const composed = composedPresetOf(ctx, agent)
    if (composed !== undefined && composed !== presetId) {
      // An Agent of another preset must never carry this plugin's layer.
      release(agent.id)
      return
    }
    const known = shadows.get(agent.id)
    // A reloaded Session builds a NEW Agent; the old one's scope is gone, so
    // its record is stale rather than live.
    if (known !== undefined && known.agent !== agent) release(agent.id)
    const disposers = shadowInto(ctx, agent, budgets)
    // A re-announced Agent is already shadowed — its disposers are live, so a
    // repeat announcement must add to that record rather than replace it.
    if (disposers.length === 0) return
    const record = shadows.get(agent.id)
    if (record === undefined) shadows.set(agent.id, { agent, disposers })
    else record.disposers.push(...disposers)
  }

  ctx.on('agent/created', ({ agent }) => { install(agent) })
  // A blank Session is created under the deployment's default preset, so
  // picking this preset afterwards recomposes an Agent that already exists and
  // never emits `agent/created` again. The committed selection is the signal
  // that this preset's rows are now mounted for that Agent.
  //
  // This event is dispatched on the HOST context, so EVERY mounted preset hears
  // it, including this one while other Sessions keep it alive; that is why the
  // committed identity is checked before anything is registered.
  ctx.on('agent-preset/selected', (sessionId, agentPreset) => {
    if (agentPreset !== presetId) {
      // The Session left this preset (or never joined it). Its own scope layer
      // is the one thing plugin-instance disposal cannot reach, so the leave is
      // handled here rather than when the last PTC-Lite Session closes.
      release(sessionId)
      return
    }
    const agent = ctx.get('agents')?.get(sessionId)
    if (agent !== undefined) install(agent)
  })
  // Keep the per-Session records bounded: a disposed Agent can never be
  // switched back, and holding its context alive would leak the agent graph.
  ctx.on('agent/disposed', ({ agent }) => { release(agent.id) })
}

/** Test surface: the renderers and primitives, runnable without a host. */
const internals = {
  clamp,
  countLines,
  sessionRoot,
  persist,
  appendJobLog,
  hostText,
  hostFooter,
  readLineRange,
  readRaw,
  readOutput,
  renderGrep,
  renderGlob,
  renderRead,
  renderBash,
 renderJobOutput,
 shadowInto,
  registrationSource,
  isResolutionSource,
  inheritedDefinition,
 resolveConfig,
  resolvePresetId,
  composedPresetOf,
  DEFAULT_PRESET_ID,
  DEFAULTS,
  OUT_DIR,
}

export { apply, inject, internals, name }
