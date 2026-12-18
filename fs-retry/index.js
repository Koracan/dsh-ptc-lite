/**
 * Bounded retry for `ReplaceFileW` EIO (Win32 1175) in the `edit`, `write` and
 * `apply_patch` tools (part of `dsh-ptc-lite`).
 *
 * ## The failure
 *
 * On Windows, `writeFileAtomic` publishes an existing file through
 * `ReplaceFileW` (`@deepseek-ai/dsh-fs-local/src/win32.ts`). That call returns
 * `ERROR_UNABLE_TO_REMOVE_REPLACED` (1175) when another process briefly holds
 * the destination — an editor indexing it, an antivirus scanner, a file watcher
 * — and the backend reports it as `ReplaceFileW EIO (Win32 1175)`. It is
 * transient by nature, and the host has no retry of its own on this path, so a
 * single unlucky moment surfaces as a failed tool call even though a retry
 * milliseconds later would have succeeded.
 *
 * ## Why `tools/execute`, not a shadow
 *
 * Up to DSH 0.2.2 the retry was installed by re-registering `edit`/`write` in
 * each Agent's own scope and copying the inherited definition. DSH 0.2.3 moved
 * lookup onto the selected root registry (`ctx.tools.get(name, scope)` now
 * resolves the ROOT's entries), and a PTC root offers only its `run_code`
 * program entry — `PtcToolRegistry.get()` returns nothing for any binding. The
 * shadow therefore read `undefined`, registered nothing, and the retry silently
 * stopped working: the tool call failed exactly as if the plugin were absent.
 *
 * The registry's documented around-dispatch waterfall exists for exactly this
 * ("Around-dispatch waterfall for timeout, retry, or metrics"), and it is what
 * the other policy rows use. This plugin registers one `tools/execute`
 * listener at the HOST (unscoped) level, so it hears every Agent's calls —
 * native or PTC, since the PTC registry dispatches program calls through the
 * same `ToolExecutionPipeline` and emits the same event. The row's
 * `config.allPresets` switch decides which presets it wraps: `false` (the
 * default) retries only Agents composed under `ptc-lite` or
 * `ptc-lite-cordis`, read from the authoritative `agentPresets` binding;
 * `true` retries every preset. A deployment without a preset registry still
 * works in either mode (`allPresets: true` needs no preset lookup, and the
 * default simply wraps no preset-free Agent).
 *
 * Cordis admits exactly one `next()` call per waterfall listener ("next() called
 * multiple times" otherwise), so a retry re-runs the body directly through the
 * definition the pipeline already resolved: `exec.definition.execute(args, exec)`.
 * That is the same call `next()` would make — the same parsed arguments, the
 * same execution object, and therefore the same per-call deferred context,
 * cancellation signal and conclusion flag — and its success value is normalized
 * by the pipeline exactly like a first-attempt value. The WHOLE tool body runs
 * again, not just the final rename: it re-resolves the target, re-reads the
 * write intent (`fs/write-intent`, `fs/edit-intent`) and re-does its
 * stale-version check. That is deliberate. A failed `ReplaceFileW` leaves the
 * destination untouched, so the retry sees the same file the first attempt saw —
 * while a file that changed in between correctly fails the guard instead of
 * overwriting newer content. `edit`/`write` are single-file, and `apply_patch`
 * throws its no-change refusal only when the FIRST operation failed and every
 * later one was skipped (`patchToolValue`), so a retried patch has committed
 * nothing either; a partial patch (some operation already completed) comes back
 * as a successful report and is NOT retried, which is what keeps the retry from
 * re-applying hunks to files it already changed.
 *
 * ## Budget
 *
 * At most five retries, with backoff 0.3 s, 0.6 s, 1.0 s, 2.0 s and 4.0 s — six
 * attempts in total, about eight seconds before the failure is surrendered.
 * Only a result whose error still reads `ReplaceFileW EIO (Win32 1175)` is
 * retried: a stale version, a missing read observation, a permission denial or
 * an unrelated I/O error is not made slower by this plugin. When every retry
 * also fails, the last error result is returned unchanged, so the model still
 * reads `ReplaceFileW EIO (Win32 1175)` and can act on it. A cancelled call
 * stops before the next attempt and returns that attempt's result.
 *
 * @module ptc-lite/fs-retry
 */

