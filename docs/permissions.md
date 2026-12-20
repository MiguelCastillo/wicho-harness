# Project permissions

A project repo can carry a file of rules that says what the model may do inside
that project: which commands it may run without asking, which files it may
change, and which it must never touch. You write the file; the app only reads
it and decides with it. This page says what goes in it and how to write a good
one. How the app decides internally is in `docs/guide.md`, "Dangerous commands:
the project's rules decide".

## Where the file lives

`.wicho/permissions.json`, inside the chat's working folder — the same folder
as the project's skills folder (`.wicho/skills`), so it travels with the code
and can live in the repository:

```
my-project/
  .wicho/
    permissions.json
    skills/
  src/
  ...
```

The file is read every time a prompt is about to be raised, so edits take
effect on the next command — no restart. A chat with no working folder, or one
that isn't an absolute path, has no project file; everything asks, like any
unknown.

There are no shipped defaults and nothing merges: the file is the whole of it.
A project with no file — or one whose file is broken, or a chat with no
absolute working folder — has no rules at all, and every command and every
file change asks, like any unknown. What a project wants allowed, asked about
by name, or blocked, it writes down. This repo's own `.wicho/permissions.json`
is a worked example: one ask rule per kind of dangerous command.

## A small example

```json
{
  "version": 1,
  "shell": [
    {
      "pattern": "^git (?:--no-pager )?(?:status|log|diff|show|branch)\\b",
      "effect": "allow",
      "reason": "Read-only git in this project.",
      "label": "Read-only git"
    },
    {
      "pattern": "^npm (?:run )?(?:test|lint)\\b",
      "effect": "allow",
      "reason": "Running this project's tests and linter.",
      "label": "Tests and lint"
    },
    {
      "pattern": "^npm publish\\b",
      "effect": "deny",
      "reason": "Publishing is a human's decision, never the model's."
    }
  ],
  "files": [
    {
      "pattern": "**/.env*",
      "effect": "deny",
      "reason": "This project keeps secrets in .env files."
    },
    {
      "pattern": "**/node_modules/**",
      "effect": "ask",
      "reason": "Generated code; changes there should be deliberate."
    }
  ]
}
```

That file lets the model run git in read mode and the test and lint scripts
with no prompt, blocks publishing outright, and makes changes inside
`node_modules` ask with the rule's own words (a deny or ask rule beats an
allow, whatever order they're in).

## The effects

Each rule has an effect:

- **`allow`** — the model does this with no prompt. The action still shows in
  the chat, and an audit line says a rule allowed it.
- **`ask`** — the normal prompt, with the rule's reason as its words for why.
  This is what everything does when no rule covers it.
- **`deny`** — the action never happens. The model gets an error saying the
  rule blocked it and why, and it cannot talk its way past: a deny beats
  everything else, including the session's "approve all" switches.

Every rule also has a **`reason`**: plain words shown whenever the rule
decides, in the prompt or the error. Write it for the person reading the
prompt. A **`label`** is optional: a short title shown beside the reason.

## How shell rules match

Shell patterns are **regular expressions** (JavaScript), tested against the
command. But the command is first split into its simple pieces, the way
`splitCommand` (`shared/lib/dangerousCommands.ts`) does:

- `;`, `&&`, `||`, `|` and newlines split the command into pieces.
- `$(...)`, backticks and `sh -c` / `bash -c` / `zsh -c` / `eval` strings are
  unpacked and tested too.
- Wrappers like `env`, `xargs`, `nohup` and a `VAR=value` prefix are removed,
  and a leading path is dropped, so `/bin/kill` tests as `kill`.

Then, by effect:

- An **allow** rule covers a command only when **every piece matches it**.
  `git status && git push` is not allowed by a read-only-git rule, because one
  piece isn't read-only. This is deliberate: an allow rule says "this whole
  kind of command is fine", and a piece it doesn't cover keeps the whole
  command from being covered.
- A **deny or ask** rule applies as soon as **any piece matches**. One bad
  piece in a compound command is enough to trip it.
- Without `^` and `$` a pattern matches inside a piece; anchor them when you
  mean the whole command.

