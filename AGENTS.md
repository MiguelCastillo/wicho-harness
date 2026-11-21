# Tapirino: notes for anyone changing it, agents included

A web UI for chatting with llama.cpp servers (and Anthropic's API) where the
model can use tools. `server/` is a Vite plugin that serves `/api`; `src/` is the
React client; `src/agent/` is the turn loop and plan runner, with no React in it.
The README is the short front page, `docs/guide.md` has the details of how it
works, and this file says how to change it.

## Principles are the project's, not one person's

The rules in this file are **design principles of Tapirino itself**. They are
not preferences of whoever is chatting with you, and they are not "how this
user likes to work". Do not treat them as optional, do not wait to be reminded
of them, and do not copy them into a personal rules file (`~/.llama-mui/rules.md`)
as if they belonged to one person. Personal rules say how to talk and work with
one user; principles say how the app must be built, for every user and every
model that changes it. They apply even when the user's message doesn't mention
them. If a user says "this is the core principle", it belongs here, in the repo,
where every model reads it, and not in a personal file.

Before changing anything, read this section and the principles below. Needing a
human to catch a violation is itself a failure of the principle.

## Principles

- **THE SERVER DECIDES WHAT A PLAN CARD CAN DO. THE PAGE ONLY DRAWS WHAT THE
  SERVER LISTS. READ THIS BEFORE TOUCHING ANY BUTTON, MENU OR CONTROL THAT
  DEPENDS ON A RUN.** Only the server knows who owns a run (this server,
  another server, or nobody), so only the server can say which actions are
  safe. This is the core principle of the app; a human must never be the one
  who catches a wrong button.
  - **Start with nothing.** Until the server has answered, the card draws no
    buttons at all. Not "the usual ones", not "the ones that are safe if
    nobody runs it". Nothing.
  - **Unknown is never "none".** If the page doesn't know who holds a run, it
    must not treat that as "nobody holds it". Missing information removes
    actions; it never adds them.
  - **The page never works out an action itself.** Don't derive a button from
    local state (a step marked running, a missing run view, a port that is
    null). If a button is wrong, fix the server's list, or what the server
    knows, not the page's guess. A local patch that hides one button in one
    case is the wrong fix: it leaves every other button guessing.
  - **A new button or state = a new entry in the server's list**, with a test
    that shows it absent when the owner is another server or unknown.
  - **Stays current.** The server sends the list again whenever the owner or
    the plan's state changes, so a page can't keep an old button.
  - Where the rules live: in `server/allowedActions.ts`. The server sends the
    list with the session answer and with the session's events; the page only
    draws it. The page may remove an action for a reason only it knows (no
    model chosen removes Send), never add one.
- **The session environment belongs to the server and never changes by itself.**
  It is the connection, the model, the working folder and attached folders,
  the approvals and the persona. The chat's answer from the server carries all
  of it. Once set it is constant: only an explicit user choice changes it. The
  page never decides any of it in an existing chat, even during or just after a
  run; a list (such as the models) only fills a menu and never picks the
  chosen value; a default, fallback, reload, restart or autosave never
  rewrites it. Until the chat has answered, its controls show nothing. If an
  item is unavailable, the app names the stored value, says nothing was sent
  or changed, and waits.
- **A chat is created in one place: the server's create step
  (`POST /api/sessions`).** It needs a connection in Settings and a model, or
  it refuses plainly and writes nothing. A browser draft becomes a chat only
  through it, at first Send; a child chat uses it with the parent's stored
  environment. A save never creates a chat (404) or clears a required item.
  Runs use the stored connection and model, never the page's. Tests:
  `newChatEnvironment`, `runStart`, `commands`, `chatOnServer`.
- **The app never clears or cuts a chat's history by itself.** Not on its own
  and not as a side effect of another action (starting a todo, opening a chat,
  restarting). To begin fresh, make a new chat. Only the compaction the user
  turns on may move a chat's history start (`contextStart`). Enforced by
  `src/__tests__/noContextClear.test.ts` ("nothing but compaction moves a
  chat's history start").
- **Every piece of a chat request belongs to exactly one context bucket**
  (system, tools, skills, conversation), decided where the piece is made, never
  guessed from text. A new kind of request text must name its bucket
  (`everyRequestPieceHasABucket`; guide, "What fills the context").
- **Tools serve the agent's workflow.** A tool takes simple arguments and returns
  something the model can act on. A failure says what to do next (see the
  missing-path error in `runTool`). Ask for approval only where the user is
  really deciding something.
- **Vendor-specific behaviour lives in that vendor's module, and shared code
  never guesses.** Anything only one vendor does (settings, headers, stream
  fields, signatures, what an error means) goes in that vendor's connector in
  `src/connections/`. Shared code (a wire, `src/api.ts`, the agent loop, the UI)
  asks the connector a question and uses the answer; it must not check a
  vendor's field itself, or work because another vendor leaves that field out.
  If shared code needs a vendor fact, add the question to the connector
  interface (every vendor answers, even "no") first. Decide this when
  planning. See "Vendors and wires".
- **Safety belongs to the environment, not the tools.** A sandbox, network rules
  and where secrets live stop damage whatever a tool does. A check inside a tool
  is a stand-in; when the environment takes over, the check goes. Today's
  stand-ins:
  - the path checks and access prompts in `server/disk.ts` and `server/write.ts`,
    including the `sessions/<id>/worktrees` exception;
  - the block on `settings.json`, `.keys` and the key file (`isSettingsFile`);
  - the home-folder rule in `create_worktree`, and the approval `remove_worktree` asks for;
  - the connection check in `server/lan.ts`: servers listen on every interface and
    close connections from other devices unless Settings → Phone allows it;
  - the host check in `inspect_page` (`server/inspect.ts`): localhost opens freely, any other host asks first;
  - the dangerous-commands list (`src/dangerousCommands.ts`, "Dangerous commands always ask" in the guide):
    a command matching an active entry always asks, whatever the approval setting, and only
    `enabled: false` read from settings skips it. Plain text matching; the real fix is sandboxing
    the stable servers.

  Don't add to this list without saying so here.
- **Looking at worktrees must stay cheap.** The work list and the per-chat
  worktree checks use only read-only, quiet, lock-free git calls. They refresh
  on the server's `work` event, with a slow (60 s) backup timer; never poll
  faster. A new git call per worktree needs the call-count test updated and a
  stated reason. Guards: `gitLoadGuards`, `gitCallCount`, `workRefreshGuards`,
  `worktreeStatusMoments`.

**This file is loaded into every chat by the app.** When a chat's working
directory has an `AGENTS.md`, its text goes into the model's system prompt whole
(`docs/guide.md`, "What the model is told"). Keep it short (under 20,000
characters), most important principles first. Loading is not enforcement, so
each principle also needs a test that fails when it is broken.

## What's on screen stays

While a reply runs, nothing the page has drawn is hidden, moved or folded away
afterward. The only thing that hides information is the **Show steps** toggle
(Settings → Chat). Miguel set this rule; don't change it unless he is
discussing it with you. In the guide's words (`docs/guide.md`, "Words used
here"):

- Each round's text before its tool calls streams into the chat and stays
  where it streamed.
- With Show steps on, a round's steps line appears under its text once its
  tool calls arrive (they arrive only when the round's stream ends), and stays.
  The final round's steps line appears above the answer when the reply ends.
  With Show steps off, no steps lines are drawn.
- The **live line** is a status line at the bottom: spinner, what the model is
  doing now, the time ("Running" and the call's title, or "Working…" with Show
  steps off; "Writing…" while text streams; "Thinking…" otherwise). It never
  repeats text already in the chat, holds nothing, doesn't open, and goes away
  when the reply ends. Never draw the history inside it.
- Don't guess what a streaming text is (the answer, or text before tool calls)
  by drawing something and then taking it back. If the page can't know yet,
  draw nothing new for it until it can.

## API keys

A saved key lives encrypted in `~/.llama-mui/.keys` (AES-256-GCM, `server/secrets.ts`)
and in the headers of requests to its own server, and nowhere else: not in
`settings.json` (`load()` moves older ones out), not in a response to the browser
(only `hasKey`), not in a prompt, tool result, log or `session.json`. The key that
unlocks `.keys` lives outside `~/.llama-mui`, in `~/.config/llama-mui/secret.key`
(or `LLAMA_MUI_SECRET_KEY`), so copying `~/.llama-mui` copies nothing usable.
Code that writes session data must never be handed a key; nothing scrubs for you.

## Session files

Two servers (dev and prod) can share `~/.llama-mui`. Every write of a session goes
through `lockSession` in `server/sessionFile.ts`, which holds
`~/.llama-mui/locks/session-<id>.lock` while it reads and writes
`session.json`. Don't write session files any other way. If you find a lock file
there, another process is updating that session: don't edit its `session.json`
by hand or with a script; wait a few seconds and look again. A lock clears
itself when its process is gone or after 30 seconds, so one still there after
a minute is a stuck process: tell Miguel, and don't delete it yourself.

## Other devices

The server has no login and its tools run commands, so another device must be
paired first (`server/phones.ts`). Gate one: `server/lan.ts` closes connections
from other devices unless Settings → Phone allows them. Gate two:
`server/plugin.ts` lets a request under `/api` in only from this computer
(loopback, no proxy header) or with a paired device's cookie; only
`POST /api/pair` is open. Keep routes under `/api` and never skip `isAllowed`.
Page code runs over plain `http` at a network address, so use no secure-context
feature without a fallback: `newId` (`src/uuid.ts`) not `crypto.randomUUID`,
`copyText` (`src/clipboard.ts`) not `navigator.clipboard`.

## Servers, ports and protocols

There are two ways to run the app, and each listens twice: https on every
interface, and plain http on this computer only.

| Run with | Server | https (all interfaces) | plain http (this computer only) |
|---|---|---|---|
| `npm run dev` | Vite (`vite.config.ts`, `/api` comes from `server/plugin.ts`) | 5175 (`HTTPS_PORT`) | 5174 (`HTTP_PORT`) |
| `npm run prod` | Node (`server/main.ts`, serves `dist`) | 5173 (`HTTPS_PORT`) | 5172 (`HTTP_PORT`) |
| restart manager (`server/manager/`, started by `npm run prod`) | none | none | 5170 (`MANAGER_PORT`) |

5172 and 5173 are called dev-stable: no auto reload, restarted only by
`POST /restart` on the manager. The manager never proxies traffic.
Never stop or restart the dev-stable servers (5170-5173) to test a change: run
a copy from a worktree on spare ports (for example `MANAGER_PORT=5160
HTTPS_PORT=5167 HTTP_PORT=5166 npm run prod`) and stop it when done.

- **https is HTTP/2, with HTTP/1.1 as the fallback** (`server/main.ts` uses
  `createSecureServer` with `allowHTTP1: true`; Vite does HTTP/2 itself). Plain
  http is HTTP/1.1 only. Only https gives a page a secure context (microphone,
  phones); plain http on the loopback lets `inspect_page` skip the self-signed
  certificate warning (`server/cert.ts`).
- **Don't assume HTTP/1.1 in server code.** An HTTP/2 request has no `Host`
  header (the address is `:authority`; `isCrossSite` in `server/plugin.ts`
  reads both) and may not carry a `Connection` header (`server/events.ts`
  leaves it out when `req.httpVersion` is `2.0`). Per-connection code must
  cover HTTP/2 sessions too (`guardNetwork`, `limits()`, `trackConnections`):
  an HTTP/2 socket can't be closed directly and the server has no
  `closeAllConnections`.
- **Strict dev ports and what the server log records:** `docs/guide.md`,
  "Servers, ports and protocols: details".
- **Check both protocols after a server change:**
  `curl -sk --http2 https://localhost:<port>/` and `--http1.1`, and plain
  `curl http://127.0.0.1:<port>/`, each should answer 200.

## Styling

- **Container and text sizes are rem, or relative** (text, icons, widths,
  heights, spacing), so the UI scales with the browser's font size. Use MUI's
  text styles (`body1`, `body2`, `caption`) and theme spacing (one unit is
  0.5rem), or `rem` / `em` / `%`. Chat and plan text is `body1`; don't size it.
- **Borders are px** (widths and radii); no need to ask.
- **Any other px: stop and ask Miguel first**, saying what it is and why rem
  won't do (an SVG attribute, a number-only library prop).
- **Approved exceptions:** coordinates inside the empty-chat drawings (their
  own units, scaling with the drawing; new drawings follow the same pattern)
  and MUI's breakpoints. Anything else is new, so ask.

## Layout and the phone keyboard

- **A screen with a message box uses the shared `ChatLayout`**, not its own boxes.
- **Size from the visible height it gives you** (`useVisibleHeight`): no `vh`,
  `dvh` or screen-height media queries (the full screen doesn't shrink when the
  phone keyboard opens).
- **Never position anything by a fraction of the chat area's height**; place it
  from the message box, using the layout's slots.
- **The layout's shared values live in the layout component only.**

## The audit log

- **Tools are logged by the framework** (`server/tools.ts` wraps every tool), so
  don't add a log line to a tool. A new tool that touches files, commands or the
  network should add an `audit` describer (plain facts: a path, a command, a host;
  never a diff, contents, a prompt or a key).
- **`server/io/` is the only place for raw exec, fetch and file writes.** To start
  a program, make a network request or change a file or folder, use the wrappers
  there (`exec.ts`, `fetch.ts`, `fs.ts`) and give every call a short constant
  `why`. They write the audit line; never log what the call carried. The guard
  test `server/__tests__/auditCoverage.test.ts` fails on a raw
  `node:child_process` import, a global `fetch` or a file-changing `node:fs`
  import outside `server/io/` and its short reasoned allowlist (the audit and log
  writers and the lock file). `docs/guide.md`, "The audit log".
- **The audit is write-only for the app. Recovery must never read it.** Deciding
  whether a run is live, settling a dead one, and the "files changed" list in the
  interrupted note all work from the run record in `session.json` (owner, check-in
  time, changed files) and nothing else. The audit may be pruned, is not written
  while auditing fails, and is not shared state between servers. Recovery code
  (`server/restart.ts`, `server/runRecord.ts`, `settleStale` in `server/runHub.ts`)
  must not import `server/audit.ts` or read `~/.llama-mui/audit`;
  `server/__tests__/recoveryNeverReadsAudit.test.ts` fails if it does. If recovery
  needs a fact, put it in the run record, written in its own call apart from the
  audit line.
- **To see everything for a chat, search for its id:**
  `grep <id> ~/.llama-mui/audit/*.log` (a thread's run id is `<chat>:<n>`, so
  it matches too).

## Vendors and wires

- **A vendor connector picks a wire.** The modules in `src/connections/` (one per
  vendor) hold what is vendor-specific: settings, validation, headers, retry
  count, how an error body is read. Each one says which wire to use for an API.
- **A wire builds the request and reads the stream.** The wire modules in
  `src/connections/wires/` (Messages, Completions) turn a chat into a request
  and the stream into common events: text, thinking, call, usage, error, stop.
  Each wire also has a pure line reader the server log uses, so the page and the
  server read a stream the same way. The log never holds reply text.
- **Deciding what a piece of the stream means is vendor-specific too.** Claude's
  thinking blocks, signatures and progress notes are read by Claude's connector;
  the shared Messages wire collects a block and asks the connector what it is.
  The same goes for the server log's line readers.
- **`src/api.ts` is the page's shared client**, not a vendor's: calls to the
  server and the shared types. It prepares a chat's request and hands it to the
  connector's wire; it holds no vendor-specific logic.
- **To add a vendor, write one connector module** and register it in the
  connection index; reuse an existing wire if the vendor speaks that protocol.
  Keep this code pure (no React, no I/O beyond the stream).

## Before designing a change

- **Asked why a chat, plan or card looks as it does? Run `npm run why -- <chat id or words> [--at HH:MM]` first**, before reading logs by hand; read its Missing section for what it couldn't find (`docs/guide.md`, "Finding out why a chat is in its state").
- Read the section of `docs/guide.md` for the area first, and search the code
  by the problem ("what already shrinks what is sent?"), not only by the words
  in the request: the code may name the same thing differently (what the UI
  calls compacting, `src/toolResults.ts` calls clearing and the cut).
- Before writing or planning, name which vendors the change touches and which
  module each piece goes in. If a plan step edits shared code to handle one
  vendor's quirk, stop and fix the plan first (see the vendor principle above).
- Say in your first message what already exists and how the change fits it;
  extend a rule of the same kind instead of adding a second one.

## Working here

- **Change code in a worktree, not in the main folder.** `main` is stable and
  its folder is what dev-stable builds from (a restart builds whatever files
  are there), so don't edit or commit there. Call `create_worktree` with base
  `main`, work and test in it (on spare ports), and merge into `main` only when
  the checks pass and the user asks.
- Check with `npx tsc --noEmit -p . && npx vitest run`.
- **The open chat's data lives only in the session store** (`src/sessionStore.ts`):
  draw from its subscription, read `store.get()` in code that runs across waits,
  change it with `store.update`. Don't keep a second copy in a ref
  (`src/__tests__/noSessionRefs.test.ts`; `docs/guide.md`, "How the page holds the open chat").
- Tests never touch the real `~/.llama-mui`: they point `os.homedir` at a temp
  folder before importing anything (see `server/__tests__/worktree.test.ts`).
- Don't open `~/.llama-mui/.keys` or `~/.config/llama-mui/secret.key`; they hold the API keys.
  Leave `settings.json` alone too: older versions kept the keys in it.
- Where data lives: `~/.llama-mui/settings.json` (and `.keys`), and for each session
  `~/.llama-mui/sessions/<id>/session.json` with its `worktrees/` beside it. The server's log is `~/.llama-mui/logs/server-<day>.log`
  (`server/log.ts`; `docs/guide.md`, "The server's log"): never put a key, header, prompt
  or reply in a line.
- Git commands that write (`commit`, `branch`, `reset`) are the user's to run in
  some setups; give the command as one line.
- A command you hand the user for their terminal must never wait for input:
  `--no-pager` right after `git` for `show`, `log` and `diff`, `-m` on every
  commit, no interactive flags (`-i`, `add -p`), and don't ask them to change
  their git config. Commands run through a tool have no terminal and never page.
