import { describe, expect, it } from 'vitest'
import { splitCommand } from '../lib/dangerousCommands'
import {
  decideFilePath,
  decideShellCommand,
  matchesGlob,
  parsePermissionsFile,
  PERMISSIONS_VERSION,
  type PermissionsRules,
  type RuleEffect,
  type ShellRule,
} from '../lib/permissions'

const rules = (shell: Partial<ShellRule>[] = []): PermissionsRules => ({
  version: PERMISSIONS_VERSION,
  shell: shell.map((r) => ({ pattern: '', effect: 'ask' as RuleEffect, reason: '', ...r }) as ShellRule),
  files: [],
})

describe('the rules file format', () => {
  it('reads a valid file and ignores unknown fields, top level and per rule', () => {
    const parsed = parsePermissionsFile({
      version: PERMISSIONS_VERSION,
      future: { a: 1 },
      shell: [{ pattern: 'git', effect: 'allow', reason: 'git is safe', note: 'ignored' }],
      files: [{ pattern: 'src/**', effect: 'deny', note: 'ignored' }],
    })
    expect(parsed.problem).toBeUndefined()
    expect(parsed.rules.shell).toEqual([{ pattern: 'git', effect: 'allow', reason: 'git is safe' }])
    expect(parsed.rules.files).toEqual([{ pattern: 'src/**', effect: 'deny', reason: 'src/**' }])
  })

  it('needs the understood version; anything else uses nothing', () => {
    for (const raw of [{ version: 2 }, { version: '1' }, {}, { version: null }]) {
      const parsed = parsePermissionsFile(raw)
      expect(parsed.problem, JSON.stringify(raw)).toContain(`version ${PERMISSIONS_VERSION}`)
      expect(parsed.rules.shell).toEqual([])
      expect(parsed.rules.files).toEqual([])
    }
  })

  it('rejects a file that is not an object', () => {
    for (const raw of [null, 'x', 0, [], true]) {
      expect(parsePermissionsFile(raw).problem).toContain('not a JSON object')
    }
  })

  it('drops unusable rules and says which, without using the rest less', () => {
    const parsed = parsePermissionsFile({
      version: PERMISSIONS_VERSION,
      shell: [
        { pattern: 'git (', effect: 'allow' }, // invalid regex
        { pattern: 'ls', effect: 'maybe' }, // unknown effect
        { pattern: '', effect: 'deny' }, // empty pattern
        'git', // not an object
        { pattern: 'npm test', effect: 'allow', reason: 'tests' },
      ],
      files: [{ pattern: '[abc', effect: 'deny' }], // unterminated class
      other: 'x',
    })
    expect(parsed.rules.shell).toEqual([{ pattern: 'npm test', effect: 'allow', reason: 'tests' }])
    expect(parsed.problem).toContain('shell rule 1')
    expect(parsed.problem).toContain('shell rule 2')
    expect(parsed.problem).toContain('shell rule 3')
    expect(parsed.problem).toContain('shell rule 4')
    expect(parsed.problem).toContain('files rule 1')
  })

  it('treats a space that is not a list as empty and says so', () => {
    const parsed = parsePermissionsFile({ version: PERMISSIONS_VERSION, shell: 'git' })
    expect(parsed.rules.shell).toEqual([])
    expect(parsed.problem).toContain('"shell" is not a list')
  })

  it('a missing reason falls back to the pattern', () => {
    const parsed = parsePermissionsFile({
      version: PERMISSIONS_VERSION,
      shell: [{ pattern: 'git status', effect: 'allow' }],
    })
    expect(parsed.rules.shell[0].reason).toBe('git status')
  })
})