import { setTimeout as wait } from 'node:timers/promises'

/** Cordis plugin name. */
const name = 'fs-retry'

/** The registry whose dispatch waterfall this plugin wraps. */
const inject = ['tools']

/** The Windows error code this plugin treats as transient. */
const REPLACE_FILE_BUSY_WIN32 = 1175

/**
 * Backoff before each retry, in milliseconds: at most five retries, so at most
 * six attempts, ending about eight seconds after the first failure. Frozen
 * because it is a contract, not a dial.
 */
const RETRY_DELAYS_MS = Object.freeze([300, 600, 1000, 2000, 4000])

/**
 * The tools whose publication path can raise `ReplaceFileW` EIO. `edit` and
 * `write` stay listed even though this preset disables them: the retry must
 * keep working if a deployment enables them again, and the name test costs one
 * string comparison.
 */
const TOOL_NAMES = Object.freeze(['edit', 'write', 'apply_patch'])

/** The two presets a default (non-`allPresets`) row covers. */
const LITE_PRESET_IDS = Object.freeze(['ptc-lite', 'ptc-lite-cordis'])

/** Whether an unconfigured row wraps every preset instead of only the two lite presets. */
const DEFAULT_ALL_PRESETS = false

/** The exact text the Windows backend puts in the error and its cause. */
const REPLACE_FILE_EIO = /ReplaceFileW EIO \(Win32 1175\)/

/**
 * Whether one caught value is the transient Windows replacement failure.
 *
 * The backend throws an `FsError` whose message names the failing Win32 call and
 * whose `cause` is the original errno-shaped error carrying `win32Code: 1175`.
 * Both spellings are checked, and the cause chain is walked because a policy or
 * a sandbox wrapper may add another `cause` layer. Only 1175 qualifies: a
 * generic `EIO`, or the same call with a different Win32 code, is a real
 * failure and must not be retried.
 * @param error - the caught value.
 * @returns `true` when it is `ReplaceFileW EIO (Win32 1175)`.
 */
function isReplaceFileEio(error) {
  let current = error
  // Bounded walk: an adversarial/cyclic cause chain must not hang a tool call.
  for (let depth = 0; current != null && depth < 8; depth += 1) {
    if (typeof current === 'string') {
      if (REPLACE_FILE_EIO.test(current)) return true
      break
    }
    if (typeof current !== 'object') break
    if (current.win32Code === REPLACE_FILE_BUSY_WIN32) return true
    if (current.errno === REPLACE_FILE_BUSY_WIN32) return true
    if (typeof current.message === 'string' && REPLACE_FILE_EIO.test(current.message)) return true
    current = current.cause
  }
  return false
}

/**
 * Whether one dispatch result is the transient Windows replacement failure.
 *
 * `tools/execute` sees a normalized `ToolExecutionResult`, not the thrown
 * `FsError`: the pipeline has already converted a throw into an `isError`
 * result whose `error.message` (and rendered text block) carries the backend
 * message. Both are checked so a wrapper that replaced one but not the other is
 * still recognized.
 * @param result - the around-dispatch result.
 * @returns `true` when the result reports `ReplaceFileW EIO (Win32 1175)`.
 */
function isReplaceFileEioResult(result) {
  if (result === null || typeof result !== 'object' || result.isError !== true) return false
  if (isReplaceFileEio(result.error)) return true
  if (!Array.isArray(result.content)) return false
  return result.content.some(block => block?.type === 'text'
    && typeof block.text === 'string'
    && REPLACE_FILE_EIO.test(block.text))
}

/**
 * Run a dispatch body, retrying only the transient Windows replacement failure.
 *
 * The fake-able `sleep` parameter exists so the suite can assert the exact
 * backoff schedule without spending it; production always uses the real timer.
 * @param run - one attempt at the dispatch body; resolves to its normalized result.
 * @param exec - the call's execution identity, whose signal cancels a backoff.
 * @param sleep - backoff implementation; defaults to `node:timers/promises`.
 * @returns the first successful (or non-transient) result, or the last 1175 result.
 */
