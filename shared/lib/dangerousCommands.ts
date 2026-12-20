// The splitter that turns a shell command into the pieces a permissions rule
// tests. The permissions matcher (shared/lib/permissions.ts) decides with
// splitCommand from this module: ; && || | and newlines split, wrappers such
// as env and xargs are removed, and sh -c, eval and $(...) are unpacked.
//
// The dangerous-command patterns that used to live here are gone with the
// shipped defaults: there are no defaults any more, and what a project wants
// asked or refused lives in its own permissions file (the rules format in
// shared/lib/permissions.ts, with best-practice examples in
// docs/permissions.md). Nothing in the app marks a command dangerous from a
// hardcoded list any more.
//
// Pure: no React, no I/O.

const sh = String.raw`(?:ba|z|da|k)?sh`

// ---- splitting a command into the pieces to test ----

const MAX_DEPTH = 6
const MAX_LENGTH = 20000

// Splits on ; & | and newlines that are outside quotes.
function splitSimple(text: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      cur += c
      if (c === '\\' && quote === '"' && i + 1 < text.length) cur += text[++i]
      else if (c === quote) quote = ''
      continue
    }
    if (c === '\\' && i + 1 < text.length) {
      cur += c + text[++i]
    } else if (c === "'" || c === '"') {
      quote = c
      cur += c
    } else if (c === ';' || c === '&' || c === '|' || c === '\n') {
      out.push(cur)
      cur = ''
    } else cur += c
  }
  out.push(cur)
  return out
}

// The text inside $(...) and `...`, anywhere except inside single quotes.
function substitutions(text: string): string[] {
  const out: string[] = []
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote === "'") {
      if (c === "'") quote = ''
      continue
    }
    if (c === '\\') {
      i++
    } else if (c === "'" || c === '"') {
      quote = quote === c ? '' : quote || c
    } else if (c === '$' && text[i + 1] === '(') {
      let depth = 1
      let j = i + 2
      for (; j < text.length && depth > 0; j++) {
        if (text[j] === '(') depth++
        else if (text[j] === ')') depth--
      }
      out.push(text.slice(i + 2, depth === 0 ? j - 1 : j))
    } else if (c === '`') {
      const end = text.indexOf('`', i + 1)
      out.push(text.slice(i + 1, end < 0 ? text.length : end))
      if (end < 0) break
      i = end
    }
  }
  return out
}

const WRAPPERS = [
  /^(?:\(|\{|!)\s*/,
  /^(?:then|do|else|time|command|builtin|exec|nohup|nice|sudo\s+-\S+\s+-\S+)\s+(?:-\S+\s+)*/,
  /^env\s+(?:-\S+\s+)*/,
  /^xargs\s+(?:-\S+\s+)*/,
  /^\w+=(?:"[^"]*"|'[^']*'|\S*)\s+/,
]

// Removes wrappers and a leading path, so "env X=1 /bin/kill 9" tests as "kill 9".
function normalize(segment: string): string {
  let s = segment.trim()
  for (let again = true; again; ) {
    again = false
    for (const w of WRAPPERS) {
      const next = s.replace(w, '')
      if (next !== s) {
        s = next
        again = true
      }
    }
  }
  const m = /^\S*\/([^\s/]+)(.*)$/s.exec(s)
  return m ? m[1] + m[2] : s
}

const SHELL_C = new RegExp(
  String.raw`^${sh}\s+(?:-\S+\s+)*?-[a-zA-Z]*c\s+(?:'([^']*)'|"((?:[^"\\]|\\.)*)"|(\S+))`,
  's',
)

// The command string inside sh -c '...' or eval '...', if there is one.
function shellInner(segment: string): string | undefined {
  const m = SHELL_C.exec(segment)
  if (m) return m[1] ?? m[2] ?? m[3]
  const e = /^eval\s+(.*)$/s.exec(segment)
  if (e) return e[1].replace(/^(["'])([\s\S]*)\1$/, '$2')
  return undefined
}

type Pieces = { whole: string[]; segments: string[]; truncated: boolean }

function pieces(text: string, depth: number, into: Pieces): void {
  if (depth > MAX_DEPTH) {
    // Deeper than we unpack: say so, so a caller that decides can fall back
    // instead of treating the unpacked pieces as the whole command.
    into.truncated = true
    return
  }
  into.whole.push(text)
  const segs = splitSimple(text)
    .map(normalize)
    .filter((s) => s)
  for (const seg of segs) {
    into.segments.push(seg)
    const inner = shellInner(seg)
    if (inner !== undefined) pieces(inner, depth + 1, into)
  }
  for (const sub of substitutions(text)) pieces(sub, depth + 1, into)
}

// ---- the split the matcher tests ----

export type CommandSplit = {
  /** The simple commands to test, wrappers removed and sh -c, eval and
   *  $(...) / `...` contents unpacked. Empty for an empty command. */
  segments: string[]
  /** The command text at every level, unwrapped: the whole command, then the
   *  contents of each sh - c, eval, $(...) and `...` found in it. A rule that
   *  must see across a pipe tests these; a per-segment rule tests `segments`. */
  whole: string[]
  /** True when part of the command could not be unpacked (longer than
   *  MAX_LENGTH, or nested deeper than MAX_DEPTH). A matcher that decides
   *  should treat that as "could not check" and ask. */
  truncated: boolean
}

/** The command split into the pieces the permissions matcher
 *  (shared/lib/permissions.ts) tests, with `truncated` saying when a piece
 *  could not be unpacked rather than dropping it silently. Pure, like the
 *  rest of this module. */
export function splitCommand(text: string): CommandSplit {
  const p: Pieces = { whole: [], segments: [], truncated: false }
  if (typeof text !== 'string') return { segments: [], whole: [], truncated: true }
  pieces(text.slice(0, MAX_LENGTH), 0, p)
  if (text.length > MAX_LENGTH) p.truncated = true
  return { segments: p.segments, whole: p.whole, truncated: p.truncated }
}