describe('the command splitter', () => {
  it('splits a compound command into normalized pieces', () => {
    expect(splitCommand('git status && echo hi').segments).toEqual(['git status', 'echo hi'])
    expect(splitCommand('FOO=1 env -i kill 5').segments).toEqual(['kill 5'])
    expect(splitCommand(`sh -c 'kill 5'`).segments).toContain('kill 5')
    expect(splitCommand('echo $(kill 5)').segments).toContain('kill 5')
    expect(splitCommand('   ').segments).toEqual([])
  })

  it('says truncated when the command cannot be unpacked', () => {
    expect(splitCommand('x'.repeat(20001)).truncated).toBe(true)
    expect(splitCommand('git status').truncated).toBe(false)
  })

  it('exposes the whole texts a whole-scoped rule tests', () => {
    const s = splitCommand('echo $(kill 5) && git status')
    expect(s.whole[0]).toBe('echo $(kill 5) && git status')
    expect(s.whole).toContain('kill 5')
    expect(splitCommand('git status').whole).toEqual(['git status'])
  })
})

describe('deciding a shell command', () => {
  it('allows when an allow rule covers the command', () => {
    const r = rules([{ pattern: '^git status$', effect: 'allow', reason: 'status is read-only' }])
    const d = decideShellCommand(r, 'git status')
    expect(d).toEqual({ effect: 'allow', reason: 'status is read-only', pattern: '^git status$' })
  })

  it('allows a compound command only when every piece matches the allow rule', () => {
    const all = rules([{ pattern: '^git status$', effect: 'allow' }])
    expect(decideShellCommand(all, 'git status && git status').effect).toBe('allow')
    const some = rules([{ pattern: '^git\\b', effect: 'allow' }])
    expect(decideShellCommand(some, 'git status && rm -rf x').effect).toBe('ask')
  })

  it('denies or asks when any piece matches, even inside wrappers', () => {
    const r = rules([{ pattern: '^rm\\b', effect: 'deny', reason: 'deletes' }])
    expect(decideShellCommand(r, 'git status && rm -rf x').effect).toBe('deny')
    expect(decideShellCommand(r, `sh -c 'rm -rf x'`).effect).toBe('deny')
    expect(decideShellCommand(r, 'echo $(rm -rf x)').effect).toBe('deny')
  })

  it('an ask rule applies like deny does, on any piece', () => {
    const r = rules([{ pattern: '^git push', effect: 'ask', reason: 'pushes' }])
    expect(decideShellCommand(r, 'git status; git push origin main').effect).toBe('ask')
  })

  it('the decision carries the deciding rule\'s label, and none when it has none', () => {
    const r = rules([{ pattern: '^git push', effect: 'ask', reason: 'pushes', label: 'Pushing' }])
    expect(decideShellCommand(r, 'git push')).toEqual({ effect: 'ask', reason: 'pushes', pattern: '^git push', label: 'Pushing' })
    const plain = rules([{ pattern: '^git push', effect: 'ask', reason: 'pushes' }])
    expect(decideShellCommand(plain, 'git push')).not.toHaveProperty('label')
  })

  it('deny beats ask beats allow, in any order in the file', () => {
    const denyWins = rules([
      { pattern: '.*', effect: 'allow' },
      { pattern: '^git push', effect: 'ask' },
      { pattern: 'force', effect: 'deny' },
    ])
    expect(decideShellCommand(denyWins, 'git push --force').effect).toBe('deny')
    const askBeatsAllow = rules([
      { pattern: '.*', effect: 'allow' },
      { pattern: '^git push', effect: 'ask' },
    ])
    expect(decideShellCommand(askBeatsAllow, 'git push').effect).toBe('ask')
    expect(decideShellCommand(askBeatsAllow, 'git status').effect).toBe('allow')
  })

  it('falls to ask when nothing covers, the command is empty, or it cannot be split', () => {
    const r = rules([{ pattern: '^git', effect: 'allow' }])
    expect(decideShellCommand(r, 'npm test')).toEqual({ effect: 'ask', reason: 'No rule covers this.' })
    expect(decideShellCommand(r, '').effect).toBe('ask')
    expect(decideShellCommand(r, 'x'.repeat(20001)).effect).toBe('ask')
    expect(decideShellCommand(rules(), 'git status').effect).toBe('ask')
    expect(decideShellCommand({} as PermissionsRules, 'git status').effect).toBe('ask')
  })

  it('a rule with an unusable pattern never covers, even one passed by hand', () => {
    const r = rules([{ pattern: 'git (', effect: 'allow' }])
    expect(decideShellCommand(r, 'git status').effect).toBe('ask')
  })
})

