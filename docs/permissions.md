# Project permissions

A project repo can carry a file of rules that says what the model may do inside
that project: which commands it may run without asking, which files it may
change, and which it must never touch. You write the file; the app only reads
it and decides with it. What nothing in the file covers falls to the app's
default effect, a setting in Settings → Tools. This page says what goes in the
file, what the default does, and how to write a good one. How the app decides
internally is in `docs/guide.md`, "Dangerous commands: the project's rules
decide".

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
that isn't an absolute path, has no project file.

There are no shipped rules and nothing merges: the file is the whole of it.
What a project wants allowed, asked about by name, or blocked, it writes down.
This repo's own `.wicho/permissions.json` is a worked example: one ask rule per
kind of dangerous command.

## What happens when no rule matches

The file decides what a rule covers. When nothing covers an action, the app's
**default effect** decides — a setting in Settings → Tools with three choices:

- **ask** (what ships) — the normal prompt. A project with no file, or one
  whose file is broken, behaves exactly this way: everything asks.
- **allow** — the action runs with no prompt. An action shows in the chat and
  an audit line says the default allowed it.
- **deny** — the action never happens, and the model is told why.

The default applies **only where the project's file is there and parsed
cleanly**. A chat with no working folder, a missing file, one that isn't valid
JSON, one with another `version`, or one where a rule had to be dropped all
force ask whatever the setting says — a rule you cannot read may have been a
deny, and with the default set to allow its commands would run.

The default covers both commands and file changes. Note what that means for
files: with the default on allow, a change anywhere outside the project — in
another repo, in your home folder — runs without asking unless a rule says
otherwise. If you want the loose commands and the tight files, write an ask
rule over the paths outside the project.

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
  This is what an action gets when no rule covers it and the app's default
  effect is ask (see "What happens when no rule matches").
- **`deny`** — the action never happens. The model gets an error saying the
  rule blocked it and why, and it cannot talk its way past: a deny beats
  everything else.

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

Without a rule, a change falls to the app's default effect (ask unless you set
it otherwise). An allow rule for your own project's files is worth writing
either way: it makes ordinary edits go through with no prompt even when the
default is ask, and it says in the file that this is deliberate. What a project
file is mostly for is the other direction: denies and asks for paths that
shouldn't change (`.env`, `node_modules`, generated files), plus denies for
anything reachable under a wider working directory.

## Order, and what there is instead of defaults

- Within one space, **deny beats ask beats allow**, whatever order the rules
  are in the file. The first rule of the winning effect (in file order) gives
  the reason.
- There is nothing to merge with: the file's rules are the whole of it. A chat
  with no file, a broken file, or a file with another `version` has no rules,
  and every action asks whatever the app's default effect is.
- `version` must be `1`. A file with any other version is not used at all —
  everything asks. Unknown fields anywhere in the file are ignored. A rule
  that can't be used (a bad pattern, an unknown effect) is dropped, and the
  app says which one — and a dropped rule forces ask for the whole file, since
  what was dropped may have been a deny.

## What never works

- **The rules are the whole of it.** There is no session-wide approve-all
  switch: allowances come only from this file, and the rules are checked
  before any prompt.
- **A command that cannot be checked always asks.** Unsplit-able commands ask
  whatever the default effect is.
- **Silence means the default, not allow.** An action no rule covers falls to
  the app's default effect — ask unless you set it otherwise, and ask in full
  whenever the project's file is missing or broken. A project that needs a
  command allowed without prompts under an ask default needs a rule for it.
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

**A docs-only project** — under an ask default, file changes ask, so usually
the only rule worth adding is one for something protected:

```json
{
  "version": 1,
  "files": [
    { "pattern": "**/brand/**", "effect": "ask", "reason": "Brand assets change on review only." }
  ]
}
```

## Best practices

- **Install something with a rule, not by trusting the default.** Package
  installs (`npm install`, `pip install`, `brew install`) and `npx` run code
  nobody here has read. Under an ask default they ask anyway; if you set the
  default to allow, write ask rules for them or they run silently.
- **Allow narrow, boring commands.** Test runners, linters, type checkers,
  read-only git. Under an ask default, every allow is a prompt the model won't
  show you — spend them on things that can't go wrong, not on things that
  usually go right. Under an allow default the work inverts: your asks and
  denies are the list that matters, and the allow rules are the ones you want
  prompting even though the default would wave them through.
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
  write it. Under an ask default that is a labelling nicety — the command asks
  anyway, and the rule gives the prompt its words. Under an allow default it is
  the whole of your protection: an unwritten dangerous command runs silently.
  The usual kinds are stopping processes (kill, pkill, killall,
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

  An ask rule keeps the prompt but gives it the rule's own words; nothing
  waves through an ask, and a deny refuses outright.
- **Don't try to allow everything.** A file that allows the whole shell isn't
  a permissions file, it's a master switch you did extra work for — and it
  waves through the very commands an ask rule was written to prompt. (Under an
  allow default the app already has that master switch, in Settings; the file
  is where you take it back for this project.)
- **Commit the file with the project.** It travels with the code, so every
  clone and every CI-like checkout decides the same way. Like a project's
  skills, keep your own machine's habits elsewhere.
- **Test by asking, not by reading.** Start a chat in the project and ask the
  model to run something the rules should allow (it runs with no prompt) and
  something they should block (it gets an error naming the rule). If a rule
  misfires, remember which way it can fail: a broken rule or a dropped one
  makes everything ask, so a command that should have asked and didn't is an
  allow rule doing its job, and one that asked when it shouldn't is usually a
  pattern that never matched.