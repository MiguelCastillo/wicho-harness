// The per-project permissions rules file, and the matcher that decides with it.
//
// A project repo can hold `.wicho/permissions.json` with the rules for what the
// model may do inside this project: run commands (the `shell` space) and change
// files (the `files` space). Every rule has a pattern, an effect — allow, ask or
// deny — and a plain-language reason shown whenever the rule decides.
//
// How a decision is made, in one space:
//  - shell: the command is split into its simple commands with splitCommand
//    (shared/lib/dangerousCommands.ts: ; && || | and newlines split, wrappers
//    such as env and xargs removed, sh -c, eval and $(...) unpacked). A deny or
//    ask rule applies when ANY piece matches it; an allow rule applies only
//    when EVERY piece matches, so one piece an allow rule doesn't cover keeps
//    the whole compound command from being allowed by it. A command that
//    cannot be split (too long, nested too deep, or empty) is never allowed by
//    a rule: it asks. A rule can also be `whole`-scoped: it is tested on the
//    command text at every level instead of the pieces, so it can see across a
//    pipe. Only ask and deny rules may be whole — an allow must cover every
//    piece, and a whole pattern cannot promise that.
//  - files: a rule applies when its glob matches the path (`*` stays inside one
//    folder, `**` crosses folders, `?` is one character, `[abc]` a class).
//  - Within a space, deny beats ask beats allow, whatever order the rules are
//    in the file. The first rule of the winning effect (in file order) gives
//    the reason.
//  - A rule that cannot be used (bad pattern, unknown effect) is dropped and
//    named in `problem`, which only ever removes coverage.
//  - What no rule matches falls to the caller's fallback effect: the decider
//    hands in the app's saved default effect (allow, ask or deny; ask ships,
//    so a project always asks until the user chooses otherwise). A command
//    that cannot be split, and an empty command or path, always ask whatever
//    the fallback is: unknown is never "none".
//
// This is a stand-in, not a sandbox: it matches plain text, and the real
// protection is the environment (AGENTS.md, "Safety belongs to the
// environment").
//
// Pure: no React, no I/O. Reading and writing the file, and where it lives,
// belong to the server; this module only knows the format and the matching.
//
// There are no shipped rules: a project with no permissions file has no rules
// at all. The server hands in the app's saved default effect for what no rule
// covers — but only when the project's file is there and parsed cleanly; a
// missing, unreadable or invalid file always falls to ask, whatever the
// default is (backend/sessions/permissions.ts).

import { splitCommand, type CommandSplit } from './dangerousCommands.ts'

// ---- the format ----

export type RuleEffect = 'allow' | 'ask' | 'deny'

export const RULE_EFFECTS: readonly RuleEffect[] = ['allow', 'ask', 'deny']

/** The version of the format this module understands. A file with any other
 *  version is not used at all (everything falls to ask). */
export const PERMISSIONS_VERSION = 1

/** The folder inside a project repo that holds the file, and its name. */
export const PERMISSIONS_DIR_NAME = '.wicho'
export const PERMISSIONS_FILE_NAME = 'permissions.json'

export type ShellRule = {
  /** A regular expression, as text, tested against each simple command.
   *  Anchors (^ $) work as usual; without them the pattern matches inside a
   *  piece. */
  pattern: string
  effect: RuleEffect
  /** Plain words why the rule exists, shown when the rule decides. */
  reason: string
  /** Where the pattern is tested: each simple command (the default), or the
   *  command text at every level, so it can see across a pipe. Only ask and
   *  deny rules may be whole; the file format drops an allow with it. */
  scope?: 'segment' | 'whole'
  /** A short title for the rule, shown beside the reason when a prompt says
   *  why. */
  label?: string
}

export type FileRule = {
  /** A glob matched against the whole path: `*` does not cross `/`, `**`
   *  does, `?` is one character, `[abc]` (or `[!abc]`) a class. */
  pattern: string
  effect: RuleEffect
  reason: string
  /** A short title for the rule, shown beside the reason. */
  label?: string
}

/** The file as read: unknown fields in it are ignored, invalid rules dropped. */
export type PermissionsRules = {
  version: number
  shell: ShellRule[]
  files: FileRule[]
}

export type ParsedPermissions = {
  rules: PermissionsRules
  /** Plain words about the parts of the file that could not be used, or
   *  undefined when everything that is there is fine. A problem only ever
   *  removes coverage: what a dropped rule would have allowed asks instead. */
  problem?: string
}

// ---- deciding ----

export type PermissionDecision = {
  effect: RuleEffect
  /** Plain words why: the deciding rule's reason, or the fallback's words. */
  reason: string
  /** The pattern of the rule that decided; absent for a fallback. */
  pattern?: string
  /** The deciding rule's label, when the rule carries one; absent otherwise
   *  and for a fallback. A caller that prompts with an ask decision shows
   *  these words of the rule, never a list of its own. */
  label?: string
}

// Unknown is never "none": nothing to decide, nothing that covers, or a
// command that could not be checked all ask.
const ASK_NOTHING_COVERS: PermissionDecision = { effect: 'ask', reason: 'No rule covers this.' }
const ASK_UNPARSEABLE: PermissionDecision = {
  effect: 'ask',
  reason: 'This could not be checked piece by piece, so it asks.',
}