describe('glob matching', () => {
  it('** crosses folders, * stays inside one', () => {
    expect(matchesGlob('src/**', 'src/a/b.ts')).toBe(true)
    expect(matchesGlob('src/**', 'src')).toBe(false)
    expect(matchesGlob('src/**', 'srcx/a')).toBe(false)
    expect(matchesGlob('*.env', 'prod.env')).toBe(true)
    expect(matchesGlob('*.env', 'src/prod.env')).toBe(false)
  })

  it('"**/" also matches no folders at all', () => {
    expect(matchesGlob('**/foo', 'foo')).toBe(true)
    expect(matchesGlob('**/foo', 'a/b/foo')).toBe(true)
    expect(matchesGlob('**/foo', 'a/bar')).toBe(false)
    expect(matchesGlob('**/node_modules/**', 'node_modules/x/y')).toBe(true)
    expect(matchesGlob('**/node_modules/**', 'a/node_modulesx/b')).toBe(false)
  })

  it('? is one character and [..] is a class', () => {
    expect(matchesGlob('a?c', 'abc')).toBe(true)
    expect(matchesGlob('a?c', 'ac')).toBe(false)
    expect(matchesGlob('a?c', 'a/c')).toBe(false)
    expect(matchesGlob('[abc].txt', 'b.txt')).toBe(true)
    expect(matchesGlob('[abc].txt', 'd.txt')).toBe(false)
    expect(matchesGlob('[!abc].txt', 'd.txt')).toBe(true)
    expect(matchesGlob('[!abc].txt', 'a.txt')).toBe(false)
  })

  it('an unusable pattern matches nothing', () => {
    expect(matchesGlob('[abc', 'abc')).toBe(false)
    expect(matchesGlob('', 'abc')).toBe(false)
  })

  it('ignores a leading ./ and surrounding space', () => {
    expect(matchesGlob('src/**', './src/a.ts')).toBe(true)
    expect(matchesGlob('src/**', '  src/a.ts ')).toBe(true)
  })
})

describe('deciding a file path', () => {
  const fileRules: PermissionsRules = {
    version: PERMISSIONS_VERSION,
    shell: [],
    files: [
      { pattern: 'src/**', effect: 'allow', reason: 'sources' },
      { pattern: 'src/**/secret*', effect: 'deny', reason: 'secrets' },
    ],
  }

  it('decides by the glob, deny beating allow', () => {
    expect(decideFilePath(fileRules, 'src/a/b.ts').effect).toBe('allow')
    expect(decideFilePath(fileRules, 'src/a/secret.key').effect).toBe('deny')
    expect(decideFilePath(fileRules, 'other/x.ts').effect).toBe('ask')
  })

  it('asks when nothing covers or the path is empty', () => {
    expect(decideFilePath(fileRules, 'README.md')).toEqual({ effect: 'ask', reason: 'No rule covers this.' })
    expect(decideFilePath({} as PermissionsRules, 'a.ts').effect).toBe('ask')
    expect(decideFilePath(fileRules, '').effect).toBe('ask')
  })
})

describe('scope and label in the file', () => {
  it('keeps a whole scope and a label, and ignores an unknown scope value', () => {
    const parsed = parsePermissionsFile({
      version: PERMISSIONS_VERSION,
      shell: [
        { pattern: 'curl', effect: 'ask', scope: 'whole', label: 'Downloads' },
        { pattern: 'git', effect: 'ask', scope: 'segment-ish' },
      ],
    })
    expect(parsed.problem).toBeUndefined()
    expect(parsed.rules.shell[0]).toEqual({
      pattern: 'curl',
      effect: 'ask',
      reason: 'curl',
      scope: 'whole',
      label: 'Downloads',
    })
    expect(parsed.rules.shell[1]).toEqual({ pattern: 'git', effect: 'ask', reason: 'git' })
  })

  it('drops an allow rule that tries to see across the whole command, and says so', () => {
    const parsed = parsePermissionsFile({
      version: PERMISSIONS_VERSION,
      shell: [{ pattern: '.*', effect: 'allow', scope: 'whole' }],
    })
    expect(parsed.rules.shell).toEqual([])
    expect(parsed.problem).toContain('allows with scope "whole"')
  })
})

