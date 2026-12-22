# wicho: notes for anyone changing it, agents included

A web UI for chatting with llama.cpp servers (and Anthropic's API) where the
model can use tools. `backend/` is a Vite plugin that serves `/api`; `frontend/`
is the React client; `shared/` is what both import, and it imports neither (a
test enforces it); `shared/harness/` is the turn loop and plan runner, with no
React in it; `shared/types/` holds the types the app and the harness share.
The README is the short front page, `docs/guide.md` has the details of how it
works, and this file says how to change it.

## Principles are the project's, not one person's

The rules here are **design principles of wicho itself**, not preferences of
whoever is chatting, and not "how this user likes to work". Don't treat them as
optional, don't wait to be reminded, and don't copy them into a personal rules
file (`~/.wicho/rules.md`) as if they belonged to one person. Personal rules say
how to talk and work with one user; principles say how the app must be built,
for every user and every model that changes it. They apply even when the
user's message doesn't mention them. If a user says "this is the core
principle", it belongs here, in the repo, where every model reads it.

Before changing anything, read this section and the principles below. Needing a
human to catch a violation is itself a failure of the principle.

## Principles

- **THE SERVER DECIDES WHAT A PLAN CARD CAN DO. THE PAGE ONLY DRAWS WHAT THE
  SERVER LISTS.** Only the server knows who owns a run, so only it can say which
  actions are safe; a human must never be the one who catches a wrong button.
  - **Start with nothing.** Until the server has answered, the card draws no
    buttons at all.
  - **Unknown is never "none".** Missing information removes actions; it never
    adds them.
  - **The page never works out an action itself** — not from local state. If a
    button is wrong, fix the server's list or what the server knows.
  - **A new button or state = a new entry in the server's list**, with a test
    showing it absent when the owner is another server or unknown.
  - **Stays current.** The server re-sends the list whenever the owner or the
    plan's state changes.
  - Where the rules live: `backend/sessions/allowedActions.ts`. The page may
    remove an action for a reason only it knows, never add one.
  Details: docs/guide.md, "Principles: full wording (from AGENTS.md)".
- **A plan never changes while it runs.** A plan step is not given
  `create_plan` (no tool definition, no text about it); a stray call is refused
  with an `Error:` (`PLAN_RUNNING_REFUSED`) and changes nothing. A plan changes
  only when the user talks to the model in the chat and presses Run, never by a
  step; a step that can't do its work says why and stops or asks the user. An
  underway plan outside a run still gets a proposal, answered only while the
  server's list has `answerProposal`. Enforced by
  `shared/harness/__tests__/planFrozenWhileRunning.test.ts`,
  `backend/__tests__/stepContext.test.ts` and
  `shared/harness/__tests__/runnerReply.test.ts`.
  Details: docs/guide.md, "Principles: full wording (from AGENTS.md)".
- **A model decides a plan step only through an answer tool's fields**
  (`report_step_check`, `report_step_verdict`, `ask_step_question`), offered
  only in the reply that needs it; never by words like DONE, MISSING, STEP DONE
  or QUESTION searched for in its text. Hiding old verdict lines from display
  is the one exception. Guard: `noTextVerdicts`.
- **A plan step is never skipped.** "it doesnt matter how a step is stopped or
  paused, we cant skip steps" (the user). A step that is stopped, paused,
  blocked, asks a question or ends without finishing is not done, and the run
  does not move to the next step, with step checks on or off. Guard:
  `shared/harness/__tests__/noSkippedSteps.test.ts`.
  Details: docs/guide.md, "Principles: full wording (from AGENTS.md)".
- **The session environment belongs to the server and never changes by itself.**
  The connection, model, folders, approvals and persona are constant once set;
  only an explicit user choice changes them. A page, a list, a default, a reload,
  a restart or an autosave never rewrites it.
  Details: docs/guide.md, "Principles: full wording (from AGENTS.md)".
- **A chat is created in one place: the server's create step
  (`POST /api/sessions`).** It needs a connection in Settings and a model, or it
  refuses plainly and writes nothing. A save never creates a chat (404) or
  clears a required item. Runs use the stored connection and model, never the
  page's. Tests: `newChatEnvironment`, `runStart`, `commands`, `chatOnServer`.
  Details: docs/guide.md, "Principles: full wording (from AGENTS.md)".
- **Every error banner says how it ends.** Transient ones recheck and clear
  themselves (on the tab returning or the network coming back) and have Try
  again; the others have Dismiss. The kind is set where the error is made, never
  guessed from its text. A banner with free text and no way out is a bug. Test:
  `errorBannersSayHowTheyEnd`.
  Details: docs/guide.md, "Error banners say how they end".
- **The app never clears or cuts a chat's history by itself** — not on its own
  and not as a side effect (starting a todo, opening a chat, restarting). To
  begin fresh, make a new chat. Only the compaction the user turns on may move
  a chat's history start (`contextStart`). Enforced by
  `frontend/__tests__/noContextClear.test.ts`.
- **Every piece of a chat request belongs to exactly one context bucket**
  (system, tools, skills, conversation), decided where the piece is made, never
  guessed from text. A new kind of request text must name its bucket
  (`everyRequestPieceHasABucket`).
  Details: docs/guide.md, "What fills the context".
- **Tools serve the agent's workflow.** Simple arguments, a result the model can
  act on, a failure that says what to do next (the missing-path error in
  `runTool`). Ask for approval only where the user is really deciding something.
- **The image store is the only door for a picture a tool produces.** A picture
  is saved through the store (`backend/tools/images.ts`) and handed on by its id;
  `read_image` reads an id and nothing else — a path-shaped id is refused, and a
  picture that must come from a path gets its own scoped tool, not a loosened
  reader. The group is **Images**, deliberately not Web. Enforced by
  `backend/__tests__/inspectSave.test.ts`.
  Details: docs/guide.md, "The image store and the Images group".
- **Vendor-specific behaviour lives in that vendor's module, and shared code
  never guesses.** Shared code asks the connector and uses the answer; it never
  checks a vendor's field itself.
  Details: docs/guide.md, "Vendors and wires (full wording)".
- **Safety belongs to the environment, not the tools.** A sandbox, network rules
  and where secrets live stop damage whatever a tool does; a check inside a tool
  is a stand-in that goes when the environment takes over. The stand-in list is
  in the guide; don't add to it without saying so here.
  Details: docs/guide.md, "Principles: full wording (from AGENTS.md)".
- **Looking at worktrees must stay cheap.** The work list and per-chat checks
  use only read-only, quiet, lock-free git calls, refreshing on the server's
  `work` event with a slow (60 s) backup timer; never poll faster. A new git
  call per worktree needs the call-count test updated and a stated reason.
  Guards: `gitLoadGuards`, `gitCallCount`, `workRefreshGuards`,
  `worktreeStatusMoments`.
- **Unit tests start no installed program and build no git repos.** App code
  reaches git only through `runGit` (`backend/io/git.ts`), a shell only through
  `backend/io/shell.ts`, Chrome only through `visitPage` (`backend/io/browser.ts`),
  any other program only through `backend/io/exec.ts`. Unit tests fake them all
  (`fakeGit`, `fakeShell`, `fakeBrowser` in `backend/__tests__/support/`) and
  trust the fake; an unfaked program is refused before it starts. Real-program
  checks are integration tests (`useRealGit`, `useRealShell`, `useRealBrowser`,
  `useRealPrograms`), run with `npm run test:integration` (30 s limit). Guards:
  `gitWrapperOnly`, `shellWrapperOnly`, `browserWrapperOnly`, `auditCoverage`,
  `unitTestsNoRealGit`, `noRealGit`, `noRealPrograms`.
  Details: docs/guide.md, "Tests and installed programs".

**This file is loaded into every chat by the app**, whole, into the system
prompt (docs/guide.md, "What the model is told"). Keep it under 20,000
characters, most important principles first. Loading is not enforcement: each
principle also needs a test that fails when it is broken.

## The harness

`shared/harness/` is the turn loop, plan runner and reply builder, as one
swappable folder. **Reach it only through `shared/harness/index.ts`**; never
import a deeper file from outside. It imports nothing from `frontend/`,
`backend/` or the rest of `shared/` except `shared/types/`. What only the app can
do (ask the model, run a tool, make an id) comes in as one plain object, the
`Host` (`shared/harness/host.ts`), built by the server in
`backend/sessions/harnessHost.ts`. Enforced by
`shared/__tests__/harnessBoundary.test.ts`.
Details: docs/guide.md, "The harness".

## What's on screen stays

A regular chat, round by round with diagrams and exact screen text: `docs/chat.md`.

While a reply runs, nothing the page has drawn is hidden, moved or folded away
afterward. The only thing that hides information is the **Show steps** toggle
(Settings → Chat). The user set this rule; don't change it unless they are
discussing it with you. In the guide's words (docs/guide.md, "Words used here"):

- Each round's text before its tool calls streams into the chat and stays where
  it streamed.
- With Show steps on, a round's steps line appears under its text once its tool
  calls arrive, and stays; the final round's appears above the answer when the
  reply ends. With Show steps off, none are drawn.
- The **live line** is a status line at the bottom: spinner plus what the model
  is doing now ("Running" and the call's title, or "Working…" with Show steps
  off; "Model is replying…" while text streams; "Verifying response…" while a
  verification runs; otherwise the latest thinking line, or "Thinking…" before
  any). It never repeats chat text, goes away when the reply ends, and holds no
  history: never put large content in it that would vanish. What it may do with
  its own status text is documented in its component.
- Don't guess what a streaming text is by drawing something and then taking it
  back. If the page can't know yet, draw nothing new until it can.

## API keys

A saved key lives encrypted in `~/.wicho/.keys` and in request headers to its
own server, and nowhere else: not in `settings.json`, a browser response (only
`hasKey`), a prompt, tool result, log or `session.json`. Wire recordings
(Settings → Dev) keep only headers on their fixed allow-list; every other
header is dropped and counted, so a key never lands on disk there. Code that
writes session data must never be handed a key; nothing scrubs for you.
Details: docs/guide.md, "API keys (full wording)".

## Session files

Every write of a session goes through `lockSession` in
`backend/sessions/sessionFile.ts`; don't write session files any other way. If
you find a lock file in `~/.wicho/locks`, wait and look again; never edit that
`session.json` by hand or delete a lock yourself.
Details: docs/guide.md, "Session files (full wording)".

## Other devices

The server has no login, so another device must be paired first. Keep routes
under `/api` and never skip `isAllowed`. Page code runs over plain `http` at a
network address: use `newId` (`shared/lib/uuid.ts`) not `crypto.randomUUID`, and
`copyText` (`frontend/lib/clipboard.ts`) not `navigator.clipboard`.
Details: docs/guide.md, "Other devices (full wording)".

## Servers, ports and protocols

Two ways to run the app, each listening twice: https on every interface, plain
http on this computer only.

| Run with | Server | https (all interfaces) | plain http (this computer only) |
|---|---|---|---|
| `npm run dev` | Vite (`vite.config.ts`, `/api` from `backend/api/plugin.ts`) | 5175 (`HTTPS_PORT`) | 5174 (`HTTP_PORT`) |
| `npm run prod` | Node (`backend/api/main.ts`, serves `genfiles/dist`) | 5173 (`HTTPS_PORT`) | 5172 (`HTTP_PORT`) |
| restart manager (`backend/manager/`, started by `npm run prod`) | none | none | 5170 (`MANAGER_PORT`) |

5172 and 5173 are called dev-stable: no auto reload, restarted only by
`POST /restart` on the manager, which never proxies traffic.
**Never stop or restart the dev-stable servers (5170-5173)** — not to test, not
to make a change live, never on a model's own initiative. Restarting is the
user's call: say a restart is needed, don't do it. To test, run a copy from a
worktree on spare ports (for example `MANAGER_PORT=5160 HTTPS_PORT=5167
HTTP_PORT=5166 npm run prod`) and stop it when done.
- **Don't assume HTTP/1.1 in server code.** https is HTTP/2 with HTTP/1.1 as
  the fallback; an HTTP/2 request has no `Host` header and an HTTP/2 socket
  can't be closed directly.
- **Check both protocols after a server change:**
  `curl -sk --http2 https://localhost:<port>/`, the same with `--http1.1`, and
  plain `curl http://127.0.0.1:<port>/`, each 200.

Details: docs/guide.md, "Servers, ports and protocols (full wording)".

## Styling

- **A look that already exists is drawn with the shared component, never
  re-drawn** (which component for which look: "Layout and the phone keyboard"
  below). Restyling a control to fix its row breaks the app's look and feel:
  fix the shared component or the row, never the control.
- **Banner buttons go in `NoticeAlert`'s `actions` row at the bottom**, never
  in MUI Alert's `action` slot. Enforced by
  `frontend/__tests__/noAlertActionProp.test.ts`.
- **Container and text sizes are rem, or relative**, never px: MUI text styles
  and theme spacing, or `rem` / `em` / `%`. Chat and plan text is `body1`.
- **Borders are px**; no need to ask.
- **Any other px: stop and ask the user first**, saying what it is and why rem
  won't do. Approved exceptions: the empty-chat drawings' coordinates and MUI's
  breakpoints.
- **Card text uses the text roles** (`frontend/components/shared/TextRoles.tsx`),
  never a hand-picked font, size or `color="text.secondary"` (guide, "Text
  roles: which one when"; test `handPickedText`).

Details: docs/guide.md, "Styling (full wording)".

## Layout and the phone keyboard

- **A screen with a message box uses the shared `ChatLayout`**, not its own
  boxes. A settings option is `SettingsOption`; see the guide for the rest.
- **Size from `useVisibleHeight`**: no `vh`, `dvh` or screen-height media
  queries.
- **Never position anything by a fraction of the chat area's height**; use the
  message box and the layout's slots. The layout's shared values live in the
  layout component only.

Details: docs/guide.md, "Layout and the phone keyboard (full wording)".

## The audit log

- **Tools are logged by the framework**; don't add a log line to a tool. A new
  tool touching files, commands or the network adds an `audit` describer.
- **`backend/io/` is the only place for raw exec, fetch and file writes**, each
  with a short constant `why`; never log what the call carried. Enforced by
  `backend/__tests__/auditCoverage.test.ts`.
- **The audit is write-only for the app. Recovery must never read it**: recovery
  works from the run record in `session.json` and must not import
  `backend/platform/audit.ts` or read `~/.wicho/audit`
  (`backend/__tests__/recoveryNeverReadsAudit.test.ts`).
- **To see everything for a chat:** `grep <id> ~/.wicho/audit/*.log`.

Details: docs/guide.md, "The audit log (full wording)".

## Vendors and wires

- **A vendor connector picks a wire.** Vendor-specific things (settings,
  headers, errors, stream meaning) live in `shared/connections/`, one module
  per vendor.
- **A wire builds the request and reads the stream** (`shared/connections/wires/`).
- **`shared/api.ts` is the page's shared client**, not a vendor's: no
  vendor-specific logic in it.
- **To add a vendor, write one connector module** and register it in the
  connection index; reuse an existing wire if the vendor speaks that protocol.

Details: docs/guide.md, "Vendors and wires (full wording)".

## Before designing a change

- **Asked why a chat, plan or card looks as it does? Run `npm run why -- <chat
  id or words> [--at HH:MM]` first**, before reading logs by hand.
- Read the area's section of `docs/guide.md` first; search the code by the
  problem, not only by the words in the request.
- Name which vendors the change touches and which module each piece goes in.
- Say in your first message what already exists and how the change fits it.

Details: docs/guide.md, "Before designing a change (full wording)".

## Working here

- **Change code in a worktree, not in the main folder.** Call `create_worktree`
  with base `main`, work and test there, and merge into `main` only when the
  checks pass and the user asks.
- **Squash when merging into `main`; never a merge commit** (`git merge
  --squash <branch>`, then one commit), so the history stays linear.
- Check with `npx tsc --noEmit -p . && npx vitest run && npm run test:integration`.
- **After each edit, run `npm run test:affected`**: the unit tests whose files
  changed since they last ran, plus the guard tests that read files as text
  (listed in `scripts/guardTests.ts`; `guardTestsListed` fails if one is
  missing). Run the full check once before finishing or merging.
- **A git hook runs `npm run check` before any commit on `main` and any push**
  (`.githooks/`, switched on by `npm run hooks:install`, also run by `npm
  install`). A failing check refuses the commit. Only git's own `--no-verify`
  skips it, and a model must never use it.
- **Restart or only rebuild?** The server reads the built page from
  `genfiles/dist` on every request but loads its own code once at start. A change
  **only inside `frontend/`** needs just `npm run build:frontend` in the project
  folder, then a page reload; no restart, runs in progress not interrupted. A
  change in `backend/`, `shared/` (including `shared/harness/`) or the
  dependencies needs the full restart through the manager (the
  `restart_wicho` tool, never curl; skill `restart-server`) — and that restart
  follows the rule in "Servers, ports and protocols": the user's call, never
  the model's. If unsure, rebuild and say a
  restart is needed.
- **Dev-only tools live in `dev/tools/` and must never be shipped**; they load
  through the extra tool sources list (`backend/tools/toolSources.ts`).
- **The open chat's data lives only in the session store**
  (`frontend/state/sessionStore.ts`); don't keep a second copy in a ref
  (`frontend/__tests__/noSessionRefs.test.ts`).
- Tests never touch the real `~/.wicho`: the test runner starts every run in a
  temporary home (`backend/__tests__/support/globalSetup.ts`) and fails the run
  if the real settings or keys files change. A new test needs no special setup
  but must not bypass it (`backend/__tests__/integration/worktree.test.ts`).
- Don't open `~/.wicho/.keys` or `~/.config/wicho/secret.key`; leave
  `settings.json` alone too.
- Git write commands (`commit`, `branch`, `reset`) run in this project's
  setups: run them yourself with `-m`, never hand the user a command to run.
  Only if a project's own notes say otherwise, give the command as one line.
- A command you hand the user must never wait for input: `--no-pager` right
  after `git` for `show`, `log` and `diff`, `-m` on every commit, no interactive
  flags (`-i`, `add -p`), and don't ask them to change their git config.

Details: docs/guide.md, "Working here (full wording)".