/** The decision when no rule covers: the caller's fallback effect. The
 *  fallback ships as ask and only the app's saved default effect ever changes
 *  it; an effect this module doesn't know reads as ask, like everywhere else. */
function fallbackDecision(fallback: RuleEffect): PermissionDecision {
  if (fallback === 'allow' || fallback === 'deny') {
    return { effect: fallback, reason: `No rule covers this, and the app's default is ${fallback}.` }
  }
  return { ...ASK_NOTHING_COVERS }
}

/** Within a space, deny beats ask beats allow, in this order. */
const STRICTER: Record<RuleEffect, number> = { deny: 0, ask: 1, allow: 2 }

function firstHit<T extends { pattern: string; effect: RuleEffect; reason: string; label?: string }>(
  rules: T[],
  applies: (rule: T) => boolean,
): PermissionDecision | undefined {
  let best: T | undefined
  for (const rule of rules) {
    if (!applies(rule)) continue
    if (!best || STRICTER[rule.effect] < STRICTER[best.effect]) best = rule
  }
  return best
    ? { effect: best.effect, reason: best.reason, pattern: best.pattern, ...(best.label ? { label: best.label } : {}) }
    : undefined
}

const compiled = new Map<string, RegExp | null>()
function regexFor(pattern: string): RegExp | null {
  let re = compiled.get(pattern)
  if (re === undefined) {
    try {
      re = new RegExp(pattern, 's')
    } catch {
      re = null
    }
    compiled.set(pattern, re)
  }
  return re
}

function shellRulesOf(rules: PermissionsRules): ShellRule[] {
  return Array.isArray(rules?.shell) ? rules.shell : []
}

function fileRulesOf(rules: PermissionsRules): FileRule[] {
  return Array.isArray(rules?.files) ? rules.files : []
}

function shellRuleCovers(
  rule: { pattern: string; effect: RuleEffect; scope?: 'segment' | 'whole' },
  split: CommandSplit,
): boolean {
  const re = regexFor(rule.pattern)
  if (!re) return false // an unusable pattern never covers anything
  if (rule.scope === 'whole') {
    // A whole rule is tested on the command text at every level, so it can see
    // across a pipe. Only ask and deny use it: a hand-built allow with whole
    // scope never covers (the file format drops those; see parseSpace).
    return rule.effect !== 'allow' && split.whole.some((t) => re.test(t))
  }
  if (!split.segments.some((s) => re.test(s))) return false
  // An allow covers a compound command only when every piece is covered by
  // it; a deny or ask applies as soon as one piece matches.
  if (rule.effect === 'allow') return split.segments.every((s) => re.test(s))
  return true
}

/** The decision for a shell command under the rules: allow only when a rule
 *  allows and covers every piece, deny when any rule denies a piece, and the
 *  `fallback` effect (ask unless the caller says otherwise) when no rule
 *  covers it — including when the command cannot be split, which always asks
 *  whatever the fallback is. */
export function decideShellCommand(rules: PermissionsRules, command: string, fallback: RuleEffect = 'ask'): PermissionDecision {
  if (typeof command !== 'string' || !command.trim()) return { ...ASK_NOTHING_COVERS }
  const split = splitCommand(command)
  if (split.truncated || split.segments.length === 0) return { ...ASK_UNPARSEABLE }
  const decided = firstHit(shellRulesOf(rules), (rule) => shellRuleCovers(rule, split))
  return decided ?? fallbackDecision(fallback)
}

// Strips what a caller may pass around but a glob should not see: surrounding
// space and a leading "./". Absolute paths are matched as they are.
function normalizePath(path: string): string {
  let p = path.trim()
  while (p.startsWith('./')) p = p.slice(2)
  return p
}

const globCache = new Map<string, RegExp | null>()

function globToRegExp(pattern: string): RegExp | null {
  let re = globCache.get(pattern)
  if (re === undefined) {
    re = compileGlob(pattern)
    globCache.set(pattern, re)
  }
  return re
}

function compileGlob(pattern: string): RegExp | null {
  if (typeof pattern !== 'string' || !pattern) return null
  let out = ''
  let i = 0
  const n = pattern.length
  while (i < n) {
    const c = pattern[i]
    if (c === '*') {
      let stars = 0
      while (i < n && pattern[i] === '*') {
        stars++
        i++
      }
      if (stars >= 2 && pattern[i] === '/') {
        // "**/" also matches no folders at all: "a/**/b" covers "a/b".
        out += '(?:[^/]+/)*'
        i++ // the slash belongs to the repeat
      } else if (stars >= 2) {
        out += '.*'
      } else {
        out += '[^/]*'
      }
    } else if (c === '?') {
      out += '[^/]'
      i++
    } else if (c === '[') {
      let j = i + 1
      let neg = false
      if (pattern[j] === '!' || pattern[j] === '^') {
        neg = true
        j++
      }
      if (pattern[j] === ']') j++ // a "]" right after the opener is literal
      while (j < n && pattern[j] !== ']') {
        if (pattern[j] === '\\') j++
        j++
      }
      if (j >= n) return null // unterminated class
      const body = pattern
        .slice(i + 1 + (neg ? 1 : 0), j)
        .replace(/\\(.)/g, '$1')
        .replace(/\]/g, '\\]')
      if (!body) return null
      out += `[${neg ? '^' : ''}${body}]`
      i = j + 1
    } else {
      out += c.replace(/[.+^${}()|[\]\\/]/g, '\\$&')
      i++
    }
  }
  try {
    return new RegExp(`^${out}$`, 's')
  } catch {
    return null
  }
}