By default a rule is tested per piece (`"scope": "segment"`, the default). An
ask or deny rule can set **`"scope": "whole"`** to be tested on the command
text at every level instead, so it can see across a pipe — that's how a
"downloads piped into a shell" rule works (this repo's own file has one). An **allow** rule may not
be whole: it must promise every piece is covered, and a whole-text pattern
can't. The app drops such a rule and says so.

A command that **cannot be split** — over 20,000 characters, nested deeper
than 6 levels, or empty — is never allowed by a rule; it asks. That's the
safe reading, not an error.

## How file rules match

File patterns are **globs**, matched against the **whole absolute path** of
the file the model wants to change:

- `*` matches anything except `/`; `**` crosses folders.
- `**/` can match zero folders, so `src/**/test.ts` covers `src/test.ts`.
- `?` is one character; `[abc]` (or `[!abc]` to negate) is a character class.

The paths you match are **absolute** (`/Users/you/my-project/src/a.ts`), so a
pattern that names a folder inside the project starts with `**/` —
`**/node_modules/**` — or is written as the full absolute path. A bare
`node_modules/**` only matches a path that literally begins with
`node_modules/`, which none do.

A pattern may also start with **`{cwd}`**, which stands for the project's own
folder: `{cwd}/**` allows every file inside the project, wherever the project
lives, so a file that travels with the code never has to name an absolute
path. `{cwd}/secrets/**` as a deny, for example, blocks that folder in every
checkout.

Without a rule, a change asks (the session's "Approve all changes" switch can
still wave it through, but a deny or ask rule beats that switch). So an allow
rule for your own project's files is worth writing when you want ordinary
edits to go through with no prompt at all. What a project file is mostly for
is the other direction: denies and asks for paths that shouldn't change
(`.env`, `node_modules`, generated files), plus denies for anything reachable
under a wider working directory.

## Order, and what there is instead of defaults

- Within one space, **deny beats ask beats allow**, whatever order the rules
  are in the file. The first rule of the winning effect (in file order) gives
  the reason.
- There is nothing to merge with: the file's rules are the whole of it. A chat
  with no file, a broken file, or a file with another `version` has no rules —
  everything asks, like any unknown.
- `version` must be `1`. A file with any other version is not used at all —
  everything asks. Unknown fields anywhere in the file are ignored. A rule
  that can't be used (a bad pattern, an unknown effect) is dropped, and the
  app says which one — but dropping only ever
  removes coverage: what a dropped rule would have allowed asks instead.

## What never works

- **A session "approve all" switch never overrides a rule.** DENY beats the
  switches for commands and file changes alike; the rules are checked before
  any prompt.
- **Silence never means allow.** Anything unspecified, unmatched, invalid or
  uncheckable asks. If a project needs a command allowed without prompts, it
  needs a rule.
- **Allow rules don't add up across pieces.** One allow rule covers a command
  only when that single rule's pattern matches every piece; two allow rules
  can't each cover one piece of the same command. `git status && npm test`
  needs either one pattern that matches both (`^(?:git status|npm test)$`) or
  the two run as separate commands.
- **A whole-scope allow rule** is dropped (see above).
- **It's not a sandbox.** Matching is plain text: a script that does the
  dangerous thing, or a variable holding the command name, gets past it. The
  real protection is the environment — a machine, a container, a user with
  few rights. The rules file keeps honest mistakes out of the way, not
  determined ones out.

## Sample rule sets

**A Node/TypeScript project** — the project's own checks run freely, the
package manager and git writes still ask:

```json
{
  "version": 1,
  "shell": [
    { "pattern": "^npm (?:run )?(?:test|lint|build)\\b", "effect": "allow", "reason": "This project's checks." },
    { "pattern": "^npx (?:vitest|tsc)\\b", "effect": "allow", "reason": "This project's test and type checks." },
    { "pattern": "^git (?:--no-pager )?(?:status|log|diff|show|branch --list)\\b", "effect": "allow", "reason": "Read-only git." }
  ],
  "files": [
    { "pattern": "**/.env*", "effect": "deny", "reason": "Secrets live in .env files." }
  ]
}
```

**A Python project** — test and lint runs are allowed; installing anything is
not (it changes the environment, so it keeps asking by default):

```json
{
  "version": 1,
  "shell": [
    { "pattern": "^pytest\\b", "effect": "allow", "reason": "Running the test suite." },
    { "pattern": "^ruff (?:check|format --check)\\b", "effect": "allow", "reason": "Linting, without changing files." },
    { "pattern": "^mypy\\b", "effect": "allow", "reason": "Type-checking." }
  ],
  "files": [
    { "pattern": "**/.venv/**", "effect": "ask", "reason": "The virtualenv is built, not edited." },
    { "pattern": "**/__pycache__/**", "effect": "ask", "reason": "Compiled caches are generated." }
  ]
}
```

**A docs-only project** — file changes ask by default, so usually the only
rule worth adding is one for something protected:

```json
{
  "version": 1,
  "files": [
    { "pattern": "**/brand/**", "effect": "ask", "reason": "Brand assets change on review only." }
  ]
}
```

## Best practices

- **Allow narrow, boring commands.** Test runners, linters, type checkers,
  read-only git. Every allow is a prompt the model won't show you — spend them
  on things that can't go wrong, not on things that usually go right.
- **Anchor your patterns.** `^npm test` means the command starts with
  `npm test`; `npm test` also matches something with that text in the middle.
- **Write reasons you'd want to read.** The reason is what you see on the
  prompt and what the model is told when a deny blocks it. "This project keeps
  secrets in .env files" teaches; "denied by rule" doesn't.
- **Deny what must never happen, and let the rest ask.** Deny is for the few
  things that are never right in this repo (publishing, touching `.env`);
  everything else can stay on ask, where you decide each time.
- **Write the dangerous commands down.** Nothing ships with the app, so a
  command that needs a prompt with a named reason only gets one where you
  write it. The usual kinds are stopping processes (kill, pkill, killall,
  service stops), recursive or forced deletes, destructive git (force push,
  `reset --hard`, `clean -f`, `branch -D`, forced worktree removal), sudo/su,
  disk tools (dd, mkfs, `diskutil erase`), shell commands that mention the
  app's settings or key files, downloads piped into a shell, and recursive
  chmod/chown — this repo's own `.wicho/permissions.json` is a full worked
  example. A few, written the way that file writes them (simplified; the repo
  file's patterns are the thorough ones):

  ```json
  "shell": [
    {
      "pattern": "^rm\\s+(?:.*\\s)?(?:-[a-zA-Z]*[rRf][a-zA-Z]*|--recursive|--force)(?:\\s|$)",
      "effect": "ask",
      "label": "Recursive or forced deletes",
      "reason": "Deletes files in bulk or without asking. Deleted files do not go to the bin."
    },
    {
      "pattern": "^(?:sudo|su|doas|pkexec)(?:\\s|$)",
      "effect": "ask",
      "label": "Running as administrator",
      "reason": "sudo, su and similar run a command with full rights over the whole computer."
    },
    {
      "pattern": "\\b(?:curl|wget)\\b[^|;&\\n]*\\|\\s*(?:\\S*/)?(?:(?:ba|z|da|k)?sh)\\b",
      "effect": "ask",
      "scope": "whole",
      "label": "Running a download as a program",
      "reason": "Pipes something downloaded straight into a shell, so code nobody has read gets run."
    },
    {
      "pattern": "^git\\s+push\\b.*(?:\\s--force\\b|\\s-[a-zA-Z]*f[a-zA-Z]*(?:\\s|$))",
      "effect": "deny",
      "reason": "Force pushes rewrite shared history; that is a human's decision, never the model's."
    }
  ]
  ```

  An ask rule keeps the prompt but gives it the rule's own words, and no
  session switch waves through an ask; a deny refuses outright, switches
  included.
- **Don't try to allow everything.** A file that allows the whole shell
  isn't a permissions file, it's a switch you did extra work for — and the
  session switches already do that, with a way to see and turn them off.
- **Commit the file with the project.** It travels with the code, so every
  clone and every CI-like checkout decides the same way. Like a project's
  skills, keep your own machine's habits elsewhere.
- **Test by asking, not by reading.** Start a chat in the project and ask the
  model to run something the rules should allow (it runs with no prompt) and
  something they should block (it gets an error naming the rule). If a rule
  misfires, remember only a drop or an allow can be the cause: a broken rule
  asks, never allows.