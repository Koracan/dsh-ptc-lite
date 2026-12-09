/**
 * Prompt trim for the `ptc-lite` presets (part of `dsh-ptc-lite`).
 *
 *
 * What is removed, and why:
 *
 * - `harness:source` — the DSH checkout path; not a coding-turn concern.
 * - `app:web-surface` — the Web GUI paragraph. The base `ptc-lite` agent edits
 *   the workspace, not the UI; `ptc-lite-cordis` keeps this section because it
 *   customizes the running Harness through the Web surface.
 * - `ui:deliverable-file-references` — the persona states the same convention.
 *
 * The list is the row's default; `config.deniedSections` replaces it entirely,
 * and every section it does not name is kept.
 *
 * `complete: true` on the persona is still NOT the mechanism: it would restore
 * the persona as the SOLE prompt section, which also drops `tools:sdk` — in PTC
 * mode the only place the model can learn the per-tool signatures — and it
 * would freeze one scope's declarations into a static string. A preset row also
 * cannot re-register `tools:sdk` (duplicate name in one layer throws), so an
 * assembly listener is the only way to transform it.
 *
 * One edit inside `tools:sdk` (the declarations stay live and per-scope): drop
 * the renderer's repeated ` & Record<string, JsonValue>` intersection.
 *
 * The generated doc comments stay ON PURPOSE: they are the per-argument prose
 * for a tool, so removing them saves bytes and costs the tool semantics. Only
 * the intersection is dead weight.
 *
 * If the SDK's text format changes so the pattern no longer matches, the prompt
 * simply stays longer — nothing breaks.
 *
 *
 * Editing this file does NOT take effect in a running host by itself: the loader
 * imports it by URL and Node caches the module for the life of the process. A
 * composition change that renames the row's specifier recomposes the mount and
 * imports the new URL; otherwise, restart the host. (A `link:`-installed bundle
 * caches by file path, so bumping the package version or renaming this file is
 * what makes an edit live.)
 *
 * @module ptc-lite/trim-system-prompt
 */

/**
 * The sections every preset using this plugin drops unless its row says
 * otherwise. `app:web-surface` is here because a workspace-coding agent does
 * not need the Web GUI paragraph; the `ptc-lite-cordis` preset removes it from
 * the list because that preset customizes the running Harness through its UI.
 */
const DEFAULT_DENIED_SECTIONS = Object.freeze([
  'harness:source',
  'app:web-surface',
  'ui:deliverable-file-references',
])

/** Cordis plugin name. */
const name = 'prompt-trim'

/** The assembly owner this listener hooks. */
const inject = ['systemPrompt']

/** The JsonValue-compatibility intersection the renderer repeats on every tool. */
const RECORD_INTERSECTION = / & Record<string, JsonValue>/g

/**
 * Resolve one row's deny list.
 *
 * The plugin has no schemastery `Config` (the bundle stays dependency-free), so
 * the row's shape is validated here; a malformed list fails the preset at mount
 * instead of silently keeping every section.
 * @param config - the row's config, or undefined for the built-in list.
 * @returns the section names to drop, in caller order.
 * @throws when `deniedSections` is present but is not an array of strings.
 */
function resolveDeniedSections(config) {
  if (config === undefined || config.deniedSections === undefined) return DEFAULT_DENIED_SECTIONS
  const denied = config.deniedSections
  if (!Array.isArray(denied) || denied.some(section => typeof section !== 'string')) {
    throw new Error('prompt-trim: config.deniedSections must be an array of section names')
  }
  return denied
}

/**
 * Trim the generated SDK declarations without reordering or reformatting them.
 * Doc comments are left alone — they are the remaining per-argument prose once
 * several tool contract sections are denied.
 * @param text - the assembled `tools:sdk` section text.
 * @returns the same declarations, minus dead weight.
 */
function trimSdk(text) {
  return text.replace(RECORD_INTERSECTION, '')
}

/**
 * Register the listener on the mounting scope — a preset's standing mount, so
 * it covers every agent joined to this preset (children included, whose
 * assemblies this scope's listeners receive) and no other session.
 * @param ctx - the mounting composition's scope context.
 * @param config - optional `deniedSections` overriding the built-in deny list.
 */
function apply(ctx, config) {
  const denied = resolveDeniedSections(config)
  ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
    const assembly = await next()
    const sections = []
    for (const section of assembly.sections) {
      if (denied.includes(section.name)) continue
      sections.push(
        section.name === 'tools:sdk'
          ? { ...section, text: trimSdk(section.text) }
          : section,
      )
    }
    return { ...assembly, sections }
  })
}

/** Test surface: the default deny list and its row-level override. */
const internals = {
  DEFAULT_DENIED_SECTIONS,
  resolveDeniedSections,
}

export { apply, inject, internals, name }