/** True when a glob matches the whole path. An unusable pattern matches
 *  nothing. */
export function matchesGlob(pattern: string, path: string): boolean {
  const re = globToRegExp(pattern)
  return re ? re.test(normalizePath(path)) : false
}

/** The decision for a file path under the rules: the strictest effect of a
 *  rule whose glob matches the path, the `fallback` effect (ask unless the
 *  caller says otherwise) when no rule matches. */
export function decideFilePath(rules: PermissionsRules, path: string, fallback: RuleEffect = 'ask'): PermissionDecision {
  if (typeof path !== 'string' || !path.trim()) return { ...ASK_NOTHING_COVERS }
  const p = normalizePath(path)
  const decided = firstHit(fileRulesOf(rules), (rule) => {
    const re = globToRegExp(rule.pattern)
    return re ? re.test(p) : false
  })
  return decided ?? fallbackDecision(fallback)
}

// ---- reading the file ----

function emptyRules(): PermissionsRules {
  return { version: PERMISSIONS_VERSION, shell: [], files: [] }
}

function patternIsValid(kind: 'shell' | 'files'): (pattern: string) => boolean {
  return kind === 'shell'
    ? (p) => {
        try {
          new RegExp(p, 's')
          return true
        } catch {
          return false
        }
      }
    : (p) => compileGlob(p) !== null
}

function parseRule(entry: unknown, valid: (pattern: string) => boolean): ShellRule | undefined {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined
  const e = entry as Record<string, unknown>
  if (typeof e.pattern !== 'string' || !e.pattern.trim()) return undefined
  if (!RULE_EFFECTS.includes(e.effect as RuleEffect)) return undefined
  if (!valid(e.pattern)) return undefined
  // A missing reason falls back to the pattern; an unknown extra field is
  // ignored, like everywhere else in the file. A scope is kept only when it is
  // "whole" ("segment" is the default, so it adds nothing); a label is kept
  // when it is text.
  const reason = typeof e.reason === 'string' && e.reason.trim() ? e.reason : e.pattern
  return {
    pattern: e.pattern,
    effect: e.effect as RuleEffect,
    reason,
    ...(e.scope === 'whole' ? { scope: 'whole' as const } : {}),
    ...(typeof e.label === 'string' && e.label.trim() ? { label: e.label } : {}),
  }
}

function parseSpace(
  value: unknown,
  name: string,
  kind: 'shell' | 'files',
  problems: string[],
): ShellRule[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    problems.push(`"${name}" is not a list, so its rules are ignored.`)
    return []
  }
  const valid = patternIsValid(kind)
  const out: ShellRule[] = []
  value.forEach((entry, i) => {
    // An allow must cover every piece of a compound command, and a whole
    // pattern is tested on the whole text, so it cannot promise that: the rule
    // is dropped and said so. Ask and deny may be whole.
    const e = typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? (entry as Record<string, unknown>) : undefined
    if (kind === 'shell' && e && e.effect === 'allow' && e.scope === 'whole') {
      problems.push(
        `${name} rule ${i + 1} allows with scope "whole"; only ask and deny rules may see across the whole command, so it is ignored.`,
      )
      return
    }
    const rule = parseRule(entry, valid)
    if (rule) out.push(rule)
    else problems.push(`${name} rule ${i + 1} is not usable and is ignored.`)
  })
  return out
}

/** Reads the parsed JSON of a permissions file. Unknown fields are ignored;
 *  a file whose version this app doesn't understand is not used at all; an
 *  entry that cannot be used is dropped and named in `problem`. Whatever
 *  comes back, the parts that are missing or dropped resolve to ask when a
 *  command or path is decided with them. */
export function parsePermissionsFile(raw: unknown): ParsedPermissions {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { rules: emptyRules(), problem: 'The permissions file is not a JSON object.' }
  }
  const obj = raw as Record<string, unknown>
  if (obj.version !== PERMISSIONS_VERSION) {
    const seen =
      typeof obj.version === 'string' ? obj.version : JSON.stringify(obj.version) ?? 'none'
    return {
      rules: emptyRules(),
      problem: `The permissions file is version ${seen}; this app understands version ${PERMISSIONS_VERSION}, so nothing in the file is used.`,
    }
  }
  const problems: string[] = []
  const shell = parseSpace(obj.shell, 'shell', 'shell', problems)
  const files = parseSpace(obj.files, 'files', 'files', problems)
  return {
    rules: { version: PERMISSIONS_VERSION, shell, files },
    problem: problems.length ? problems.join(' ') : undefined,
  }
}