async function withRetry(exec, next, sleep = wait) {
  const first = await next()
  if (!isReplaceFileEioResult(first)) return first
  let lastError
  for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt += 1) {
    // The pipeline resolved this definition before dispatch; without one there
    // is no body to re-run, so the first (truthful) failure stands without a
    // pointless backoff.
    if (exec.definition === undefined) return first
    if (exec.signal?.aborted) return first
    try {
      await sleep(RETRY_DELAYS_MS[attempt], undefined, { signal: exec.signal })
    } catch (error) {
      // A cancelled call must not keep retrying. The executor already knows the
      // cancellation; returning the first result preserves its truthful text.
      if (exec.signal?.aborted) return first
      throw error
    }
    if (exec.signal?.aborted) return first
    try {
      // Re-run the resolved body. The value is normalized by the pipeline.
      return { isError: false, value: await exec.definition.execute(exec.arguments, exec) }
    } catch (error) {
      if (!isReplaceFileEio(error)) throw error
      lastError = error
    }
  }
  // Every attempt failed with the transient error: let the pipeline format the
  // last real error, so the model still reads `ReplaceFileW EIO (Win32 1175)`.
  throw lastError ?? first
}

/**
 * Validate the row's `allPresets` switch.
 * @param config - the row's raw `config`, or nothing.
 * @returns `true` to wrap every preset, `false` to wrap only the two lite presets.
 * @throws when `allPresets` is present but is not a boolean.
 */
function resolveAllPresets(config) {
  if (config === undefined || config.allPresets === undefined) return DEFAULT_ALL_PRESETS
  if (typeof config.allPresets !== 'boolean') {
    throw new Error(`fs-retry: config.allPresets must be a boolean, got ${JSON.stringify(config.allPresets)}`)
  }
  return config.allPresets
}

/**
 * Read the preset an Agent is composed with, when the deployment exposes it.
 *
 * Deliberately optional: this bundle also mounts in compositions without a
 * preset registry (preset-free deployments and unit tests), where only the
 * unscoped `allPresets: true` mode can identify callers.
 * @param ctx - the mounting composition's scope context.
 * @param agent - the call's caller Agent, when it has one.
 * @returns its preset id, or `undefined` when the service or the binding is absent.
 */
function composedPresetOf(ctx, agent) {
  return ctx.get?.('agentPresets')?.composedPreset?.(agent.ctx)
}

/**
 * Whether this row should retry one call.
 * @param ctx - the mounting composition's scope context.
 * @param agent - the call's caller Agent, when it has one.
 * @param allPresets - the resolved `config.allPresets` switch.
 * @returns `true` for every preset when `allPresets`, otherwise only for the two lite presets.
 */
function appliesToAgent(ctx, agent, allPresets) {
  if (allPresets) return true
  if (agent === undefined || agent === null) return false
  const presetId = composedPresetOf(ctx, agent)
  return presetId !== undefined && LITE_PRESET_IDS.includes(presetId)
}

/**
 * Wrap the configured presets' file-mutating calls with the bounded retry.
 *
 * The listener is registered on the host row's unscoped context, so it hears
 * every Agent's calls; `appliesToAgent` narrows it to the chosen presets.
 * @param ctx - the mounting composition's scope context.
 * @param config - optional `allPresets` switch.
 */
function apply(ctx, config = {}) {
  const allPresets = resolveAllPresets(config)
  ctx.on('tools/execute', async (exec, next) => {
    if (!TOOL_NAMES.includes(exec.name)) return next()
    if (!appliesToAgent(ctx, exec.agent, allPresets)) return next()
    return withRetry(exec, next)
  })
}

/** Test surface: the primitive and classification logic, runnable without a host. */
const internals = {
  RETRY_DELAYS_MS,
  REPLACE_FILE_BUSY_WIN32,
  TOOL_NAMES,
  LITE_PRESET_IDS,
  DEFAULT_ALL_PRESETS,
  isReplaceFileEio,
  isReplaceFileEioResult,
  withRetry,
  resolveAllPresets,
  composedPresetOf,
  appliesToAgent,
}

export { apply, inject, internals, name }