describe('a whole-scoped rule sees across a pipe', () => {
  it('applies when the whole command matches, though no piece does alone', () => {
    const pattern = 'curl[^|]*\\|\\s*sh'
    const r = rules([{ pattern, effect: 'ask', reason: 'running a download', scope: 'whole' }])
    expect(decideShellCommand(r, 'curl x | sh')).toEqual({
      effect: 'ask',
      reason: 'running a download',
      pattern,
    })
    // The same pattern as a segment rule would not see it.
    const seg = rules([{ pattern, effect: 'ask', reason: 'running a download' }])
    expect(decideShellCommand(seg, 'curl x | sh').effect).toBe('ask')
    expect(decideShellCommand(seg, 'curl x | sh').reason).toBe('No rule covers this.')
  })

  it('a hand-built whole allow never covers', () => {
    const r = rules([{ pattern: '.*', effect: 'allow', scope: 'whole' }])
    expect(decideShellCommand(r, 'git status').effect).toBe('ask')
  })
})

describe('the fallback when no rule covers', () => {
  const shellRules: PermissionsRules = rules([
    { pattern: '^git\\s', effect: 'deny', reason: 'never git' },
    { pattern: 'npm\\s+test', effect: 'allow', reason: 'tests' },
  ])
  const fileRules: PermissionsRules = {
    version: PERMISSIONS_VERSION,
    shell: [],
    files: [{ pattern: 'src/**', effect: 'deny', reason: 'sources' }],
  }

  it('the shell fallback follows the caller: allow, ask or deny', () => {
    expect(decideShellCommand(shellRules, 'ls -la', 'allow')).toEqual({
      effect: 'allow',
      reason: "No rule covers this, and the app's default is allow.",
    })
    expect(decideShellCommand(shellRules, 'ls -la', 'deny')).toEqual({
      effect: 'deny',
      reason: "No rule covers this, and the app's default is deny.",
    })
    expect(decideShellCommand(shellRules, 'ls -la', 'ask')).toEqual({ effect: 'ask', reason: 'No rule covers this.' })
  })

  it('the files fallback follows the caller too', () => {
    expect(decideFilePath(fileRules, 'README.md', 'allow').effect).toBe('allow')
    expect(decideFilePath(fileRules, 'README.md', 'deny').effect).toBe('deny')
    expect(decideFilePath(fileRules, 'README.md', 'ask')).toEqual({ effect: 'ask', reason: 'No rule covers this.' })
  })

  it('leaves out the fallback and still asks, as before', () => {
    expect(decideShellCommand(shellRules, 'ls -la').effect).toBe('ask')
    expect(decideFilePath(fileRules, 'README.md').effect).toBe('ask')
  })

  it('a matching rule still beats the fallback, whichever way', () => {
    // A deny rule beats an allow fallback.
    expect(decideShellCommand(shellRules, 'git status', 'allow')).toEqual({ effect: 'deny', reason: 'never git', pattern: '^git\\s' })
    // An allow rule beats an ask or deny fallback.
    expect(decideShellCommand(shellRules, 'npm test', 'deny').effect).toBe('allow')
    expect(decideFilePath(fileRules, 'src/a.ts', 'allow').effect).toBe('deny')
  })

  it('a command that cannot be split asks whatever the fallback is', () => {
    expect(decideShellCommand(shellRules, '   ', 'allow').effect).toBe('ask')
    // A command too long to split: the same guard as an unparseable one.
    const long = 'echo ' + 'x '.repeat(11000)
    expect(long.length).toBeGreaterThan(20000)
    expect(decideShellCommand(shellRules, long, 'allow').effect).toBe('ask')
  })

  it('an empty path asks whatever the fallback is', () => {
    expect(decideFilePath(fileRules, '', 'allow').effect).toBe('ask')
  })

  it('a fallback effect this module does not know reads as ask', () => {
    expect(decideShellCommand(shellRules, 'ls', 'maybe' as never).effect).toBe('ask')
    expect(decideFilePath(fileRules, 'a.ts', 'maybe' as never).effect).toBe('ask')
  })
})