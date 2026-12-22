# wicho: the full guide

How wicho works, in detail. The [README](../README.md) is the short version,
and [AGENTS.md](../AGENTS.md) is for changing the code. What happens in a
regular chat (rounds, thinking, steps and the live line), with diagrams and a
real example, is in [A regular chat, from the inside](chat.md).

## Where things live

The code is in three top-level folders, and one rule says who may import whom:

- `frontend/` may import `shared/`, never `backend/`.
- `backend/` may import `shared/`, never `frontend/`.
- `shared/` imports neither.

`shared/__tests__/layerImports.test.ts` fails when an import breaks the rule.
Code that both sides need goes in `shared/`; if a page file needs a piece of
server code, move that piece to `shared/` (as was done for `shared/sessions/sessionPatch.ts`
and `shared/prompt/projectNote.ts`).

Server code (`backend/`), by what it is for:

- `backend/api/`: the `/api` plugin, the plain Node entry point, http helpers,
  the events stream and the route files.
- `backend/sessions/`: chats on disk and in memory, the session lock, runs and
  their records, the runners, and the list of allowed plan-card actions.
- `backend/tools/`: the tools the model can call and what they share (reads,
  writes, web, terminal, images, inspect).
- `backend/models/`: connectors to model servers, model management, context
  counting and speech-to-text.
- `backend/work/`: worktrees, threads, todos and the work list.
- `backend/prompt/`: personas, skills, rules, project instructions and the
  compaction instruction.
- `backend/platform/`: certificates, LAN and origin checks, secrets, the data
  folder, file locks, the audit and other logs, and restart.
- `backend/io/`, `backend/manager/`, `backend/why/`: the only place for raw exec,
  fetch and file writes; the restart manager; the "why is it so" tool.

Page code (`frontend/`):

- `frontend/components/`: React pieces, in folders `settings`, `emptyChat`, `chat`,
  `plan`, `work`, `models`, and `shared` for general ones.
- `frontend/hooks/` (`use*`), `frontend/state/` (session and run logic, including the
  session store), `frontend/scroll/` (pinning and scrolling), `frontend/lib/` (small
  helpers), `frontend/models/` (model lists as the page shows them).

Code both sides use (`shared/`):

- `shared/harness/` (the turn loop and plan runner, no React) and
  `shared/connections/` (one module per vendor).
- `shared/types/` (the types the app and the harness share), `shared/api.ts` (the page's shared client), `shared/state/` (pure rules such as
  the session defaults, the queue and the session route), `shared/lib/`, `shared/models/`,
  `shared/scroll/`, `shared/prompt/` and `shared/sessions/`.

Other top-level folders:

- `content/prompts/` and `content/personas/`: text the app loads and sends.
- `docs/` (this guide), `docs/bench/` (the kept bench summaries) and `scripts/`.
- `dev/tools/`: the repo-only tools folder (the restart tool), loaded through
  [Extra tool sources](#extra-tool-sources). Never shipped.
- `genfiles/`: **every artifact the server uses**, such as the built page in
  `genfiles/dist/`. Generated, not committed.
- `tmp/`: every other generated file, such as bench runs
  (`tmp/bench-results/`) and the TypeScript build cache. Generated, not
  committed.

## The harness

The harness is the part that runs a conversation: the turn loop, the plan
runner, the reply builder and the rules that belong to them (compaction, clearing
old tool results, context buckets, reply notes, run end, plan threads). It lives
in `shared/harness/` and has no React.

- **One door.** Everything outside imports from `shared/harness/index.ts` only.
  The index lists what the app uses; a deeper file is private.
- **Nothing in, except a host.** The harness imports nothing from `frontend/`,
  `backend/` or the rest of `shared/`, apart from the shared types in
  `shared/types/`. What it needs from the app is the `Host` object
  (`shared/harness/host.ts`): ask the model, run a tool, run the check command,
  list models, make an id, build a nested session, freeze the persona, ask the
  connection which form earlier thinking goes back in (`thinkingBack`). Saving
  messages and reporting progress are callbacks the runner is handed. The
  server's host is made in `backend/sessions/harnessHost.ts` and passed in by
  `backend/sessions/runners.ts`, `backend/sessions/aside.ts`,
  `backend/sessions/runStart.ts`, `backend/work/threads.ts` and
  `backend/models/contextCount.ts`.
- **Checked by a test.** `shared/__tests__/harnessBoundary.test.ts` fails if a
  harness file imports outside the folder and `shared/types/`, or if a file outside
  imports a harness file other than the index.
- **Swapping one in.** A second harness is a folder with the same index shape that
  takes the same `Host`; the app would import it in place of this one. Choosing
  between harnesses (a registry and a per-chat setting) and running one in its own
  process are later layers and don't exist yet.

## Names kept from before the rename

The app used to be called Tapirino, and before that llama-mui. Its name is now
wicho (lowercase), and the repo is called wicho-harness. The data it keeps was
moved to match:

- the data folder is `~/.wicho` (chats, settings, keys file, rules, skills,
  logs, audit);
- the folder that holds the key unlocking the saved API keys is
  `~/.config/wicho` (`AppData\Roaming\wicho` on Windows);
- the browser storage keys start with `wicho:`.

The folder names are written once, in `shared/lib/dataNames.ts` (no node imports, so
the page can use it too). Server code asks `backend/platform/dataDir.ts` for the paths,
and a test fails if a name is written out anywhere else.

**Transition note.** The first time a server starts after the rename, it moves
`~/.llama-mui` to `~/.wicho` and `~/.config/llama-mui` to `~/.config/wicho`,
and leaves a symlink at each old name so anything still using the old path
keeps working (`backend/platform/dataDir.ts`). It only renames: it never copies or
deletes data. If the old name is already a link, or both folders exist, it
moves nothing and prints one line saying so. The page does the same once for
its saved choices, moving each `llama-mui:` browser storage key to `wicho:`.
The symlinks are only for the transition; use the new paths.

One name was not changed: the environment variables still start with
`LLAMA_MUI_` (`LLAMA_MUI_HOME`, `LLAMA_MUI_CHROME`, `LLAMA_MUI_SECRET_KEY`,
`LLAMA_MUI_PERSONAS_DIR`, `LLAMA_MUI_SKILLS_DIR`), so existing setups that set
them keep working.

## Settings

Settings are saved in `~/.wicho/settings.json`, outside the project and
readable only by you (older versions kept `settings.json` in the project
folder; it's moved on first start). The servers' API keys are not in that file:
they are encrypted (AES-256-GCM) in `~/.wicho/.keys`, and the random key
that unlocks them is in `~/.config/wicho/secret.key` (under
`AppData\Roaming\wicho` on Windows), outside `~/.wicho`, so copying or
backing up `~/.wicho` doesn't copy usable keys. On a server or in a
container, set `LLAMA_MUI_SECRET_KEY` (32 random bytes, base64) instead of the
file. Like `ssh` with a private key, wicho refuses a `secret.key` that other
users can read and tells you the `chmod 600` to run. If the unlocking key is
lost, Settings asks for the keys again; keys from an older `settings.json` are
moved into `.keys` and checked on the first start. This doesn't stop a program
running as you that can read both places.

The `/api` is served by `backend/api/plugin.ts`, a Vite plugin that runs under
`npm run dev` (Vite: https on port 5175 and the same app as plain http on 5174,
this computer only; `HTTPS_PORT` and `HTTP_PORT` change them), and by `backend/api/main.ts`, a plain Node server
that serves the built `genfiles/dist/` and mounts the same handler. `npm run prod`
builds the client and starts it over https on port 5173;
the same server also answers plain http on 5172 (`HTTP_PORT`), on this computer
only. Only https gives a page
the microphone; only plain http opens in `inspect_page` without a certificate
warning. An edit to the
source never restarts it, which is why day-to-day use is there and dev is on
its own port. Set `HTTPS_PORT` or `HTTP_PORT` to change the ports. Ctrl+C stops
accepting requests, gives open ones 5 seconds, then exits (a second Ctrl+C
exits at once). Both servers use the same `~/.wicho`, but a run lives in the
memory of the process that started it, so don't open and run the same chat in
both at once. A run records which process owns it, and a server starting up
leaves the runs of another live process alone instead of marking them
interrupted. The handler refuses requests from other websites
(by their `Origin` and `Sec-Fetch-Site` headers): any page open in your browser
can send requests to localhost, and without that check one could run the
model's tools, commands included, on its own.

**Using it from your phone.** By default only this computer can connect. The
servers do listen on every network interface, but a connection from any other
device is closed the moment it arrives (`backend/platform/lan.ts`) until you turn on
**Let other devices connect** in **Settings → Pairing**; the choice is
saved, and turning it off closes the connections from other devices that are
open (replies and runs that are going aren't touched). Nothing on the network is
let in until it is paired. The usual way starts on the new device: open
wicho on it (over https), and since it isn't signed in it shows a pairing
page with a QR code and the line "Scan this with a device already signed in to
wicho". Scan it with the camera of a device that already has a session (the
computer's browser, say): that device opens a confirm page, and the scan
approves the new device (the scanning device's own sign-in doesn't change).
The page the new device shows waits for the approval, then claims its cookie,
which lasts a year, and reloads into the app. The QR holds only the pending
code's id, which is not a secret: what authorizes the scan is the scanning
device's own cookie (or being this computer), and what lets the new device
claim the cookie is a secret it got when it made the code, which never leaves
that device. The code is good once, for five minutes — when it expires, the page offers a
**New code** button. The same page also offers a short code to type instead:
the computer's **Settings → Pairing → Show pairing** makes one and
shows it there with a QR and the address to open, and the new device's page
shows the typed-code field below its QR. Either way the new device is signed
in with a cookie that lasts a year.
Requests from this computer itself need nothing, as before; any other device's
`/api` request is refused (401) without that cookie, and only this computer can
make pairings or manage devices (a paired device can't pair more devices).
Paired devices are listed in the same place with a button to sign each one out.
Only a hash of each device's cookie is saved, in `~/.wicho/devices.json`;
the QR's long token is kept in memory and goes after the `#` of the address, so
it isn't sent to the server in a request line or logged. The pending code the
new device shows in its QR is kept in memory too, with only a hash of its
secret. Making one, checking its status and claiming the cookie are open routes
that don't need a cookie: the id isn't a secret, and the claim works only after
the scan and only with the secret. Things to know:

- **Use https (port 5173, or 5175 in dev).** The certificate is self-signed, so
  the phone's browser warns once. Over plain `http` someone on the same network
  could see the cookie, so use a network you trust (your home one), not a shared
  Wi-Fi. For anywhere else, put it behind HTTPS (Tailscale's `serve`, say): requests that
  arrive through a proxy on this computer say who they were forwarded for and
  are treated as another device, not as this computer, so they need pairing
  too.
- **Same network.** The pairing holds this computer's address on the network
  (Settings asks which one if there are several). If the router gives it a new
  address, make a new pairing; a device paired under the old address pairs
  again. Guest networks that stop devices reaching each other won't work.
- **The page works over `http`.** Browsers hide `crypto.randomUUID` and the
  clipboard from pages that aren't `https` or `localhost`, so ids come from
  `shared/lib/uuid.ts` and Copy from `frontend/lib/clipboard.ts`, which have fallbacks.
- Choosing a folder opens the system dialog on the computer, not the phone.

**Connectors** are the model servers chat talks to. Each has a **provider**,
chosen when it's added, which decides its client, how its key is sent, and
what else it offers:

- **llama.cpp server**: a URL, an optional API key, a name, and the **Chat
  API** chat speaks to it. It also has llama.cpp's own API beyond chat: the
  **Models** page manages its models (`backend/models/modelAdmin.ts`). llama.cpp
  serves two chat APIs:
  - **Anthropic Messages** (`/v1/messages`), the default, through Anthropic's
    SDK (`@anthropic-ai/sdk`).
  - **OpenAI Chat Completions** (`/v1/chat/completions`), through OpenAI's
    SDK (`openai`). It also shows llama.cpp's own generation speed (from its
    `timings`), which the Messages API doesn't report.

  The key is the llama server's own (`--api-key`), sent as a bearer token with
  either API. Either way thinking is turned off with `chat_template_kwargs`:
  llama.cpp ignores the Messages API's `thinking: {type: "disabled"}`. And
  notes and chat updates go as text in the user's message: llama.cpp ignores
  `system` messages in the middle of the conversation.
- **Anthropic API** (`https://api.anthropic.com`): a key (required) and a
  name. Its models are the Claude models the key can use, listed on the
  **Models** page and picked in chat; there's nothing to download or load. The
  key goes as `x-api-key`. Claude has no thinking-level dropdown: every request asks it
  to think (`thinking: {type: "adaptive", display: "summarized"}`), the first
  one and every tool round, in chat, plan steps, step checks, messages
  answered while a plan runs and the background calls (naming a chat, a
  thread's report), and its summary
  shows in the Reasoning bar. Without thinking, Claude tends to write its
  reasoning into the reply, and once that is quoted back in a chat Anthropic
  refuses later requests (`reasoning_extraction`). How much it thinks is the
  model's **Effort** (Settings → Models), sent as `output_config: {effort}`;
  on **Default** nothing is sent and the model's own default applies. What a
  model takes comes from its own capabilities, which Anthropic's Models API
  gives (`GET /v1/models/<id>`, through the connector's proxy; the model list
  carries them too). The app asks once per connection and model and keeps the
  answer in memory. A model that can't think adaptively (Haiku 4.5, Sonnet
  4.5) gets no `thinking` field and runs without thinking; a model that takes
  no effort (Haiku 4.5) has no Effort picker and is sent none, and the others
  list only the levels they support (each level has its own flag). If the
  capabilities can't be read, a request carries neither field, so it can't be
  refused for one. Each request asks for prompt caching, since a tool loop resends the
  whole conversation every round. A reply Claude declines (`refusal`) ends with
  a message saying so. It costs money per token, and the chat goes to Anthropic.

What earlier thinking goes back in is the connection's decision, answered by
`thinkingBack` (`types.ts`) and formatted by the wire, never decided in shared
code. Claude: a reply with signed thinking keeps its content blocks exactly as
returned and is sent back as they were — Claude takes back its thinking only
unchanged, and only signed. llama.cpp: whenever the template keeps thinking
(there is no setting), a reply's saved reasoning goes back as a thinking block on the
Messages style (empty signature, which llama.cpp accepts) or as
`reasoning_content` on the OpenAI style; which replies keep theirs is the same
size budget as old tool results, and one left out leaves a note naming a
read-back tool. Details in "Llama options" → "Sending thinking back".

`streamChat` in `shared/api.ts` picks the API by the connector, and the options
by its provider; `toMessages` and `toWire` turn the chat into each API's
shape, so everything that calls `streamChat` (`shared/harness/agent.ts`,
`shared/harness/plan.ts`, `shared/harness/sessionNaming.ts`) works the same with any.

Connectors are configuration only: **Settings → Connectors** adds, edits and
deletes them, and nothing there is "selected" or "active". Adding or editing
one doesn't switch anything. Each chat picks its own connection with the
**Connection** drop-down at the top of the chat (next to **Model**), and the
**Models** page has its own **Connection** drop-down for the server whose
models it shows. A new chat starts on the last-used connection (the last one
picked in a chat or on the Models page, else the first in the list). Nested
chats and plan threads start on their parent's connection.

**One create step.** A chat exists on the server only after the create step,
`POST /api/sessions` (`backend/sessions/sessions.ts`, checked by the create check in
`backend/sessions/sessionEnvironment.ts`). It needs a connection that is in Settings and
a model; without them it answers 400 with a plain message and writes nothing.
Until then a new chat is a draft kept only in the browser and never saved; at
its first Send the page calls the create step with the connection, model,
folder, attachments and persona chosen on the draft, and sends nothing if it
is refused (`frontend/state/chatOnServer.ts`). A plan moved into a thread creates its
child chat through the same check, with the parent's stored connection, model,
folders and persona; a parent with no model or connection gets a 409 and no
child (`backend/sessions/runStart.ts`). A save (`PUT /api/sessions/<id>`) never creates a
chat: an unknown chat answers 404 and nothing is written, so a chat deleted
while open becomes a draft again instead of coming back without a model. A
save that sets the connection or model to null or empty text is refused with
400, and a save always keeps the stored environment. Every run (replies, plan
steps, threads, queued messages) uses the chat's stored connection and model,
not what the page sends; a chat without them is refused with 409 and nothing
is sent upstream. Tests: `backend/__tests__/newChatEnvironment.test.ts`,
`runStart.test.ts`, `commands.test.ts`, `frontend/__tests__/chatOnServer.test.ts`.

Each of these refusals (the create 400, the save 400, the thread and run
409s) also says which fields are wrong, so the page can point at them. The
body is `{ error, reason, fields }`: `error` is still one plain sentence, and
`fields` is a list of `{ field, problem, message }`. The fields named today
are `connectorId` and `model`; the problems are `missing` (not set) and
`unknown` (a connection that isn't in Settings). Connection and model are
checked apart, so a create with neither gets two entries. The page reads the
list with `fieldProblemsOf` (`shared/api.ts`), keeps the last refusal's list for
the open chat (`frontend/lib/fieldMarks.ts`) and marks the **Connection** or **Model**
picker in the error colour with the entry's message; choosing a value, opening
another chat or a successful Send clears the mark. A field or problem name
the page doesn't know is kept but marks nothing, so a later check (a folder
or persona, say) can add names without breaking older pages. Tests:
`frontend/__tests__/fieldMarks.test.ts` and the ones above.

The plugin proxies
chat requests at `/api/c/<id>/v1/...` to that chat's server with its key, so
keys never reach the browser (the SDK in the browser has a placeholder the
proxy replaces).

**Tools** are things the model can do while answering, grouped by what they
reach and switched on or off one by one (`backend/tools/tools.ts`), in **Settings →
Tools**. The model can use every tool that's on. **Use tools** at the top of
that page turns the whole set off or on: off, chat runs without tools and the
page dims the list, but each tool's own choice is kept for when it goes back on
(saved as `toolsEnabled` in `settings.json`). There is no switch for this in
chat. Tool calls and their
results show in the reply.

**Models** lets you manage the models on the selected llama server. It shows
the models in the server's cache with their status (loaded/unloaded), and you
can load, unload, or delete them. It also lets you search Hugging Face for GGUF
models and download them directly to the server.

The **Plan** group (`backend/tools/plan.ts`) has `create_plan`, which the model
calls (with no arguments) to make a plan for a task that changes files. Inside
that call the app asks for a handoff summary, then for the steps, answered
with `write_plan_steps`, a tool offered only in that turn. Chat runs those
steps one at a time and checks each one; see [How plans work](#how-plans-work).

The **Todos** group (`backend/work/todos.ts`) is for things you want to come back
to ("I'm thinking about changing X, can we add a todo for it?"), which are not
plans: no order, no run. `add_todo` saves a one-line summary the model writes,
a description in your words, and the model's own notes on the conversation so
far (`context`, written in the same call, so a thread started later has it), `list_todos` answers "what's on my list?", and
`complete_todo` marks one done. Todos are saved in the session's `session.json`
(`todos`), so copying that file carries them; chat applies each call to the
session, as it does for `create_plan`, since the server never writes that file.

A todo's notes use the same headings as a plan's handoff summary (see "The
handoff summary" under [How plans work](#how-plans-work)): **What I explicitly
agreed to**, **Proposed by you, not confirmed by me**, **Where my words and
your restatements differ**, **What I rejected**, **Where we are** and **Exact
details**, with any heading that has nothing under it left out. **Goal** is
the one heading left out, because the summary and the description already say
what the todo is for. The notes cover only that one todo, not the whole
conversation, and are still written in the one `add_todo` call: there is no
separate summary turn as a plan has, since a todo is a quick note taken in the
middle of other work. Your own words stay in the description; the headings go
only in the notes. The heading names live in one list, `TODO_NOTE_HEADINGS` in
`backend/work/todos.ts`, which the chat instructions, the plan-step
instructions and the `context` field's description all use;
`backend/__tests__/todoHeadingsMatchHandoff.test.ts` fails if they drift from
the bold headings in `content/prompts/plan-handoff-instructions.md` (Goal
being the one allowed difference). Notes are limited to about 350 words
(`MAX_CONTEXT_WORDS`) and 2,400 characters (`MAX_CONTEXT_CHARS`, raised from
1,500 so six short headings fit); a longer one is refused with a message
naming the same limit, and the model calls again. Running a todo as a
checklist when it is started is a separate follow-up, not changed by the
headings.

In the **My Todos** list on the new-chat page, each row has plain text (tapping it
does nothing), then **Start**, an open-chat icon, **Done** and **Remove**. A todo starts only from the **Start** button. **Done** is a state change: the todo
stays in its chat's file with status `done` and drops off the list (the same as
the model's `complete_todo`). **Remove** deletes the todo from its chat. Both go
through one server route (`POST /api/sessions/<id>/todos/<todoId>`, logic in
`backend/work/todoEdit.ts`) that locks the session file, changes only that todo and
answers with the chat's open todos; the page redraws from that answer, never
from a local edit. After Remove, a "Removed: …" message with **Undo** shows for
about six seconds; Undo sends `restore`, which puts the todo back at its old
place and is refused if a todo with that id already exists. The model's tools
are unchanged: it can add, list and complete todos, but not remove them.

The **Ideas and action items** group (`backend/tools/replyNotes.ts`) lets the model
hand over short notes instead of writing them at the end of its reply text.
The kinds of note live in one small table (`shared/harness/replyNoteKinds.ts`, plain
data that the server and chat both read). Each row has an id, the tool name,
a one-sentence description of when to use it, any extra argument, the label on
its box and a limit per reply. There are two rows today. `add_idea` is a
suggestion you didn't ask for, only when it's worth your time, at most two per
reply. `add_action_item` is something left only for you to do; its `can_do`
flag says whether the model could do it itself with your approval. Each is one
plain sentence (a blank or over-400-character one is refused with a message
saying what to fix) and the tool answers "Shown to the user." The tool specs,
their help text in Settings → Tools and that answer all come from the table.
Like `create_plan` and `add_todo`, the server only checks the call; chat
records it on the assistant message as one list, `notes` (each with its kind,
its text and, for an action, `canDo`), so notes are saved with the session and
are not parsed out of the reply text. The
history the model sees keeps the call and its answer ("Shown to the user."),
not the `notes` list, so on the next turn the model can still see what it
showed and "yes, go ahead" has something to refer to. A round with one of these
calls ends the turn, as a saved plan does, so the model doesn't add a second
reply that repeats it; this holds whether or not the plan tool is offered, and
the one exception is a step of a running plan: a note never ends a step, the
step must end with a written reply. In a step, notes (and any add_todo call,
which is held as an idea instead of being saved) are kept on the step's
message with context (step number and text, files changed so far), drawn
nowhere mid-run, and reported together in one closing message after the whole
plan run ends (ideas capped at 5), also passed to the thread's end report. If a
step's round after a note ends with no text and no tool call, it is asked
again once like any such round ("When a round ends on reasoning alone"
below). Other calls in the same round still run and their
results are saved, but the model only sees them on your next message, so it is
told to call a note tool only once it has what it needs from other tools. The
repeat guard doesn't count notes as repeats of other calls.

Under a finished reply, chat draws each note from its row in the table: an
idea in a quiet outlined box with a lightbulb and the label "Idea", an action
item in a stronger box (warning-coloured bar on the left, light tint, bold
label, regular-weight text) labelled "Your action". Ideas come first, then actions, each kind up to
its limit. An action with `canDo` also has a **Do it** button under the text that sends "Yes,
go ahead with this: <the item's text>" as your next message; it is disabled while a reply is streaming.
An idea box has two buttons of its own under the text, which the table offers per kind (an
`offers` list on the row, set on the idea kind only, so a new kind can opt in
without new drawing code). **Add to todos** saves the idea to the chat's todo
list with no model call: the title is the idea's first sentence cut to 80
characters at a word boundary, the description is the full idea text, and the
context is empty. Once an open todo with that same description exists, the
button reads "Added" and is disabled; this is worked out from the todos each
time, not stored, so completing the todo (it's no longer open) offers the
button again. **Make plan** sends "Make a plan for this: <the idea>" as your
next message, the same way Do it sends its message, and is disabled while a
reply is streaming.

An action box can also be marked done, with or without a Do it button (it is
the only button when the action has no `canDo`). **Mark done** turns the box
quiet: muted text, a green outlined check icon and the label "Your action ·
done" in bold in the normal text colour, with no Do it button, and a **Reopen**
button to undo it. The box itself stays the quiet grey look. Do it marks its box done at once
and then sends its message; if the send is refused the box goes back to open.
The mark is saved on the note as `done` so it survives a reload, and it is
never sent to the model. Ideas have no done state. The note calls are hidden from the tool-call rows in the steps. Replies that write
a plain-text "Your action:" line instead (older chats, or a model that doesn't
use the tool) are shown as ordinary text, with no box, and read fine.

Ideas, action items, your own messages and the model's replies are all drawn
by one shared panel. It has a table of styles, one per look (idea, action,
message, reply), and two slots for buttons. So a change of look
is made once, in that table, and no box is styled on its own.

- **Tools** act on the content itself (Copy, formatted/raw, show hidden notes).
  They are icon-only buttons in a small toolbar in the box's top right corner,
  shown on hover (on a touch screen, which has no hover, tap the box to show
  them; tap it again, or anywhere else, to hide them, and only one box shows its
  buttons at a time; a tap on a link or button, or while text is selected, does
  not toggle them). The toolbar is drawn only while it shows: a hidden one isn't
  in the page at all, so a long chat doesn't carry hundreds of hidden buttons
  and tooltips, and nothing they would follow (the Edit button follows whether
  the message box is empty) reaches them. From the keyboard, Tab stops on the
  box itself, which draws its toolbar, and the next Tab goes into it; focus put
  there by a mouse click doesn't show it. The buttons are drawn by PanelButton: a new tool only gives a label
  (the tooltip), an icon and what it does. Ideas, action items, your own
  messages and the model's replies all have Copy (a reply's copies its text,
  and more tools will join it). A finished reply that has text also has
  **Reply**: it puts a small card with the start of that reply above the
  message box (close it to cancel) and your next message is saved with that
  reply as a quote, shown quietly above your text in the history. The model
  only gets your question, never the quote. A table in a reply uses the same toolbar
  (PanelToolbar) for one tool: it stretches the table, which is otherwise only
  as wide as its columns, to the chat's width and back.
- **Actions** respond to the content (Do it, Add to todos, Make plan). They are
  always visible, labelled small buttons with no icon, left-aligned in a row
  under the text on a line of their own, styled like the buttons in the
  approval prompts: the main answer is filled (Do it is warning-coloured, Add
  to todos the main colour) and the others are outlined (Make plan). They are
  drawn by PanelAction: a label, what it does, and optionally disabled, a
  variant and a colour.

**The pattern, for anything new:** an action, meaning something the user decides
or does about a thing (run it, discard it, do it, add it to the todos), is a
labelled button in a row at the bottom of that thing, filled for the main one
and outlined for the rest, by default. It is not an icon in the corner. Icons
are for tools on the content, in the hover toolbar. The plan follows it: Run
(Continue once it has started) is the filled button, and Pause (while the plan
runs), Clone (on a plan you are only reading) and Discard are outlined buttons
in the same row under the steps. For a stuck step (disputed or failed) the
same row also has **Mark step N done** and **Rerun step N**, since nobody
finds an unlabelled icon. A step's own tools (mark done, rerun, edit,
remove) are the hover toolbar of its row. Every such toolbar (messages, tables,
plan steps) works the same way on a touch screen: hidden until its box is
tapped. The shared logic is in tapReveal.ts: useToolbarReveal on the box's
outer element gives its props (hover, keyboard focus, tap) and whether the
toolbar shows, which the box passes to PanelToolbar as `shown`.

**To add a kind of note:** add a row to the table (id, tool name, one-sentence
description that doesn't overlap another kind's, tool label and summary in
Settings → Tools, box label, optional limit and extra arguments), and give it
a style where chat draws the boxes (its icon, label and text style) and a
look in the panel's table of styles, under the same id. The tool, its
validation, the help text and the end-the-turn behaviour come from the row; no
new loop code. The new id also goes in the list of kind ids at the top of the
same file; the type check then points at the style table in chat and the
panel's table until the new kind has an entry in each. The
server test that lists the tool names needs the new name too.

A plan's last step is told to say in a sentence or two whether it all worked
(paths, branches or commands only if you need them next), and to add a
"Follow-up:" line only when something must happen after (restart the server,
commit, answer a question). Once every step is done the plan card shows that
reply under the checkmarks as **Result**, open, as text you can select and
copy. It is the last step's reply, not the chat's last message. A plan that
worked doesn't list its results; one that didn't says what went wrong and
what to do next. When the session worked in a
git worktree, a line under the Result says where that work lives (see
Worktrees, below: "In worktree ui-updates (llama/ui-updates): 5 files
uncommitted, 2 commits not on main", or "all committed and on main").

Threads run a plan apart from the chat, in parallel, so the chat stays on the
main train of thought with you and keeps the thread's details out. It pulls
only what it needs, in tiers that each cost more than the one before:

1. **Always there, free:** the note's report and the "Chat update" with each
   ended thread's outcome. The report is written from the plan's real result
   (the overview below), not from the last thing said in the thread, which can
   be a reply to the step check rather than the step's work.
2. **`read_plan_results`, no request to a model:** an overview of the thread, in this
   order: `Thread:` (its summary); `Outcome:` SUCCESS, DONE, NOT COMMITTED (every step done, but the worktree
   has files not committed; the Trouble line says which), FAILED or NOT FINISHED;
   one line per step with its state, how long it took and its note; `Result:`
   (the plan's result when every step is done, otherwise the last words of the
   first step that isn't); `Next:` for a thread that failed, was disputed, is
   waiting for an answer or didn't finish (open the thread, and Continue after
   fixing or answering); `Files changed:` (or "none"); and the worktree lines.
   A git read that fails leaves the worktree lines out. A step's note comes
   from the answer tools' fields: the check's missing and reason, the
   verdict's answers and reason, or the question a waiting step asks. Old
   chats' verdict lines ("STEP DONE", "STEP NOT DONE") are dropped from the
   result.
3. **`read_plan_results` with `step` (the step's number, from 1):** that one step in
   detail instead of the overview: its text and state, its replies, and what
   its commands and reads printed. A number out of range or missing answers
   with the valid numbers.
4. **`summarize_plan_results`, costs money:** the whole thread goes to a model that
   writes a digest; `focus` says what the chat needs from it.

Every answer is size-capped, so details can't flood the chat. The overview is
at most 4000 characters: the outcome, the result (its last 1500 characters),
the `Next:` line and the note of the step that went wrong (800) come first,
then the other steps (notes cut to 200), then the files and worktrees. When
something is left out, the last line says how to get more: `step` for one
step, or `summarize_plan_results` with a `focus`. A step's detail is at most 6000
characters; when it is longer the start is cut, since what the step said and
ran last explains how it ended, and the answer says it was cut. The limits are
named constants in `backend/work/threads.ts`.

The chat's model doesn't wait to be asked: when a thread ended failed or not
finished, or its report hints at trouble (a step not done, a check failed or
disputed, something unconfirmed, nothing committed), it reads the thread on its
own, then states the outcome and what to do next (a plan, if files must
change). It calls `read_plan_results` with `step` only to see why one step went
wrong, and `summarize_plan_results` only when it needs a digest. It never says it
doesn't know what a thread did without reading it. Both tools are read-only,
so using them needs no approval.

`summarize_plan_results`: the thread's own model is given the whole record of the thread (what was said,
every tool call and its result) in one request with no tools, and asked to
write what the chat needs: what was done and found, decided, the paths and
branches, and what is left, ending with a "Follow-up:" line for what still has
to happen (restart or refresh the server, run a command, commit, answer a
question) or "Follow-up: none". The model can say in `focus` what it most needs
("the branch name and what failed"). So the chat gets a summary as long as it
needs to be, never the thread's raw messages and never a cut of them, and
nothing is written to the thread. It works only on threads this chat started
(found from the chat's saved session, not from anything the model passes); with
several it asks which, and a running thread answers that it is still running.
If the request fails (the model is unloaded, or it takes over three minutes),
the answer gives the steps and the short report and says the summary couldn't
be written. The thread's model is the thread's own, asked through the chat's
server. This is how the model gets more than the short report in the note and
the "Chat update".

The **Disk** group (`backend/tools/disk.ts`) has read-only tools: `list_directory`,
`read_file`, `find_files` (names, with `*` wildcards) and `grep` (regular
expressions over file contents). They read only the chat's working directory
and what's attached to it.

An empty `grep` says how far it looked: how many files it read, and which one
when it was a single file.

A `grep` with matches starts with one line of totals, like "7 matches in 3
files", then the lines as `path:line: text`. The list stops at 50 lines, but the
count goes on through every file the walk reads (so it is bounded by the same
5,000 file cap), and the first line then says "(showing the first 50)". If the
cap stopped the walk, the last line says the count covers only those files. A
match is a matching line, as everywhere in this tool. The optional argument
`files_only` (true) lists each file with a match once, with its count, instead of
the lines, up to 50 files. The tool records the path, filter and mode of each
call in the audit log, never the pattern.

**The message box** is one rounded container, the same on every screen size.
Above the text, only when present: the card of the response you are replying
to, and image previews.
The text starts one line tall and grows to about eight. The bottom row has,
on the left, the paperclip and the **folder chip**, and on the right the
context ring
(the meter, with Compact session) and a round **Send**, which turns into **Stop** while a
reply runs, or into **Stop the reply** while a message is being answered
beside a plan (the plan goes on; see
[Chatting while a plan runs](#chatting-while-a-plan-runs)). On a wide screen
Enter sends (Shift+Enter makes a new line); on a phone Enter makes a new line
and the button sends. Esc stops a reply or cancels an edit, and the up arrow in
an empty box edits your last message. Images can be dropped or pasted, when
the chosen model can read them (see [What a model can do](#what-a-model-can-do)):
for a model whose server says it can't, the paperclip is off with a tooltip
saying so, a pasted or dropped image is refused with a note, and images already
in the box when you switch to such a model stay there under a line saying they
won't be sent (the text goes alone).

The paperclip also takes **text files and PDFs** (plain text, `.md`, `.csv`,
`.json`, `.log` and similar), by picker, drop or paste, so documents from Drive
or Files can be sent. Nothing is stored on the server: the browser reads the
file (a PDF's text is pulled out in the browser, by a library loaded only when
a PDF is first attached) and puts it into the message as a block headed
`File: name`, after your words. So it works with every model, whether or not it
reads images. Each file is cut at 50,000 characters and one message carries at
most 120,000 characters of files; when something is cut, the chip says "cut" and
the block in the message says so too. The chat bubble shows only the file names,
also after reopening the chat. A scanned PDF that is only pictures has no text
to read, so it is refused with a message; photograph it and attach it as an
image instead. Images work as before.

- **Working directory** is the folder relative paths and `run_command` start
  in, and the system prompt names it. It's a setting of the chat, separate
  from the extra allowed folders. The model never picks it, and allowing a
  folder doesn't make it the working directory; the one way a folder becomes
  it without you using the chip is a choice you make in the model's
  "find this folder" prompt (see below). The chip shows the folder's name.
  Before the chat's first reply its menu is a picker: **Recent** (the last
  five folders you chose, newest first, each with its path on the right; kept
  on the server in `~/.wicho/recent-folders.json`, so every browser sees
  the same list; one that no longer exists is left out), **Pick a folder…**
  (one folder; files aren't offered) and **Clear**. The folder's **check
  command** (see [How plans work](#how-plans-work)) is in that menu too. With no working
  directory, relative paths fail with "Use an absolute path", and the model
  is told "There's no working directory: use absolute paths." even if a
  folder is allowed.
- **The chip freezes once the chat has started.** The first reply fixes the
  folder the system prompt names (`promptDir`), so changing the working
  directory afterwards would make the prompt wrong. From then on the chip is
  a label, and its menu has only the two items below. A compaction (below), or a
  todo started in the chat, moves the chat's history start, and that puts `promptDir`
  back, because the system prompt takes the folder again then, and the chip is
  a picker again.
- **Also allowed** (in the same menu, only when there are any) lists the extra
  files and folders the model may read, each marked with whether you added
  it or the model asked for it, with a remove button for each.
  **Allow another folder…** is the one way to add one by hand; otherwise the
  model asks when it needs access (see below). The model can read the working
  directory and the allowed folders; only the working directory is where
  relative paths start.
- **A new chat starts in the folder of the chat you were in**, and you can
  change it before the first message. This is a stopgap (`folderForNewChat` in
  `frontend/state/sessionFolder.ts`); a new chat used to start with none.


Chats saved before the working directory was a setting are converted when
they're read: their first attached folder becomes the working directory and
leaves the attachments, and the next save writes it that way. Nothing else
about them changes.

When the model asks for a path that isn't the working directory or attached,
the reply pauses on an Allow / Deny prompt; allowing attaches it for the rest
of the chat (never as the working directory: nothing the model asks for
changes it), and denying tells the model no.
When the path doesn't exist but its own folder does (a file the model is about
to create, say), it is the same Allow / Deny prompt, for that folder: the file
not being there yet is expected, and what is missing is access.
When nothing exists at the path or in its folder (the model guessed), the
prompt says "File not found" or "Directory not found" and offers to choose the
right file or folder in the system dialog instead: whatever you pick is
attached, and the model is told to use it.
When you name something without its path ("find wicho"), the model calls
`locate_path` instead of guessing, and the reply pauses with the same Choose
file / Choose folder buttons, and, for a folder, the Recent list.
When the chat has no working directory, a folder asked for this way comes
with a checkbox, "Make it the working directory", ticked: choosing a folder
(Choose folder… or one under Recent) then makes it the working directory
instead of attaching it, so `run_command` and relative paths start there for
the rest of that reply and every one after it, and the model is told so. An
explicit change to the working directory unfreezes the prompt's folder and the
project instructions, so the next reply rebuilds the system prompt with the new
folder and loads that folder's instructions file (the persona stays fixed; it
is not project-specific). Untick it and the folder is attached as
usual. With a working directory already set there is no checkbox and the
folder is attached; a file is always attached. This is the user's choice only:
the model's own requests never change the working directory.
The server re-checks the attachments on every call, and every path the model
sends is checked against them after resolving symlinks and `../`. Searches
skip symlinks, so they stay inside what's attached. `settings.json` itself
can't be attached, read or searched, nor can `.keys` or `secret.key`.

The **Write** group (`backend/tools/write.ts`) has `write_file` (create a file or
replace all of it) and `edit_file` (replace exact text in a file). They work
in what's attached, under the same rules as the disk tools, and nothing is
written until you approve it: the reply pauses on the change as a diff, with
Approve / Deny. The server writes only if the change is still exactly the
diff you approved; if the file changed in between, you're asked again. An
existing file can only be changed once the model has read it in this chat,
and only if it hasn't changed since, so the model can't overwrite changes it
never saw; it's told to read the file again. The server keeps track of these
reads in memory, so after a dev server restart the model reads files again
before changing them. Files can't be deleted, and `settings.json`, `.keys` and `secret.key` can't be
written.

The **Worktrees** group (`backend/work/worktree.ts`) has `create_worktree` and
`remove_worktree`. A worktree is a copy of a git repo's tracked files on a new
branch (`llama/<name>`), made in the session's own folder,
`~/.wicho/sessions/<id>/worktrees/<name>`. The repo has to be inside your
home folder and not inside `~/.wicho`. Turning the group on lets the model
create worktrees in that folder without asking, which also adds a branch to the
repo's own `.git`; it can only ever make them inside the open session's folder,
and with no open session it fails instead. You approve a worktree being removed,
not made. The model reads, writes and runs commands (pass the worktree as
`cwd`) in it with no prompts. That `worktrees/` folder is the only place the model may change
files unasked: the rest of a session's folder, `session.json` included, asks
like any other path. A worktree holds only what git tracks, so `node_modules`
and ignored files aren't there, and a committed secret is. Removing one is
refused if it has uncommitted changes, and keeps the branch and its commits;
deleting a session never removes its worktrees.

Where a session's work lives is read from git, by the server, and never written
by a model: `GET /api/sessions/<id>/worktrees` (`backend/work/worktreeStatus.ts`)
answers, for each worktree the session created (found in its own `create_worktree`
calls that succeeded, so a worktree it didn't make, or a failed call, shows
nothing), its branch, how many files
are uncommitted (untracked ones too) and how many commits are not on the branch
checked out in the repo's own checkout. It is computed each time it's asked and
stored nowhere. The thread's note in the chat that started it shows it as a line
under the report, asked when the note shows and again when the thread's status
changes; the thread's own Result shows it once the plan has stopped. Nothing
shows when the session has no worktree, or its worktree was removed. A branch
that was squash-merged still counts its commits as not on main.

**Why you're asked.** Every approval prompt (a file change, a command, a
worktree removal) starts with a line, "Why: ...", with the model's
one-sentence reason in terms of what you asked for. The model fills it in on
the tool call and is told to always do so; it is cut at 200 characters. If the
model gave none, the line reads "No reason given" in muted text. The reason is
the model's own account, not something the server checks, so the command, diff
or path under it is still what you approve.

**No session-wide approve-all.** There is no "approve all ... in this
session" switch any more: every question is answered one time only. The
sources of allowances are the project's permissions file
(`.wicho/permissions.json` in the working directory; see "Dangerous commands:
the project's rules decide" below) and the app's default effect for whatever
no rule covers (Settings → Tools; ask unless the user chooses otherwise). A
rule that allows resolves without asking, and anything a rule does not allow
falls to that default. Old session files that still carry the saved
`autoApprove` field hold it as unknown data: nothing reads it and it grants
nothing. The paths a chat may reach and the files that are off limits
(`settings.json`, the keys) are checked as always, and an approved change
still shows its diff in the chat.

**Dangerous commands: the project's rules decide.** The app ships no list of
dangerous commands and no rules. Rules come only from the project's
permissions file (`.wicho/permissions.json` in the working directory; see
`shared/lib/permissions.ts` and `backend/sessions/permissions.ts`). A project
writes ask rules for the kinds it wants prompted by name — stopping processes
(kill, pkill, killall, service stops, kills by port), recursive or forced
deletes, destructive git (force push, reset --hard, clean -fd, branch -D,
forced worktree removal), sudo/su, disk tools (dd, mkfs, diskutil erase), shell
commands that touch `settings.json`, `.keys` or the secret key file, downloads
piped into a shell, and recursive chmod/chown — this repo's own
`.wicho/permissions.json` is a worked example. A command an ask rule covers
always asks: it raises the normal prompt, which carries the rule's own label
and reason. What no rule covers falls to the app's **default effect**, one
setting in Settings → Tools for the whole app (`Store.defaultPermissionsEffect`,
`ask` until the user chooses otherwise, saved through
`/api/permissions/default` in `backend/api/permissionsRoutes.ts`): allow runs
the action with an audit line, deny refuses it. The default applies only where
the project's file is there and parsed cleanly — a missing file, one that is
not valid JSON, one with another `version`, or one where a rule was dropped
forces ask whatever the setting is (`forcedAsk` in
`backend/sessions/permissions.ts`), because a rule that could not be read may
have been a deny. A command that cannot be split into pieces also always asks.
Rules are matched against the command split into its simple
pieces (`;`, `&&`, `||`, `|`, newlines and `$(...)` or backticks split;
`sh -c` / `bash -c` / `zsh -c` strings are unpacked and wrappers like `env`
and `xargs` removed — `splitCommand` in `shared/lib/dangerousCommands.ts`).
How to write that file — the effects, how patterns match, samples for common
projects — is in `docs/permissions.md`; this section is how the app treats it.
The rules file has no master switch and no built-in entries of its own; the
only setting beside it is the default effect above. The
model can't change the rules either (the settings file is off limits to its
tools, and a project can add an ask rule over shell commands that mention it).
This is plain text matching, a stand-in for a real sandbox, not one: a
determined or unusual command can slip past it.

The **Terminal** group (`backend/tools/terminal.ts`) has `run_command`, which runs a
shell command the model suggests, in the working directory, an attached folder
(or one you allow). With no working directory the model has to name the `cwd`.
The reply pauses on the command and folder with Run / Deny, and it runs only
if you approve exactly that. It runs as you, with your login shell's
environment (PATH and so on), network and credentials: the model can't reach GitHub, but a `git push`
it suggests can. Commands get no input (git won't prompt for a password) and
are stopped after 2 minutes in a chat (`TIMEOUT_MS`) and after 5 minutes in a
plan step (`STEP_TIMEOUT_MS`, picked by `commandTimeoutMs` when the call
carries `ctx.inStep`; see "Commands and jobs in a plan step" below); the
output and exit code go back to the model. The limit is when the command is
killed, not how often it is checked.
That environment is read once, when the server starts, from a login shell run with no
terminal, so a profile line that asks for something (`ssh-add` wanting a
passphrase) fails instead of waiting. A profile that takes longer than 5
seconds is stopped, the server's own environment is used, and the server's log
says so (`terminal.loginEnvFallback`). Holding Stop offers Stop everything,
which also stops a command that is running.

For runs longer than that, the group also has background jobs
(`backend/tools/jobTools.ts`, kept by `backend/work/jobs.ts`). `start_job` asks
like `run_command`, in the same folders (its approval is marked `background`),
then returns the job's id at once while the command keeps running.
`read_job` returns the job's status and the output printed since the last
read, 20,000 bytes at most. With `wait` (seconds, capped by the
`maxWaitSeconds` job setting, 300) it first waits for a running job to end,
hearing the end through `onJobEnd` rather than polling, and answers as soon as
it does, or at the cap with a line saying it is still running (`waitForJob` in
`backend/work/jobs.ts`); a job this server doesn't watch (on another live
server, or orphaned) is answered at once, saying it couldn't wait. Without
`wait` it answers at once. `stop_job` stops it and everything it started.
Neither asks: they only reach the chat's own jobs. A chat may have 3 jobs
running at once. Where reads continue from is kept in memory only, so a read
after a restart starts again from the beginning of the output.

**Commands and jobs in a plan step.** A step has no next message, so a job
can't tell it anything later: a job is only worth it there for something that
must keep running while the step goes on working. The step's system prompt
ends the Terminal group's step wording with this rule (`stepCommandRule` in
`backend/tools/tools.ts`, its "5 minutes" taken from `STEP_TIMEOUT_MS`):

> Commands in a plan step. If you need a command's result, use run_command
> (up to 5 minutes). If you need something to keep running while you go on
> working, like a web server, start a background job. Stop every job you
> started before you finish the step.

Why: in one run of a plan (cube run 4dc05bc3) steps started 10 background
jobs. Seven were tests or scripts the step only waited on, calling `read_job`
3-4 times in a row, because the job tool text told it both "don't poll it
with read_job" and "a plan step gets no next message, so read its result
before you finish the step"; only 3 were web servers for browser checks, the
real use. One step also set `when_done`, which never fires in a step. Hence
the longer step limit for `run_command`, the rule above, `read_job`'s `wait`
(one call instead of repeated checks), and no `when_done` in steps.

To back the rule, a plan step is sent its own definitions of `run_command`,
`start_job` and `read_job` (`stepDefinition` on the tool spec, used for the
step variant of the tool context); every other tool, and every chat, gets the
usual one, unchanged. In a step, `run_command` says it stops after 5 minutes
and is the way to get a command's result; `start_job` has no `when_done`
parameter and is for something that must keep running while the step works (a
web server for a browser check), stopped before the step finishes; `read_job`
points to `wait` and leaves out the chat's advice to end the reply. wicho
doesn't offer `when_done` in a step rather than telling the model not to use
it; a step's call that sends a non-blank `when_done` anyway is refused with an
`Error:` before anything is asked or started. How the server knows a call
comes from a step: the harness marks a step's tool calls `planStep: true`, and
the tool route sets `ctx.inStep` only when this server is really running a
step in that chat (`stepRunningHere` in `backend/sessions/runners.ts`);
missing information leaves it unset, so the chat behaviour applies. Chats keep
the 2-minute limit and their job wording, since there a job's end is reported
to the chat (and a when-done note can wake it). Tests: `terminal.test.ts`,
`jobTools.test.ts`, `stepContext.test.ts`, `toolCallInStep.test.ts`.

Each job records, as it starts, what it is and where it came from
(`BackgroundJob` in `shared/types/session.ts`): `process`, its own pid, its
process group (the same number, since it leads its own group) and its start
time as the OS reports it (`backend/io/processInfo.ts`; null if it ended
before it could be read), so a later pid with another start time is known to
be a different process; `startedBy`, the server that started it (id, pid,
port, host name, package.json version, git commit, checkout folder), which
never changes; `origin`, the chat, the chat a plan thread sits under, and the
plan step running then; and `owner`, the server watching it now. Jobs
recorded before these fields existed load as they are, without them.

When a job ends (by itself, stopped, or lost because its process is gone and left no word of how it ended), its
record keeps its last 5 output lines, and the chat update of the next message
says so: one line per job with its id, command and how it ended, with those
lines under it (`jobsUpdate` in `shared/harness/jobNotes.ts`). Each job is
told once: one whose id is already in an earlier message's update is left
out. Before each reply the server marks the chat's lost jobs, so they are
told too. The block is conversation in the context breakdown.

`start_job` can take a **when-done note** (`when_done`, one short sentence, at
most `whenDoneChars` characters; a longer note is refused before anything is
started, a blank one is left off). It is kept on the job as `whenDone`, and
when such a job ends the server starts a short reply in that chat by itself,
so follow-up work (a rebuild, a worktree cleanup) happens without waiting for
the user's next message. `backend/work/jobWake.ts` decides and schedules the
wake, hearing job ends through `onJobEnd` (so jobs taken over from another
server count too); `backend/sessions/jobWakeStart.ts` starts the reply itself,
through the same starter a chat message uses, with the chat's stored
connection and model — a chat with neither is refused plainly (409 "no model",
404) and left as it is. The listeners are installed at server start, next to
the job recovery in `backend/api/plugin.ts`.

A wake is owed only when the job carries a note, was **not started by a plan
step** (steps aren't offered `when_done` and a step's note is refused, as
above; a step job carrying one from before would race the step, so it is
still never woken; `origin.stepId`), and this server owns the chat's session. If a
reply is already running, the wake waits for that reply to end. It is dropped
when a message of the chat has since reported the job — that message's chat
update already says it ended — and each job wakes at most once. The wake's
opening entry (`jobWakeEntry`, conversation in the context breakdown) holds
the ended job's line exactly as the chat update says it plus the note, and the
chat draws it as one small line where the reply begins
(`frontend/components/chat/JobWakeLine.tsx`); because the run's own update
carries the job's line, the job is not reported again on the user's next
message. To stop a loop — a wake reply that starts another when-done job that
ends into another wake — a chat may wake `maxWakesInARow` times (3, a
`JobSettings` field) in a row without a user message; a user message resets
the count. The queue is held in memory only: a restart loses a queued wake,
and the chat update reports the job on the user's next message either way.

Background jobs aren't part of the chat, so the chat draws no entry for a
job, running or ended — the one exception is a wake's opening line, which is
the wake reply's own entry. The record still keeps where the chat was when the job
ended (the job's `anchor`, "at:N"). Every write of a chat's jobs goes out as a
`jobs` event `{ jobs, revision }` on the list-wide event stream, so the open
chat's job list (in the session store) is current as soon as a job ends, and
its next save carries the new revision.

What the chat shows instead is the **jobs tab** (`frontend/components/work/JobsTab.tsx`,
its pure rules in `frontend/state/jobsTab.ts`): a small tab on the message
box's top edge, left-aligned and sharing the box's border (it overlaps the
box's top border by the border's width, and takes the box's focus colour). It
is drawn only when needed, so a chat with nothing to show has the box as it
always was. It lists this chat's jobs only; the sessions panel's Background
jobs section (below) still lists every chat's.

- **Running:** "Job", or "Jobs" for more than one; no count and no spinner,
  since a background job runs on its own and nothing waits on it.
- **Failed:** a job that exited with a nonzero code, ended by a signal the
  user's Stop didn't send, or was lost (`isFailedJob`) adds a red "N failed",
  drawn even with nothing running, until the user taps the tab once. A job
  stopped on request is not a failure. Which failures were seen is kept in this
  browser per chat (`wicho:seenJobFailures` in localStorage,
  `frontend/state/seenJobFailures.ts`, the 50 most recent chats), so a reload
  doesn't bring them back; a first layer that can move to the server later.
- **The list:** tapping the tab opens a list upward from it, inside the same
  outline (up to 36rem wide, scrolling past 16rem tall); tapping again closes
  it, and it starts closed. One line per running job, with no spinner: the
  command cut to one line, a grey line with the folder's last part, start time
  and run time counting up, and Stop (the jobs panel's stop route; a refusal
  shows its reason on that line). The failed jobs the opening tap saw are
  listed too, with a red mark on the left and how they ended ("exit 2", the
  signal, "lost") and no Stop, until the list closes; the mark's column is
  drawn only while a failed job is listed. Tapping a line wraps its command
  in place (shown once, selectable) and shows only what the row doesn't: the
  state where the row doesn't say it, the end time, the full cwd, job id
  and process. Ended jobs leave the list; when nothing is left it closes and
  the tab goes.

The tab sits in the chat layout's strip above the box, so the chat area
shrinks by its height instead of the tab covering text. The reply-to quote
card is drawn inside the box, so the tab is above it, one group with the box.

The limits are named settings, `JobSettings` in `backend/work/jobs.ts`
(changed with `setJobSettings`): `maxRunning` (3 running jobs per chat),
`readBytes` (20,000 bytes per read), `stopGraceMs` (5 seconds from SIGTERM to
SIGKILL), `tailLines` / `tailBytes` (the last 5 lines, from the last
2,000 bytes, that an ended job keeps), `watchMs` (2 seconds between
checks on a job taken over from another server, below), `whenDoneChars` (300,
the longest a when-done note may be) and `maxWakesInARow` (3 wake replies in
a row per chat without a user message, above). The jobs are `jobs` on the chat's
`session.json`, and each output goes to `jobs/<id>.log` in its session folder.
When a job ends, its own shell writes how it ended to `jobs/<id>.end`
(`exit <code>` or `signal SIG<name>`), even with no server watching; only a
SIGKILL to the whole job leaves no such file. Every chat's jobs are also
listed in one file in the data folder, `~/.wicho/jobs.json` (`backend/work/jobRegistry.ts`):
each job with its session id, owner, status and start details, updated with
every write of a chat's jobs (start, end, stop, lost mark). Two servers can
share it: each update holds the `job-registry` file lock and writes through a
temporary file and a rename, and an update that fails is logged and made up
by the chat's next job write. Jobs recorded before the start details existed
aren't listed, and a deleted chat's jobs stay listed. A job that ended with
exit code 0 leaves `jobs.json` once it ended longer ago than the `keepDoneMs`
job setting (24 hours; `backend/work/jobs.ts`): on every write of the file
and once as a server starts (`pruneDoneJobs`, before `recoverJobs`), under
the same lock. Only `jobs.json` loses it; the chat's record, its "job
finished" note in the chat and its output files (`jobs/<id>.log`,
`jobs/<id>.end`) stay, so the chat never loses history. Failed, stopped, lost
and running jobs are never dropped. A success with no recorded end time stays
too.

Jobs keep running when the server stops, and the next server takes them
over. As the prod server shuts down (a restart, a stop, or the second signal;
`backend/api/main.ts`), `handOverJobs` marks each job it watches with
`handedOver` (its server id and the time), in the chat and so in `jobs.json`.
As a server starts, next to the run recovery (`whenServing` in
`backend/api/plugin.ts`), `recoverJobs` looks at every chat `jobs.json` lists
with a running job. A running job is left by its owner when it was handed over
or its owner's process is gone (a crash, or the dev server, which hands
nothing over). While its process is still the one it started (the same pid
and OS start time), the server becomes its owner and records `takenOver` (the
owner it took it from and when); it can't wait on a process it didn't start,
so it checks every `watchMs` (2 seconds, a `JobSettings` field) and reads the
end file once the process is gone. A left job whose process is gone is
settled with its end file, or "lost" without one (a SIGKILL to the whole job,
or a reused pid). The same settling happens whenever a chat's jobs are looked
at or a reply starts, so a server that missed the start-up look still catches
them. A job taken over ends the same way as one the server started: its end
record from the end file, its last output lines, its note in the chat,
`onJobEnd` and the chat update line. `stop_job` on it signals its process
group, each signal only after checking the OS start time again, so a reused
pid is never signalled; `read_job` reads it as before.

A **lost** job is one whose process is gone with no end file, so how it
ended isn't known; it is a status saved on the job. A job still running
(same process) that no live server watches is **orphaned**: it is worked out
each time the jobs are read, not saved, because its status is still running. Its chat was deleted, or the write that would have taken it
over failed (logged as `jobs.settleNotSaved`). `read_job` says so, and it can
still be stopped: `stop_job` watches it just for the stop, without becoming
its owner. For a deleted chat, `jobs.json` is the only record left:
`listEveryJob` (what the jobs panel lists) settles that chat's jobs whose
process is gone there (end file, or "lost"), marks the running ones
`orphaned`, and `stopListedJob` stops one and writes its end there. A job
whose chat is deleted while this server watches it also gets its end written
in `jobs.json`.

The jobs panel reads them through `backend/api/jobRoutes.ts`. `GET /api/jobs`
answers `{ jobs }`: every job `listEveryJob` gives, newest first, each with
`orphaned` and its chat's `title` (null when the chat is deleted or can't be
read). `POST /api/jobs/<session>/<job>/stop` stops one through
`stopListedJob` (the same checks as `stop_job`) and answers `{ job }` once its
end is written: 404 when the chat has no such job (for a deleted chat, when
`jobs.json` lists none), 409 when it can't be stopped from here (another live
server watches it, or it has no recorded process). Every write of `jobs.json`
from this server also sends a `jobList` event (id "", no data) on the
list-wide event stream, so the panel asks again; a write by another server
isn't announced here.

The panel is the **Background jobs** section of the sessions panel, under
Work in progress (`frontend/components/work/JobsPanel.tsx`). Each job shows its
command, its state (Running, Orphaned, Done, Failed for a nonzero exit or a
signal, Stopped; `jobState` in `frontend/state/jobList.ts`), how long it
ran (counting up while it runs), and its chat: Open chat goes there, or it
says the chat was deleted. A lost job stays in the panel and is shown as
Orphaned, with the same chip: no server watches it and how it ended is
unknown. Details shows its folder, process id and group,
the server that started it (id, pid, port, host, version and commit,
checkout), the owner now, and any handover or takeover; for a lost job it
also says the process is gone and how it ended is unknown, and names its end
time "Found gone". Running jobs, orphaned ones included, have Stop, which
shows the server's refusal under the job; a lost job has none, as its process
is gone.

A filter at the top of the section body picks which jobs show
(`matchesBuckets` in `frontend/state/jobList.ts`), drawn as a full-width select
(`frontend/components/work/JobsFilterMenu.tsx`) like the connection picker. Its
menu has a checkbox row for each of three buckets, so they can be combined,
each with a colour dot and how many jobs are in it in the full list:
**In progress**, the default (running and orphaned, lost ones included),
**Done** (exit code 0; only those that ended within `keepDoneMs`, as older ones
have left `jobs.json`) and **Failed** (a nonzero exit, a signal, or stopped).
The closed field names the checked buckets ("In progress, Done"), or "All" when
all three are checked and "None" when none is; the menu stays open while rows
are toggled. The choice lasts while the section is open; it starts on In
progress again each time the panel is drawn. With nothing checked the section
says to pick a bucket; with a selection that matches no job it says "No jobs
match." The section header's count is every listed job, whatever the filter.

**From a terminal**, with or without a server running: `npm run jobs -- list`
(or `node backend/work/jobsCli.ts list` from any folder) prints the jobs
`jobs.json` doesn't record as ended, plus lost ones (how they ended is
unknown), newest first; `list --all` adds the other ended ones. Each row has the job id, its recorded status, what the OS says of its
process now (`live`: its pid with its recorded start time; `gone`: no process
has its pid; `pid reused`: a process has its pid but another start time;
`unknown`: a process has its pid but no start time was recorded), when it
started, its chat id, the server that started it (host:port, version and
commit) and its command, cut short. It only reads `jobs.json` and never writes
it or a session file; an unreadable file is reported, not shown as empty. Jobs
recorded before the start details existed aren't in `jobs.json`, so it can't
list them.

`npm run jobs -- stop <job>` stops one job; when its id is in more than one
chat it is refused with the matches listed, and `<chat-id>:<job-id>` names
one; an id not in `jobs.json` is an error. `stop --all` stops every job not
recorded as ended, and any ended one whose process is still live. A stop
signals only a job whose process is `live`: SIGTERM to its process group,
then, if the group is still there after the jobs' stop grace (`stopGraceMs`, 5
seconds) and its process hasn't been replaced by another with its pid,
SIGKILL. It prints one line per job (`stopped`, `killed`, `already gone`,
`skipped: pid reused`, `skipped: no start time recorded`, `still alive` after
SIGKILL, or `failed` with the reason) and a total, and exits 1 when any job
may still be alive (the last three). `--dry-run` says `would stop` for each
live job and signals nothing. The stop doesn't write `jobs.json` or the chat:
the job's own shell writes its end file, and the server that watches it, or
the next one to look at its chat, records the end. Its waits are named
settings (`StopSettings` in `backend/work/jobsCli.ts`: how often a group is
checked, how long it may take to go after SIGKILL).

`watchJobList` (`frontend/hooks/useJobList.ts`) loads the list, again on each
`jobList` event and when the page is shown again, and every
`JOB_LIST_REFRESH_MS` (60 seconds) as a backup for the other server's writes.

Not built yet, and meant to attach to the job list on the session and
`onJobEnd`: a job ending doesn't start a reply by itself (the model hears of
it on the next message), and a plan step can't wait for a job (a step must read
its job's result before it finishes).

The **Web** group (`backend/tools/web.ts`) has `web_search`, which sends the model's
query to DuckDuckGo and returns titles, links and snippets. DuckDuckGo has no
official API, so it reads the plain-HTML results page; if that page changes,
`parseResults` is the place to fix.

Searches are spaced out: they queue one at a time and at least `MIN_GAP_MS` (3 seconds)
passes between one request and the next. If DuckDuckGo refuses a search (a 202 or 429
answer), all searches pause for `COOL_DOWN_MS` (5 minutes). During the pause the tool
refuses at once, without calling DuckDuckGo, says about how long remains, and does not
extend the pause. The gap and the pause are shared by every chat and model on that
server, and both constants are at the top of `backend/tools/web.ts` for tuning.

It also has `fetch_url` (`backend/tools/fetch.ts`), which opens a page and returns its
text, with HTML turned into plain text, 20,000 characters at a time. Pages are
fetched from this machine, so the model can reach anything it can, including
your local network.

The third Web tool is `inspect_page` (`backend/tools/inspect.ts`), for checking how a
page looks, as a person would. It opens a URL in a headless Chrome and returns
text: the page's title, its visible text and structure (headings, buttons,
inputs and links, with their names) and, if the model gave a `script`, the
JSON result of running that JavaScript in the page (say, the size of each
button). There is no screenshot, and the tool has no click or type option of
its own; but the script runs in the page, so it can click, fill a field, scroll
and wait, all inside one call (the next call starts from a fresh page). It uses the
Chrome already installed (found through `LLAMA_MUI_CHROME`, then the usual
places on macOS, Linux and Windows); wicho downloads no browser, and if
none is found the tool says to install Chrome or set that variable. Pages
open at once: a page can run code, so the model opens whatever you point it
at. Each call uses a new empty browser profile that is deleted afterwards,
the browser is closed even on an error, and a call stops after 30 seconds.
The reply is cut at 12,000 characters, and says so.

The fourth Web tool is `page_screenshot` (`backend/tools/inspect.ts`): it
opens a URL in the same headless Chrome and takes a picture of the final
page. It never sends the picture to the model itself. It saves it in the
chat's own image store (below) and returns where it is — the image id and
its file path — so the model decides when to look, with `read_image`.
A `script` runs in the page before the picture is taken, so the screenshot
shows a changed state; `width`, `height` and `fullPage` shape what it
captures.

### Tools that end the reply

A tool can carry an ends-the-reply marker: `endsReply` on its spec
(`backend/tools/toolkit.ts`). When a call to it works, the server's tool
runner (`backend/tools/tools.ts`) puts `endsReply: true` on the result, and
the turn loop ends the reply after that round, the same way a note or a saved
plan ends it. The harness reads only that flag on the result and never checks
a tool's name. A call that returns an `Error:` doesn't end the reply, other
calls in the same round still run first, and in a plan step the flag does
nothing (as with notes, a step ends with a written reply). Today only the
restart tool sets it ([The restart manager](#the-restart-manager)). Test:
`shared/harness/__tests__/toolEndsReply.test.ts`.

### Extra tool sources

Tools that aren't built in come from a short list of sources,
`TOOL_SOURCES` in `backend/tools/toolSources.ts`: the smallest attachment
point for tools from elsewhere; a full plugin system is a later layer that
would grow from this list (more sources, a manifest), not replace it.

- A source is a folder in **wicho's own install location, never a chat's
  working folder**: what a chat has open never adds tools. Its `index.ts`
  exports `tools(kit)`, which returns tool specs.
- The one source today is **`dev/tools/`, the repo-only tools folder**: tools
  for working on wicho itself, such as the restart tool. **It must never be
  shipped**: when wicho is packaged for npm, `dev/` stays out of the package,
  and a missing folder is skipped quietly.
- The sources load once at server start (`loadExtraTools()` in `backend/tools/tools.ts`,
  called from the Node entry point and from both hooks of the dev plugin), not
  while the module loads. Their tools go after the built-in ones, each wrapped
  for the audit log like every tool.
- Anything that isn't a usable tool is ignored: no name, a name that doesn't
  match its definition, no run or effect, a group Settings doesn't have, or a
  name already taken (built-ins win). A module that fails to load is skipped
  with one line in the server log.
- A source throws approvals and tool errors from the `kit` it is handed, not
  from its own import of the toolkit: the dev server can load the folder as a
  second copy of the app's modules, and the registry knows those errors by
  their class. The kit also answers `planRunning(chatId)` from the server's
  own run list.

Tests: `backend/__tests__/toolSources.test.ts` and, for the restart tool,
`backend/__tests__/restartTool.test.ts`.

### The image store and the Images group

Pictures a tool produces go into the **image store**: files in
`~/.wicho/sessions/<id>/images/`, one folder per chat, deleted when the chat
is. Each saved picture gets a 36-character id, and the id is the only way
back to it — the store's read refuses anything path-shaped, so a picture can
only ever be reached by the id it was given. `backend/tools/images.ts` owns
the folder, the id rule and the media types (PNG, JPEG, GIF, WebP).

The **Images** group (`backend/tools/inspect.ts`, `IMAGE_TOOLS`) has one
tool today, `read_image`, which sends a picture the store already holds to
the model. It takes the id and nothing else, and whether the picture goes to
the model is decided on that call: a model the server knows can read images
gets the picture in the same result; a blind or unknown model gets a plain
note that it was not sent, and no reference. Nothing else about it changes
per model.

**The store is the only door, and this is a design rule, not an accident.**
Every picture the model can see through a tool arrives by id, and every
producer saves through the store rather than handing out a path:

- **Producers add to the store, they don't widen the reader.** A future tool
  that turns a PDF page into an image, renders a chart, or saves any other
  picture calls the store's save and returns the id it got back; `read_image`
  then works with no change. The reader stays id-only forever.
- **Never give `read_image` a path argument.** A path argument would let the
  model (or a prompt-injected one) ask for any file on disk. If a picture
  genuinely has to come from a path, it gets its own tool, scoped to one
  folder the chat owns, with the same per-call check — never a loosened
  `read_image`.
- **The group is deliberately not Web.** Images are not about pages: the
  group holds pictures of whatever origin. Moving `read_image` back into Web
  would be a step backwards; a PDF-to-image tool would find its reader
  sitting in web search.

The rule is enforced: `backend/__tests__/inspectSave.test.ts` fails when
`read_image` grows an argument other than the id, and when the store accepts
a path-shaped id.

The **Thinking** group (`backend/tools/thinking.ts`) has one tool,
`read_thinking`, which reads back the thinking the size limit left out of an
old reply: it takes the id its app note names (see "Sending thinking back"
below) and returns that reply's full reasoning from the chat's own saved
`session.json`. Id-only, no approval, and always offered with the other tools:
a note in a history that still holds the reasoning works whatever setting
left it out. An id the chat's notes don't hold is a plain error saying where
ids come from.

### What the model is told

Besides your messages and its own replies, the model is told things in three
layers. Each has one rule, and new things go in whichever fits. The rules come
from llama.cpp's prompt cache: a request whose start matches what the server
already processed only processes the rest, so a change near the start makes it
reprocess everything after it (measured: about a minute for a 40k-token chat).

| Layer | What it holds | When it's sent | How long it holds |
|---|---|---|---|
| **System prompt** | What holds for the whole session: the fixed start, the common baseline, the chat's persona, then your standing rules, then how to use each tool group, the plan rules, your home folder, the working directory (see [Personas](#personas)); a plan step's opens differently (below) | First in every request, and never changed in a session, except when compaction moves the history start | The whole session |
| **Chat update** | Facts about the session that changed since: other attachments, a new working directory, tools turned off | After your next message, only when the facts changed | Until the next chat update replaces it |
| **Note** | An instruction for one turn: the planning note (see [How plans work](#how-plans-work)) | After the message it's for | That turn only |

- **Ideas and action items** are told to the model in the system prompt, in
  the instructions of the tool group of that name, written from the table of
  note kinds: an idea only when it's worth your time, at most two per reply; an
  action item only for something left for you, with `can_do` true if the model
  could do it with your approval; neither repeated in the reply text, since each
  shows in its own box and the reply ends after the call (except inside a plan step, where notes are kept until the plan ends); and a note tool only
  once it has what it needs from other tools, since it won't see the results of
  anything else called in the same round. After a call, the
  model sees it and its "Shown to the user." answer in later turns, so it knows
  what you were shown. Your standing rules can still shape when it uses them.
- **The system prompt** (`toolsSystemPrompt` in `backend/tools/tools.ts`) is the
  same in every session except its last lines, the working directory and, when
  the `inspect_page` tool is on, the session's own address, so a new session
  reuses another's cached start; those lines have to stay last, the address
  after the working directory since no other session shares it. The address
  exists because `inspect_page` opens a fresh browser every time, and the page
  remembers which chat is open in the browser (`localStorage`), so a plain
  address always shows an empty chat. `#/session/<id>` (`shared/state/sessionRoute.ts`)
  opens that chat and the address stays: it always names the open chat, a chat
  you switch to adds a browser history entry (so the back and forward buttons
  move between chats, saving the one you leave), and the first load, going
  back or forward and a deleted chat's stand-in replace the current entry
  instead. It works on load and when the address changes while the page is
  open. Settings closes back to the open chat's address. An empty new chat
  has no saved file, so its address opens a new empty chat. The line says
  `http://localhost:<port>/#/session/<id>`, with the port the request came to
  and localhost as the host. The tool list, which comes before them, lists
  every tool, even ones that are off, and a
  call to one that's off fails with "turned off in Settings". The line before
  the working directory names your home folder, which is the same in every
  session; without it a model with nothing attached guessed paths like
  `/home/user`. The working directory is fixed by the session's first message:
  if you pick another one later, a chat update says so. Compaction makes the
  model reprocess a short history anyway, so that is when the prompt is brought
  up to date: the next reply makes it again, naming the working directory, the
  persona's text and the project's instructions as they are then.
- **The built-in way of working** opens the system prompt and is now in
  three parts, the same for every user unless a persona replaces the third:
  a fixed start (how the tools, the plan mechanics, the note tools and a
  refused tool are handled: don't ask again after a refusal, and put ideas
  and things left for you in the note tools, not in the reply); a common
  baseline for every persona (with tools on, each said once: a question
  gets answered, and answering includes looking, so it reads, searches and
  runs read-only commands freely while changes, plans and actions wait for
  you; when asked to find something out it looks first, and says it doesn't
  know only after trying, with what it tried; a harmless next look is done
  now, not offered or listed as a gap, and a gap is listed only when it
  needs your decision or something out of reach, with the reason; claims rest
  on what it just looked at, and it says what it checked; find the cause
  before fixing; don't agree just to agree. With tools off: answer a
  question without turning it into a plan, and say what it doesn't know or
  couldn't check, since it can't look anything up); and the persona's own working style
  (see [Personas](#personas)). With tools off it keeps only what still
  applies, and ideas and actions become plain "Idea: …" and bold
  "Your action: …" lines. Behaviour every user would want belongs in the
  start or baseline, not in a rules file.
- **The project's own instructions** come from a file in the chat's working
  directory: `AGENTS.md`, and only that. Other context files (a `CLAUDE.md`, or
  several at once) are not loaded on their own; letting you choose more files
  is planned, and the reader keeps the file names as a list for it. They are the project's own principles, not your
  preferences, and the prompt labels them so: "Project instructions from
  <file> in the working directory. They are the project's own principles, not
  the user's preferences; follow them". They sit after your rules, the tool
  instructions and the plan rules, just before the working directory line, so
  every chat in one project shares the same cached start. They are sent with
  tools on or off. The whole file is always sent, never cut. A chat fixes them at its first reply, like its persona: editing the
  file later doesn't change a running chat, only new chats. An explicit change
  to the working directory mid-chat is the exception: it unfreezes them, and
  the next reply reads the new folder's file (the rebuilt prompt breaks the
  model server's prompt cache from that point on). When a chat fixes
  them, the chat shows "Project instructions loaded: <file>" (and, over 20,000
  characters, a gentle line "Project instructions are long (N characters);
  keeping <file> under 20,000 is recommended"). The lines are drawn once, under
  the first message of the chat's current context (so they are drawn again
  after compaction moves the history start; plan steps and messages answered beside a plan don't), from the instructions the
  session saved. They are never part of the chat update, so nothing in the
  update (thread outcomes, attachments) can make them repeat, and the model
  never receives them; with no file nothing is shown. They are loaded without asking, even from a project you only just
  downloaded. Asking first (trust) is not built yet; the place for it is a
  small check in the reader that for now always says yes.
- **Your rules** tune that and govern the model; tools are only
  helpers under them. They are a plain file, `~/.wicho/rules.md`. You
  edit the file by hand; the model has no tool to add or change a rule. Settings →
  Agent only says where it is. They come right after the persona,
  under a heading that says they are your standing rules, where the
  file is, that they apply in every chat, with or without tools, and that they
  win over the persona and the built-in way of working. Compaction doesn't remove them either: they aren't
  part of the history, and the file is read again on every message. Without
  the file, or with an empty one, there are no rules of your own. The file
  used to be called `instructions.md`: if there is no `rules.md` the server
  copies that one over, once, and leaves the old file alone (so a server
  still running the old code keeps working).
  Unlike the working directory they aren't fixed per session, so a change
  applies from the next message and makes the model reprocess the start of
  that chat once. The model can read the rules (they are in its prompt) but
  cannot change the file.
- **A plan step's system prompt** is built differently at its start, since a
  step is an agent working alone on one step of a plan, with no one to talk
  to mid-step. It is the `step` variant of the tool context (`forSteps`, see
  [How plans work](#how-plans-work)), built by the same `toolsSystemPrompt`:
  - **It opens with the step's working rules** (`stepWorkingRules` in
    `backend/prompt/rules.ts`), the same habits as the chat's built-in way of
    working, reworded where the chat wording assumes a user talking: no
    question-or-request split, no waiting for the user's say-so (the step is
    the say-so for its own work, and makes only the changes it asks for), a
    refused tool isn't tried again another way and goes in the closing reply,
    disagreement goes in the reply, and a scope limit given with the plan
    holds for the whole step. The lines on basing claims, finding the cause
    and looking before overwriting are the very same text as the chat's.
  - **Then the step framing**, a role description of the job (alone on one
    step; asks the user by saying so and stopping; done means the work is
    finished, checked and reported; the plan is not its to change). It lives
    in `content/prompts/plan/step-framing.md`, read by `stepFraming` in
    `backend/prompt/stepFraming.ts`. It is written like a persona but is not
    one: it isn't in `content/personas`, the persona picker or Settings, and
    no persona can replace it. It is read once when a run starts, with the
    rest of the step prompt, and every step and retry of that run uses that
    text (a plan never changes while it runs); an edit takes effect on the
    next run (Run, Continue, or the resume after a restart). If the file is
    missing, empty or unreadable, steps get no framing and still run with the
    step working rules alone; nothing fails and nothing is shown.
  - **No persona and no rules of yours.** The persona and `~/.wicho/rules.md`
    apply to chats only; a step's prompt has neither, not even the "standing
    rules" heading.
  - **Step wording for the tool groups** where the chat's doesn't fit (a
    group's optional `stepInstructions`, used instead of its `instructions`):
    Threads, Todos, Ideas and action items, Disk, Write, Worktrees and
    Terminal. They say what really happens in a step: approvals still pause
    the step until you answer, a denied change isn't retried another way, a
    note doesn't end the step, a worktree is left for later steps. The
    Terminal group's step wording ends with the step's command rule
    (`stepCommandRule`): use `run_command` for a command whose result you
    need (5 minutes in a step, 2 in a chat), a background job only for
    something that keeps running while you work, like a web server, and stop
    every job before finishing. With it, a step gets its own definitions of
    `run_command`, `start_job` (no `when_done`) and `read_job` (with `wait`);
    see "Commands and jobs in a plan step" under the Terminal group for the
    wording and why (a run where steps waited on jobs and checked them over
    and over). Skills,
    Web, Images and Thinking keep the chat's wording. The plan group's
    instructions and `create_plan` are left out, as before.
  - **Kept as in the chat:** the project's instructions (`AGENTS.md`), the
    skills list, the home folder, working directory and session lines, the
    same tools minus `create_plan`, and the per-step user message.

  **The chat's system prompt is unchanged** by any of this, byte for byte, so
  its prompt cache is too (`backend/__tests__/stepContext.test.ts`,
  `rules.test.ts`; the read-once rule in `runStart.test.ts`). **Not built
  yet**, as later layers: moving the step-ending lines (`STEP_NOTES_NOTE`,
  `STEP_STUCK_NOTE` in `shared/harness/plan.ts`) from the step message into
  the system prompt, a replay comparing step runs with and without the
  framing, and an optional rules file just for steps.
- A path the model made up, where neither it nor its folder exists, is answered with an error
  that tells it to use `locate_path` or ask you, for its first two such guesses
  in a session; only a model that keeps guessing is brought to you with the
  prompt for pointing it to the right file. Any call that works starts that
  count over (`runTool` in `backend/tools/tools.ts`).
- **Chat updates** (`chatUpdate` in `backend/tools/tools.ts`) and **notes**
  (`PLANNING_NOTE` in `shared/harness/plan.ts`) both go after your message's text and
  aren't shown, and both are saved with the message, so later requests send
  the same text and keep matching the cache. They differ in meaning: a chat
  update is a fact the next one replaces ("Also attached: a, b", later "Also
  attached: a, b, c"), while a note applies only to its own turn.
- Attaching a folder mid-chat used to rewrite the system prompt and reprocess
  the whole chat. As a chat update it costs only the new message: measured,
  144 tokens processed.
- To see what was sent with one of your messages, click the note icon under
  it.

### Personas

A persona is a way of working the model is told to follow in one chat, kept
as a plain text file that ships with the app. It is the part of the built-in way of
working that suits one kind of job, such as checking your work and planning
before changing files, so it can differ from one persona to another. Tone
and personal preferences still belong in your own rules.

**Design principle: write personas for the job, not for the model's
weaknesses.** A persona describes the role: what the job is, what done looks
like, and what someone in that role cares about. It is not a list of patches
for things a model tends to get wrong, such as guessing or giving up early.
Those patches go stale as models improve, they crowd every chat, and they
make the persona read as a correction instead of a role. A line belongs in a
persona if it would still make sense for a person doing the same job, or for a
different model. When a line is there to fix a habit, say what the job needs
instead (for example, "base claims on what you have just checked").
Habits like looking before saying "I don't know", doing a harmless next look
now instead of offering it, basing claims on what was looked at, and finding
the cause before fixing live in the common baseline, not in personas, so every
persona gets them and none repeats them. A persona that repeats one (for
example "say what you didn't check") makes the model list read-only looks it
could have done, so leave those lines out.

Personas apply to chats only. A plan step gets no persona; it gets the step
framing (`content/prompts/plan/step-framing.md`) instead, written by the same
principle but not a persona and not in the picker (see "A plan step's system
prompt" in [What the model is told](#what-the-model-is-told)).

- **Where they live.** One file per persona, ending in `.md`, in the app's
  `content/personas` folder of the project. They ship with the app and
  change with it, like its code: **Builder** (`content/personas/Builder.md`) is the
  default, **Explainer** (`content/personas/Explainer.md`) explains how things work
  without changing anything, **Reviewer** (`content/personas/Reviewer.md`) checks
  finished work and reports what is wrong without changing it, and a new
  persona is a new file there. Settings → Agent shows the
  exact place. If `Builder.md` is missing or broken, a chat without another
  persona gets no persona instructions (only the fixed start and the
  baseline), and Settings → Agent says why.
- **The file.** It starts with a header between two lines of `---`, then the
  instructions for the model:

  ```
  ---
  name: Reviewer
  description: Reads the code and says what's wrong
  ---
  Instructions for the model, in plain sentences.
  ```

  `name` is required and must be different in each file. `description` is
  what the picker shows. Header lines the app doesn't know are ignored, so
  files written for a later version still load. A file with no header, no
  name or a name already taken is skipped, with a plain message in
  Settings → Agent and under the picker.
- **Picking one.** When there is more than one persona, a small picker on an
  empty chat, in the message box's bottom row, lists them with their
  descriptions, starting on your default. With only Builder there is nothing
  to choose, so it doesn't show. Settings → Agent has the control for the
  default, which starts as Builder; if the default names a persona that no
  longer exists, Builder is used and a message says so.
- **Fixed once the chat starts.** The persona is saved with the chat by name
  and can't change once the first message is sent; the picker becomes a
  read-only label. In a long chat much of what was said depends on the
  persona, so a different one would no longer make sense. To work another
  way, start a new chat. A thread that runs a plan takes its chat's persona.
- **Edits wait for a compaction or a new chat.** At the first reply the chat also keeps
  the persona's text as the system prompt has it. Changing the file then
  doesn't change a running chat's prompt, which would make the model
  reprocess the whole chat (and, on Claude, write it to the cache again).
  The change reaches a chat when it is compacted, which brings the prompt up
  to date anyway, or in a new chat. If the persona's file is gone by then, a
  chat update says the chat now works as Builder.
- **Order in the system prompt.** The fixed start, the common baseline, the
  persona, your standing rules, then the tool help, your home folder, the
  working directory and the session line. Your rules say they win over the
  persona. With tools off the persona is left out: personas are written for
  a model with tools.
- **Limiting tools.** A persona can name the tools it may use in a `tools`
  header line, separated by commas, for example
  `tools: read_file, grep, run_command`. With no `tools` line the persona may
  use every tool, as Builder does. Explainer has the read-only tools (listing
  folders, reading files, finding files, searching files, locating a path,
  searching the web, opening a page, and reading or summarizing a thread).
  Reviewer has those plus running commands. A name that isn't a real tool is
  dropped, with a plain message in Settings → Agent and under the picker, and
  the persona still loads.
  - **What happens on a refused tool.** The limit is applied when the model
    calls a tool: a tool outside the persona's list returns a plain error
    naming the persona and the tool, in the same way as a tool you turned
    off in Settings. The persona's text is followed by one line naming the
    tools it may use, so the model isn't surprised. A persona with no list
    adds no such line.
  - **Always allowed.** The two note tools, for ideas and action items, work
    in every persona, because the baseline tells every persona to use them.
  - **The model's tool list is not changed.** The list of tools sent to the
    model stays the same for every persona, because it sits at the start of
    every request and a change would make the model reprocess the chat. The
    limit is only applied when a tool is called.
  - **Limit of running commands.** The app can't tell whether a command
    changes things. Reviewer may run commands, for example to run the tests,
    and relies on your approval of each command to stop one that changes
    something. Explainer has no command tool.
  - **Needs tools.** A persona applies only with tools on. With tools off
    the persona is left out of the prompt, and the picker says personas need
    tools instead of offering a choice that would be ignored.
- **Not built yet.** Customizing a persona outside the app's folder; a
  persona choosing its own model; named groups of tools in the `tools`
  line; and personas from a project folder.

### Skills

A skill is a folder of instructions the model can open when a task matches.
You write them; the app only reads them. How to write one, and what a good
one looks like, is in `docs/skills.md`; this section is how the app treats them.

- **Layout.** Each skill is a folder with a file named `SKILL.md` inside
  a source folder, for example `~/.wicho/skills/pdf-forms/SKILL.md` in the
  user's usual source folder `~/.wicho/skills`. The folder can hold other
  files for the instructions to point at. A project can be another source
  folder, below.
- **Header.** `SKILL.md` starts with a block between two lines of `---` with
  a `name` and a `description`. Everything after it is the instructions.
  Other header fields are ignored.
- **A file that can't be used** (no header, no name, no description, or a name
  another skill already has) is skipped, and Settings says why. The first
  folder in the list wins a duplicate name. A missing skills folder just means
  no skills.
- **How the model uses them.** The system prompt lists only each skill's name
  and description. When a task matches, the model opens the skill with the
  `load_skill` tool, which needs no approval and returns the instructions and
  the skill's folder so it can read the other files there. With no skills, the
  prompt is unchanged.
- **A project can carry its own.** A `.wicho` folder inside the chat's working
  directory is read as well, holding its skills in `.wicho/skills` the same
  shape as the user's own folder, so a project's skills are versioned with its
  code, like `.wicho/skills/restart-server/SKILL.md` in this repository. The
  working directory does not have to hold an instructions file: any folder a
  chat works in can carry skills. The user's folder is read first, so it still
  wins a name a project skill also uses. A project's skills are shown nowhere:
  Settings reads the user's folder only, so a project skill with a broken
  header, or one skipped for a duplicate name, is reported nowhere and can
  only be noticed by running a chat in that project and seeing the skill
  missing.
- **Where to see them.** Settings has a read-only Skills list with the folder
  and any skipped files. It shows the user's skills only, since no chat is
  open to say which project to look in.
- **Not built yet.** Skill folders outside these two (the list is ready for
  more), running scripts from a skill, and MCP.

### How a skill reaches the model

One path, end to end, so "how are skills loaded" has one answer. The pieces
are `backend/prompt/skills.ts` (the folders, the reader and the tool),
`backend/tools/tools.ts` (the prompt) and `shared/harness/` (the working
directory the chat carries).

1. **A skill is a folder with a `SKILL.md` in it**, inside a source folder.
   The folder may hold other files for the instructions to point at.
2. **The source folders are read in order.** The user's skills folder comes
   first, then the chat's own working directory's `.wicho/skills` subfolder,
   the same shape as the user's own folder. The
   order is the list in `skillSources`; a later place to look is another entry
   there.
3. **The working directory is the chat's.** It comes from the chat's stored
   setting, is fixed at its first reply (`shared/harness/runnerReply.ts`), and
   is never the server's own folder, so two chats in two projects get their own
   skills. It travels with every tool call, so a skill opened halfway through a
   reply reads the same project the prompt was built with. A chat with no
   working directory set reads only the user's folder.
4. **The prompt builder asks the reader.** `backend/tools/tools.ts` asks
   `skillSources` for the folders, hands them to `loadSkills`, and puts what
   comes back into the system prompt through `skillsPromptText`. Each skill
   goes in as one line of its name and description; its instructions stay out.
5. **The model opens one.** `load_skill` (`backend/prompt/skills.ts`) reads
   the same folders again for the chat's working directory and returns the
   instructions plus the folder, so the rest of the skill's files can be read
   with `read_file`.
6. **A name already taken is skipped.** If an earlier source has a skill with
   the same name, the later one is skipped and Settings says so in a plain
   message. The user's folder is read first, so a personal skill always wins a
   project's.

Tests: `backend/__tests__/skills.test.ts` (the folders in order, the project
folder needing an absolute path, duplicates skipped, the user's folder
winning), `backend/__tests__/skillsPrompt.test.ts` (the prompt lines), and
`shared/__tests__/toolCallPromptDir.test.ts` (the working directory rides along
on every tool call).

## How plans work

Small models often say they're done when they aren't. A plan makes the work
visible and checked: the model writes the steps, chat runs them one at a time,
and a step only gets its checkmark when a separate check agrees it's done. The
code is in `shared/harness/` (`plan.ts` for the prompts and the check, `agent.ts`
for `runPlan` and the turn loop), the plan card in `frontend/components/plan/PlanView.tsx` (each
step's row is `frontend/components/plan/PlanStepRow.tsx`), and `backend/tools/plan.ts`. The logic in `shared/harness/` has no React and is tested with
vitest (`npm test`).

A plan never changes while it runs: a plan step is not given `create_plan` at
all, a stray call during a run is refused with an "Error:" result, and the plan
changes only when the user talks to the model in the chat (see "Running a plan"
and "Principles: full wording").

### When a plan is made

- Planning is on whenever the **Plan tasks** tool is on in **Settings →
  Tools** (it is by default); there is no switch for it in chat.
- With it on, nothing forces a planning turn and no reply is limited to
  reading. **The model decides by size**: simple work that can be done in one
  go (one small change, or a command or two) is done right in the chat; work
  that needs several steps, touches
  several files or needs checking along the way becomes a plan. If the model
  starts and finds the work bigger than it looked, it stops and makes a plan.
  Questions need no plan. On llama.cpp a main-chat reply thinks on its first
  request when its thinking level is not None, like any reply; Claude thinks whenever its model
  supports it.
- **How "size" is judged.** It is the model's judgment, not a count: the
  rule's "a command or two" is an example, not a threshold. The model weighs
  four things. What it can foresee: does it know the whole job up front, or
  does each step depend on what the last one finds? What is unknown: does it
  have to look around before it knows what to do? The blast radius: is the
  change small, local and easy to undo? And the verification: does a quick
  look (a `git show --stat`, a build) prove it worked, or does it need tests,
  measuring or a long check? Work that is foreseeable, has nothing to find
  out first, is easy to undo and is proved by a quick look is done in the
  chat. If any of those flips, it becomes a plan. A history rewrite of many
  commits, with reordering that can conflict and a diff to prove the code is
  unchanged, is plan-sized; folding one file into the newest commit is not.
  Misjudging happens in both directions, the common one being work that
  starts small and grows over several rounds; the rule says to stop and make
  a plan once that is clear. If this needs tightening, the rule can be given
  concrete limits (for example, more than three commands or edits means a
  plan) in the Builder persona's file, and Make plan is the way to correct a
  call in the moment.
- **Where the size rule lives.** The rule is part of the Builder persona, so
  the model reads it in the system prompt at the start of the chat, not with
  each message. It names two levels. **Light** is simple work that can be done
  in one go (one small change, or a command or two): the model does it in the
  chat, unless you asked for a plan. **Standard** is work that needs
  several steps, touches several files or needs checking along the way: the
  model writes a plan and stops. If a Light job turns out bigger than it
  looked, the model stops and makes a plan. Since
  the persona is fixed for the chat, the rule is too, and the start of the
  prompt stays the same from message to message. A persona can set its own
  rule by saying it in its own file; another persona may size work
  differently or not at all.
- Your message gets a short note, sent to the model after it but not shown.
  It only says: "If this message is a question or otherwise doesn't change
  files, just answer it, and don't mention plans." It no longer repeats the
  size rule. The question case is said on its own: led by "only plan", the
  model began its answers with "This is a question, not a file change
  request", replying to a note you never see. The app can still add custom
  rule text after that line, but nothing supplies any yet.
- The model is offered every tool in the main chat, and none is refused for
  being a write. Commands and file changes reach the normal approval prompt,
  so nothing runs or changes without you. A message answered while a plan runs
  (`backend/sessions/aside.ts`) gets the same normal tools, but it never stops
  to ask: an approval it would need is turned down, so it never competes with
  the plan's own prompts.
- **Command prompts in the main chat** are labelled. `run_command` has an
  optional `read_only` argument the model sets to true only when the command
  just looks and changes nothing (`git log`, `git status`, `git diff`, `ls`,
  `grep`, `cat`). The prompt shows it next to the "Why" line as **Looks
  only**, **Changes things**, or **Not stated by the model**. The label is the
  model's claim, not a check: the prompt still appears either way, and
  nothing is blocked by it.
- Every approval prompt (a command, a file change, a worktree being removed)
  offers **Allow**, **Deny** and **Make plan**, and so do the two questions
  about a path (one to allow, one to find). Make plan runs and writes nothing:
  the model's tool result says the user wants this as a plan, so it calls
  `create_plan`, includes this command, change or removal in the steps when
  they are asked for, and stops. It is how you turn simple work into a
  plan when the model chose to do it in the chat. The button shows while the
  open run is a chat turn (`canMakePlan` in `frontend/state/approvalWhy.ts`). Approvals
  of a plan's own run, and the ones in a thread's notes, have only Allow and
  Deny. The server never refuses a Make plan answer.
- Why it's done that way: llama.cpp reuses its cache for the part of a
  prompt that matches the last one from the start. Putting the note in the
  system prompt, or offering fewer tools, changed that start, and the server
  reprocessed the whole chat on every message (measured: about a minute
  for a 40k-token chat, at ~700 tokens/s). The note is saved with your
  message, so later requests send the same text and keep matching.
- What happens next is the model's choice:
  - **It calls `create_plan`**: the app writes the handoff summary, then the
    steps (see "How a plan is made" under [Running a plan](#running-a-plan)),
    and the steps show as a checklist with **Run**, and nothing has changed
    yet. A new plan replaces an unfinished one
    before it, except that a step with exactly the same text keeps its
    status; a finished one stays (see [Where plans show](#where-plans-show)). The
    turn ends as soon as the plan lands, with no reply after it: told to go
    on, a small model kept rewording its plan instead (16 `create_plan`
    calls in one turn, each slightly different, so the repeat guard never
    fired). A plan whose steps weren't written (say, three refused answers)
    doesn't end the turn, so the model can try again.
  - **The model explains the plan in plain words first.** The tool's
    instructions (`planInstructions` in `backend/tools/plan.ts`) tell it to write two
    or three plain sentences before calling `create_plan`, as if to someone who
    hasn't read the code: what is wrong or missing as you see it, what will
    look or work differently afterwards, and what stays the same, with no file
    or internal names unless you used them. That text is the chat message above
    the plan card. The plan's one-sentence summary (written in the steps turn)
    says the same effect, and step summaries use everyday words. The
    step-writing guidance is not in these instructions any more: it is in the
    steps turn's own instruction. The instructions and the
    "Plan saved" result also ask for a plain wrap-up after saving, pointing at
    the plan; but because the turn ends as soon as the plan lands (above), the
    model gets no round to write it, so the explanation before the call is the
    one you can count on.
  - **It does the work in the chat**: it calls the tool, you get the
    approval prompt, and nothing happens until you allow it.
  - **It answers instead**, which is what it should do for a question: you
    get the answer and no plan. A small model may still plan something
    simple, or do in the chat something it should have planned; **Make plan**
    and **Deny** are there for that.
- Messages that don't get the note: **Resend** of a failed message, and the
  "Do step" messages chat sends while running a plan. With **Plan** off, the
  system prompt still suggests a plan, but the note isn't sent, and small
  models usually don't write one.

### How many steps

- **The model decides**, when it writes the steps in the steps turn. Its only
  guidance is that turn's instruction
  (`content/prompts/plan-steps-instructions.md`): each step is "one change
  that can be made in one turn, written so someone could check it from the
  diff alone", and a step that means "build the entire complex thing from
  scratch" is not one turn: the model is told to split it into pieces, each
  with its own check.
- **Limits**: at most 12 steps, and none empty. An answer over that, or with a
  step missing its text or summary, is refused with an error such as "at most
  12 steps; merge some", and the model is asked again within the steps turn
  (3 requests at most); after that, no plan is saved.
- **Guidelines, not limits**: a step's text should be at most 600 characters, a
  step's summary at most 80 and the plan's summary at most 200. The model writes
  every character, so going over does not lose the plan: it is saved, and the
  model's result mentions which field was long. Only a runaway is refused: a
  step text over 3000 characters, a step summary over 400 or a plan summary
  over 1000. The `plan.over_guideline` log line (see "The server's log") is
  written by `write_plan_steps`'s server-side check (`logOver` in
  `backend/tools/plan.ts`); the steps turn reads the answer itself with
  `readPlanSteps` and doesn't run that check, so for now the line isn't
  written when a plan is made. A plan whose steps weren't written, and that
  the model doesn't retry, shows under the reply as "The plan wasn't saved:
  …".
- **Summaries**: every step also has a short `summary`, a to-do line of about
  8 words (aim for 80 characters at most) such as "Make a stuck step retry twice", in
  everyday words, and the plan must have a one-sentence summary of its own, its
  goal, that says what will be different for you; a plan without one is refused
  with an error telling the model to write it, and nothing is saved. The card shows the
  summary as the step's main line, with the full instruction at the top of the
  step's details (click the step to open them; they also show what happened);
  the model still gets the instruction when the step runs. Plans saved before
  summaries show the whole instruction instead, and the details have nothing
  extra to show for it. A step with no summary, or one over 80
  characters, is refused like any other limit.
- **You**: before or between runs, hover a step to edit its text or remove
  it. There's no way to add a step yet; ask the model for a new plan instead.
- Nothing checks the plan's size. A plan with one big step gets one check at
  the end, which loses most of the benefit.

### Running a plan

- **Run** on a plan that hasn't started (no step has run yet) doesn't run it
  in this chat. It moves it into a new nested session and runs it there (a
  thread); you stay in the chat, and the note appears where the plan was. Click
  the note to watch the thread. The thread's first message is the plan's goal
  sentence (the plan summary); if the plan has none (a plan saved before
  goals were required), it is "Run the plan below." Your own messages never
  reach the steps, not even the last one, and neither does the goal: a step is
  told no task line, because a plan-wide goal lets a step drift to the whole
  job instead of doing its own instruction. The goal is still required, shown on
  the plan card, and used for the thread's title and first message. So the plan
  context must carry what you asked for: the
  requirements, constraints and choices a step would need, gathered across
  every message you sent, not only the last one — and any choice the plan
  itself made has to be labeled as such, so the model's own decision never
  reaches a step as something you asked for. The thread gets that
  first message, the plan context and the plan, but not the rest of the chat.
  It has the same working
  folder and model, and is titled from the plan summary until the model names
  it. The chat you left keeps a note where the plan was (see
  [Where plans show](#where-plans-show)). A plan started inside a nested
  session makes its thread under that same session.
- **Continue**, **Restart** and **Answer and continue** on a
  plan that has started run it where it is. Only a first **Run** moves to a
  thread.
- A plan keeps running when you leave its session, and when you close or
  reload the page. Switch to the parent or any other session and chat there;
  the plan runs on in the server (see
  [Running in the background](#running-in-the-background)).
- **Run** (or **Continue**) runs the first step that's pending or not done,
  then the next, until every step is done or one stops. The run moves to the
  next step only after a **done** one, and a step is done only when its own
  reply reported `finished: true` with `report_step_result` (and, with the
  step check on, the check agrees; see "Who marks a step done"). Any other
  ending, with the check on or off, leaves the step not done and stops the
  run on it: a blocked report (**waiting**), no report after one reminder
  (**failed**, `noResult`), a failed check command or check (**failed**), an
  error, Pause or a restart (back to **pending**). The next step never starts
  on top of it. A disputed step (**?**)
  waits for you, so there's no **Continue** until you press **Mark step N
  done** or **Rerun step N** at the bottom of the plan (the step's hover
  toolbar does the same).
  A step that asked you something (**waiting**, shown with a help icon: a
  blocked `report_step_result` or a recovery round's `ask_step_question`)
  also stops the plan, but it counts as unfinished: answer it (below) or
  press **Continue**, which reruns it without an answer.
- Each step is one turn: chat sends "Do step 2 of 4: …" with the plan so far,
  and the model works on that step only, with its tools except the plan
  tool: a step's request has neither the `create_plan` definition nor the
  plan instructions text, since a running plan can't be changed (see "Who marks
  a step done"). The server builds that step list only when asked (`forSteps`
  in the tool context request, sent when a run starts; the answer's `step`
  field), and the page's own request doesn't ask.
  The step list differs from the chat's, so a llama.cpp prompt cache is shared
  between steps but not between a step and the chat. The step's system prompt
  also opens differently (step working rules and the step framing, no persona,
  no rules file; see [What the model is told](#what-the-model-is-told)). Every step's prompt also
  ends with `STEP_STUCK_NOTE` (`shared/harness/plan.ts`): when the work is
  finished and checked, call `report_step_result` with `finished: true`, on
  its own, then write the closing reply; if the step can't be done as
  written or needs the user's choice, call it with `finished: false` and a
  `question`, change nothing more and say why; "The plan is not yours to
  change." It used to say "ask the user what to do in your reply", and a
  step that asked in words was counted done. This is the only place a step
  is told so: the step framing leaves it out, so the rule sits next to the
  task and is never said twice.
- Each step always starts with a **fresh context**; there is no setting for
  it: the model gets the step, the
  plan so far (earlier steps ticked, each with its title and the result it
  ended with; the current step unticked; later steps not shown), the plan's
  background note (`context`), with no task line (neither the plan's goal
  nor your last message),
  the files earlier steps changed (to
  read what it builds on), and the step's own turns, retries included, but
  not earlier steps' turns or the planning discussion. Every step ends with
  a short result (3-4 plain lines: paths, decisions, test outcome) so the
  next step knows what was done; results are passed on whole, never cut. With all of it, long
  plans filled the 64k context every step or two. Nothing is cleared: after
  the plan, your next message sends the session as usual. (An older settings
  file may still hold a "fresh context for each plan step" choice; it is
  ignored.)
- **How a plan is made: one call, the summary first, then the steps.** The
  model calls `create_plan` once, with no arguments (it carries no steps;
  anything it sends is ignored, not refused). Inside that one call, once the
  round's calls all have results (`makePlan` in `shared/harness/agent.ts`),
  the app:
  1. asks for the **handoff summary** of the conversation (one model turn,
     below);
  2. asks for the **steps**, with the chat and that summary in view (a
     second model turn, offered only the answer tool `write_plan_steps`);
  3. **saves the plan** (or proposes it, for a plan that is underway), and
     only then do the card and **Run** appear.

  While the two turns run, the model's `create_plan` call has the result
  "Plan requested: …"; afterwards that result is replaced by what came of
  it: "Plan saved: N steps." (which ends a main-chat reply, as before), the
  "Proposed, not made" text, or an `Error:`. The live line says "Writing the
  handoff summary…" during the first turn and "Writing the steps…" during
  the second. The cost is the same two model calls as when the summary was
  written after the save, in the other order.

  **Why this order.** Measured on two recorded chats where the old flow
  (steps first, summary after the save) had written a wrong plan, 3 runs per
  arm, qwen4 and Claude Opus 5.5 writing the plans
  (`/tmp/plan-ab/results.md` at the time). In the chat where you had said
  the dangerous-command patterns move out of the app into the project's
  `.wicho` file and the model restated them as shipped defaults, Opus's
  plans followed your words 0 of 3 times with the old order and 3 of 3 with
  the summary first; the summary-only variant (steps written from the
  summary without the chat) also scored 3 of 3 but sent the writer looking
  through code first in 8 of 12 runs, so the chat stays in view. With the old
  order every summary already said your words win, yet every plan's steps
  still built the patterns into the app, and **step models follow a step's
  text over the plan's context when the two disagree** (both models, read in
  their thinking). So a correct summary stored only as context doesn't
  rescue wrong steps: the summary has to exist before the steps are
  written. Not fixed by this: qwen4 stayed 0 of 3 in every order, because
  its own summaries rarely said that your words win. The other chat (approved
  pseudo code reaching the steps) was 3 of 3 in every order, carried by the
  stored summary.

  **The steps turn** (`planStepsInReply` in `shared/harness/agent.ts`) sends
  the reply's own request with the chat, the summary turn's messages (when
  there is a summary) and the steps instruction, and offers only
  `write_plan_steps` (`PLAN_STEPS_TOOLS` in `backend/tools/plan.ts`, an
  answer tool offered only in this turn: never in a chat's tool list, never
  to a plan step; the server hands it over as `answerDefinitions.planSteps`,
  and `runnerReply.ts` passes it on for chat replies only). Its fields are
  the ones `create_plan` used to carry: `summary` (the goal), `steps` (each
  with `summary` and `text`) and optional `context`, checked by
  `readPlanSteps` (`shared/harness/plan.ts`). The step-writing guidance
  lives in that turn's instruction, `content/prompts/plan-steps-instructions.md`,
  read on each use by `backend/prompt/planStepsInstruction.ts` and handed
  over through the Host (`planStepsInstruction`), like the handoff wording.
  It tells the model to write the steps from the chat and the summary it
  just wrote, that your own words win over any restatement, and not to
  contradict the summary. A call to another tool, an answer whose fields
  are refused, or a reply with no call is told what to fix and asked again,
  at most `MAX_PLAN_STEPS_ROUNDS` (3) requests. Its messages are marked
  `handoff` (plus `handoffSteps`, so the live line can tell the turns
  apart): not drawn in the chat and left out of every later request.
  A `write_plan_steps` call anywhere else changes nothing
  (`PLAN_STEPS_ELSEWHERE`), and a second `create_plan` in the same round
  does nothing.

  **When something fails:**
  - **The summary fails** (below): the steps turn still runs, and the stored
    context starts with the plain failure line.
  - **No valid steps come back** (the instruction or answer tool missing, a
    failed request, a reply cut at its limit, the reply stopped, or three
    tries without a valid answer): nothing is saved, both turns' messages
    are taken back out, and `create_plan`'s result is "Error: the plan's
    steps weren't written (why), so no plan was saved. …". The reply goes on,
    so the model can call `create_plan` again or tell you; if it doesn't, the
    reply shows "The plan wasn't saved: …" under itself.
  - **A plan step or a running plan:** `create_plan` is refused with
    `PLAN_RUNNING_REFUSED` before either turn runs, even when no plan is
    running at that moment (a step can never save a plan).
  - **A plan already underway:** the same two turns run, and the new steps
    become a proposal, not a saved plan; the summary written for it is
    discarded and the proposal stores no context, as before.
- The plan's stored context (what every step gets in place of the chat) is
  written in two parts:
  - **The handoff summary**, the first turn inside a `create_plan` call,
    written before the steps, so it is on the card before you press Run.
    Its wording lives in
    `content/prompts/plan-handoff-instructions.md`, read on each use by
    `backend/prompt/handoffInstruction.ts` and handed to the harness through
    the Host (`handoffInstruction`), the same way the compaction wording is.
    It asks for these headings, leaving out any with nothing under it:
    **Goal**, **What I explicitly agreed to** (only what you approved, chose
    or confirmed in your own words, from any message, with approved code,
    pseudo code, wording and lists copied word for word, in full, typos
    included, and the message it came from), **Proposed by you, not
    confirmed by me** (everything the
    model proposed, restated or filled in that you didn't explicitly
    approve, including details added when playing your words back; silence
    is not agreement, and each item is an open question, not a
    requirement), **Where my words and your restatements differ** (your
    exact words next to the model's restatement, especially where things
    live, what moves where and what gets deleted; your words win),
    **What I rejected**, **Where we are** and **Exact details**. It ends by
    asking the model to say what it checked and what it only assumed, to use
    no tools and to start no work. Why a separate turn: in replays of a
    recorded plan, a word-for-word rule in the plan instructions kept pseudo
    code but still filed the plan's own cleanup as your constraints every
    time; the separate summary turn kept the pseudo code word for word,
    gathered requirements from scattered messages and put the cleanup under
    the model's own choices. Why the "not confirmed" and "differ" headings:
    in replays of a chat where you said dangerous commands move out of the
    app into the project's `.wicho` folder and the model restated it as
    shipped defaults (you didn't object), plans written from the earlier
    summary built the patterns into the app 4 of 4 times; with these
    headings the summaries flagged the mismatch more often (3 of 3 in one
    run, 1 of 3 in another) and kept your typos, and plans more often named
    the conflict as their own unconfirmed decision; wording alone did not
    make plans follow your words reliably (5 of 5, then about 1 of 8). A
    separate "My requirements and corrections" heading was tried on top and
    made summaries hedge, so it is left out.
  - **The plan writer's notes.** The model's own `context` field from
    the steps turn's `write_plan_steps` answer (decisions, constraints and details each step needs, with
    the plan's own decisions labeled apart from what you stated) follows the
    summary under the heading "## The plan writer's notes", or is left out if
    the model gave none.
  
  The summary turn runs like a compaction inside a reply (`handoffInReply` in
  `shared/harness/agent.ts`, rules in `shared/harness/handoff.ts`): the
  instruction as a message through the reply's own request, tool calls
  refused, the compaction's output limit. It is not a compaction: the
  history start never moves. Its request and summary are marked `handoff`,
  are not drawn in the chat (the live line says "Writing the handoff
  summary…" meanwhile), and are left out of every later request; the summary
  reaches the steps turn as part of its request, and the plan's steps only
  through the stored context.
  **If it fails** (no instruction or one that can't be read, a failed
  request, a summary cut at its limit, no text, the reply stopped), its
  messages are taken back out, the steps are still written, and the stored
  context begins with one plain line, "The handoff summary failed (why), so
  this is only the plan writer's own context.", followed by the model's
  notes; it is never silent. A plan step and a side question never get
  either turn (their `create_plan` is refused before it runs); a proposal for a plan already under way gets both, but stores
  no context, as before.
  The stored context shows in the plan card behind a quiet "Context" line at
  the top, closed until you click it.
- Then chat runs the **check command** of the working directory, if it has
  one, once the plan has changed files. It's set per folder in **Chat
  settings**, in the Working directory section (for this repo,
  `npx tsc --noEmit -p .`), and kept for that folder in every session.
  Attached folders' check commands don't run. It runs without asking, unlike
  `run_command`: you typed it, and the model can't change it. It comes
  first because a failing typecheck or test is a fact, where the check
  below is a model's opinion, and its output says exactly what to fix:
  - **Fails**: the model gets the output ("After step 2, the check command
    `npx tsc --noEmit -p .` failed: … Fix what it reports") and one turn to
    fix it, and the command runs again. Still failing, the step gets ✗ with
    the first lines of the output, and the plan stops. In the first test,
    after a step that changed a tooltip, a planted type error elsewhere
    failed the command; the model fixed it from the output, and the step
    passed in 33 seconds.
  - **Passes**, or no folder has one: on to the check below. The command
    runs again after the check's retry, if there is one, since that may
    change files too.
  - A command that can't be run at all (the server failed) shows as an
    error and doesn't stop the step: it isn't the model's to fix.
- Then chat **checks** the step: a separate conversation with the model,
  with only the read-only disk tools (`read_file`, `grep`, `find_files`,
  `list_directory`), given the step, the changes made during it (for each
  change you approved, the diff you saw; each change cut at 12,000
  characters, all of them at 24,000), the reply, and **every file any step of
  the plan wrote or edited, in any run, as it is now**.
  - Files go in its first message whole while they fit in a quarter of the
    model's context (its context size from the server, or 32,000 tokens if
    it's unknown, at about 4 characters a token), the step's own first, then
    other steps'. The rest are listed, and it reads what it needs. It gets up
    to 8 rounds of reads, then answers without tools.
  - Whole files and reads, because diffs alone misled the check: a hunk hid a
    function's first line, so its parameter looked undefined, and a rerun's
    changes were only its fixes, so a route the first attempt wrote looked
    missing. Code that's there counts, whoever wrote it. Other runs and steps
    count too: a step whose work was already done (by a rerun, or by an
    earlier step) changed nothing, and the check, seeing no file, said the
    file was never created.
  - What the step's commands and reads printed, clipped to the end like the
    recovery prompt's (about 3,000 characters; left out when the step ran
    nothing). Command output counts as evidence: a test run, a git listing or
    a page measurement. Without it, a step whose proof was a command's output
    (a measured 16px, a commit listing) had no evidence the check could see
    and was marked failed although the work was done and committed.
  - Tools, because a check that only gets what fits couldn't judge big
    files: every step of a refactor touching `Chat.tsx` (~25,000 tokens) was
    "too big for the check", even one that only changed imports, and the plan
    stopped there. Nothing in it knows about languages; the check decides
    what to read, the way a stronger model would.
  - Its reads go through the same rules as the model's (attachments only,
    never the settings file), under a chat id of its own (`<chat>:check`), so
    they don't count as read by the model for the read-before-edit rule.
  - **Its answer is a tool call**, `report_step_check` (`done` boolean,
    `missing` required when it is false, `reason`; `backend/tools/stepCheck.ts`,
    read by `readStepCheck` in `shared/harness/plan.ts`). It is offered beside
    the reads in every check round, and alone in the last round once the 8
    reading rounds run out (`REVIEW_ANSWER_NOW`). The call counts only when
    it is alone in its round and its fields read cleanly; one beside a read
    is answered "counts only on its own", a bad one with what to fix. Words
    in the check's text decide nothing: it once wrote DONE, then quoted
    "isn't done". A round that had to answer and didn't (text only, or the
    last round without a good call) gets one reminder
    (`REVIEW_ANSWER_MISSING`, the answer tool alone); a second miss is not
    done, with "the check gave no answer: " and what it wrote. A run whose
    server sent no answer tool (`step.answerDefinitions.stepCheck`, handed
    over as the run's `checkAnswerDefinitions`) can't say done either.
  - On llama.cpp the check uses the model's **Thinking** level
  (every request, like any step), and works much better with it not None; Claude
  thinks on each of its requests, with the message's effort when its model
  takes one.
  - **The setting.** Settings → Agent → **Plan step replies**, just below the
    Verification loop, has a **Check model replies to determine if the step
    is done** switch: the check judges each of a step's replies when it ends,
    not the step after it's over. It's on by
    default. The preference `stepCheck` stores the id of a step check kind
    from the server's list (`backend/sessions/stepCheckKinds.ts`): today
    `off` and `modelCheck` (the check described here). The server sends the
    list with the preferences answer as `stepCheckKinds` (id, label,
    description) and accepts only ids in it; the page draws it as a switch
    while the list has one kind besides `off`, as a picker once it has more,
    and draws nothing when the answer has no list. A settings file without
    the key, or with an id the server doesn't know, reads as `modelCheck`,
    so older files behave as before. A run reads the setting when it starts
    (`backend/sessions/runStart.ts` turns it into the run's `checkSteps`; a
    run that isn't given it checks), so changing it doesn't affect a run
    already going. To add a kind, add an entry to the list and handle its id
    there.
  - **Turned off**: the model isn't asked. A step counts as done when its
    reply ended without an error and reported `finished: true` with
    `report_step_result` (below); the setting alone never makes a step done.
    A reply that ends in an error, or is cut off by Stop or Pause, leaves it
    pending. The folder's check command above still runs and still fails a
    step the same way. No retry, dispute or recovery round follows, since
    those only start after the check says a step isn't done. A reply that
    ends its reasoning without a tool call or a reply is handled by the turn
    loop the same way with the check on or off ("When a round ends on
    reasoning alone" below): asked again once, and the step fails if it
    happens again.
  - **The step's own report**, with the check on or off, comes first
    (`runPlan` in `shared/harness/agent.ts`). A step reply with no
    `report_step_result` call that counts is asked once more
    (`stepResultMissingPrompt`); still none, and the step fails with
    `NO_RESULT_STEP_NOTE` and a `noResult` stop (Continue picks it up, with
    "Your last attempt ended without reporting whether the step finished."),
    and the run stops. A report with `finished: false` sets the step
    **waiting** with its `question` as the note, and the run stops, without
    the check command or the check. The same holds for the step's later
    replies (the fix after a failed check command, the dispute retry, a
    recovery round, where `ask_step_question` asks too): a blocked report
    waits. Only a `finished: true` report goes on to the check command and
    the check. Before this, with the check off, any reply that ended without
    an error counted as done: in chat 938e5d70 a step that wrote "Step 2 is
    not done — I stopped to ask" was ticked off and the plan moved on.
- **Not done**: the model gets one retry, which starts by asking whether the
  check is right. The check is a model too, and it gets things wrong: seeing
  only diff hunks, it once called a function parameter "undefined". A small
  model told it failed tends to agree and "fix" what isn't broken. So the
  retry asks it to read the files with `read_file`, quote the lines that
  settle it in a code block, fix the step if it isn't done, and then answer
  by calling `report_step_verdict` (`disputePrompt` in
  `shared/harness/plan.ts`; the tool is `backend/tools/stepVerdict.ts`). The
  call has two booleans, asked apart, and a reason: `check_was_right` (the
  step wasn't done when the check ran) and `step_done_now` (done after any
  fix), plus `reason`, one sentence under 300 characters. The tool refuses
  a call with a missing or non-boolean field or no reason, saying what to
  fix. It replaced a `STEP DONE` / `STEP NOT DONE` line that meant two
  things: a model wrote "The check was right", fixed the step and ended with
  `STEP DONE` meaning "done now", which read as "the check is wrong". Words
  in the reply decide nothing now; only the call does (`weighDispute`).
  - **An answer tool**: it is offered in this reply only (and its one
    reminder), never in chat or a step's other replies, isn't listed in
    Settings and can't be turned off there (`onlyIn` on its spec; the server
    sends it as the step's `answerDefinitions`, and `runnerReply.ts` adds it
    to the reply with `answers: "stepDispute"`). With the step check off,
    there is no failed check, so it is never offered. The step check has
    its own answer tool the same way, `report_step_check` (`done` boolean,
    `missing` required when it is false, `reason`; read by `readStepCheck`,
    `onlyIn: "stepCheck"`), offered only in the check's own model calls
    (above), and so do recovery replies, `ask_step_question`
    (`onlyIn: "stepRecovery"`, below). Every plan step reply, whatever else
    it answers and with the step check on or off, also gets
    `report_step_result` (`backend/tools/stepResult.ts`, `onlyIn:
    "stepResult"`): `finished` boolean, and `question` (under 400
    characters) required when it is false and refused when it is true. It is
    how a step says it finished or is blocked with a question for the user;
    `runnerReply.ts` adds it to every plan step request, right after the
    step's tools and before the reply's own answer tool, and never to a
    main-chat reply or the check. It counts the same way
    (alone in its round, accepted, last wins; `stepResult` in
    `shared/harness/plan.ts`); no call that counts is never "finished".
  - **The call counts** only when it is alone in its round (the only tool
    call in that model call) and the tool accepted it; the last such call
    wins. No call that counts: the model is asked once more
    (`verdictMissingPrompt`). Still none: no verdict, which is never "done":
    the check looks again, as for "check right".
  - **Check right** (or no verdict): it fixes the step, and the step is
    checked again. Still not done, and the step gets up to **2 recovery
    rounds** (below) instead of stopping the plan.
  - **Check wrong**, with evidence: it read files during the step (in the
    step's turn or the retry), quoted lines,
    and every quoted line is in what it read (`weighDispute`; inline code
    under 12 characters doesn't count, since any name is found somewhere).
    The step gets **?** with both sides under it, and its note starts with
    "Check disputed. Needs your input." (then "The check said: … Llama says
    the check was wrong and the step is done now: …", or "…, but the step
    isn't done now: …", then the call's reason). The plan stops for you: the card says "The check
    and the model disagree about step N. Your call." and offers **Mark step N
    done** (filled) and **Rerun step N** at the bottom. **Continue** appears
    once you have pressed one.
  - **Check wrong**, without evidence (no read, no quotes, or quotes that
    aren't in the files): the step gets ✗, with a note saying what was
    missing. It's the model's word against the check's, so it doesn't count.
  - **Check wrong**, but it changed files anyway: the step is checked again,
    as if it had agreed.
  - **What the step says when it's done**: a clean pass shows no line (the
    check mark says it). A small "Addressed feedback" line shows under the
    title if the check found a problem (or a check command failed), the model
    fixed it (in the retry or a recovery round) and the check ran again and
    passed. The words come from what the re-check returned, never from what
    the model says about itself. A step you marked done yourself, and a plan
    saved before this existed, show no line.
  - **Old verdict lines aren't shown**: in chats from before the tool, the
    model's `STEP DONE` / `STEP NOT DONE` line is hidden in the step's
    details, and a reply that was only that line shows no empty bubble. This
    is display only (`withoutVerdictLines`); the stored messages keep it, and
    nothing reads a verdict from text any more.
  - **How the answers show**: an answer is a tool call, so it's drawn as its
    row in the reply's steps line, never as chat text. The row's title says
    the call's fields in words (`toolCallTitle` in
    `frontend/lib/toolCallTitle.ts`): "report_step_verdict check was right,
    step done now", "ask_step_question Stash or discard the edit?". With
    Show steps off the rows aren't drawn, and the step's note carries the
    answer: the dispute note (the verdict's two answers and reason), the
    question, or the check's missing and reason. The check's own
    `report_step_check` call is in the check's separate conversation, not
    the chat; only its fields reach the note.
- **Recovery rounds**: a step that's still not done after the retry may be
  blocked by something outside it (a merge stopped by an uncommitted edit, a
  wrong branch), so the model gets up to 2 more rounds (`MAX_RECOVERY_ROUNDS`;
  `recoveryPrompt` in `shared/harness/plan.ts`). The prompt says what the check
  found missing and gives the last ~3,000 characters of what the step's
  commands printed, and asks it to work out why from that and fix it with safe,
  reversible actions (stash, switch branch, rerun). After each round the
  check command and the check run again. Not after a disputed step (**?**),
  which still waits for you as above.
  - **Fixed**: the check now says done, and the step's latest
    `report_step_result` that counts still says `finished: true`: the step is
    done and the plan goes on. Without that report it fails with `noResult`
    instead, and the plan stops.
  - **A question**: if the fix would discard someone's work or needs a choice,
    the model must not act and calls `ask_step_question` (one `question`
    field, under 400 characters; `backend/tools/stepQuestion.ts`, read by
    `recoveryQuestion` in `shared/harness/plan.ts`). It's an answer tool like
    the verdict tool: offered only in recovery replies (`answers:
    "stepRecovery"`), never in chat, a step's other replies or Settings, and
    it counts only when it's the only call of its round. Words in the text
    decide nothing: a `QUESTION:` line no longer stops the step. A
    `report_step_result` with `finished: false` in the round asks the same
    way (its `question`). No call is
    the normal case, a fix, and the check runs again; there's no reminder.
    The step becomes **waiting**, with the question as its note, and the plan
    stops. Type an answer under the step and press
    **Answer and continue**: the step reruns, and its prompt says "You asked: …
    The user answered your question: …", since a step doesn't see its earlier
    turns.
  - **Rounds used up**: the step gets ✗, and the plan stops. Its note is
    the check call's fields in the check's own words, never cut: `missing`,
    then "The check's reason: " and `reason` (`checkNote` in
    `shared/harness/plan.ts`; left out when there's no reason or it only
    repeats `missing`).
  - **You can overrule a ✗ too**: the check is a model, so when the work is
    there, press **Mark step N done** at the bottom of the plan (as for a
    disputed step; the step's hover toolbar has the same tool, **The check is
    wrong: mark it done**). The plan can then go on.
  - No round starts if the reply failed or the run was stopped.
- **Paused or failed**: if you press **Pause** on the card, or the reply
  fails, the step
  goes back to pending (with "The reply failed: …" if it did) and the plan
  stops. It is never counted done, with the step check on or off, and the
  next step doesn't start. **Continue** picks the step up where it stopped (see
  [Continue or Rerun step](#continue-or-rerun-step)). A step's answer is kept.
- While a plan runs you can still send messages in its session: they are
  answered beside the plan, and no step sees them (see
  [Chatting while a plan runs](#chatting-while-a-plan-runs)). You can also
  switch to any other session and chat there. Switching is blocked only
  while a model turn you started in the open session is streaming.
- What a step asks you while it runs (approve a change or a command, allow a
  folder) shows in the plan card, under that step, and scrolls into view.
  At the bottom of the chat, it meant scrolling between it and the plan.
  If the plan's session isn't open, the plan waits instead: nothing pops up
  elsewhere, and its row in the sessions panel gets a small dot ("Needs
  you"). Open that session and the question shows as above.

### Continue or Rerun step

A step that stops partway (it failed, or went back to pending after a Pause,
an error, a full window or a restart) has two ways on, and they never do the
same thing. **Inside a plan step, Continue never starts a step over; only
Rerun step does.**

- **Continue picks the step up where it stopped.** It sends no new "Do step
  N" message. The model gets the step's own history again, from the step's
  latest "Do step N" message (marked `opensStep`, never sent) onward, minus
  rounds that ended on reasoning alone (`endedEmpty`) and replies the app cut
  off (`cutOff`), plus one note after the last message sent. The note states
  only why the step stopped: no guess at the cause and no instruction. It is a
  user message marked `retryNote`, conversation bucket (`stepStopMessage`),
  and the chat draws it as the quiet "Asked to continue" line. Messages you
  sent while the plan ran join the chat at its end, so the model sees them
  between the step's history and the note. A stopped step with nothing to
  pick up (`pickUpAt` is -1) is not started over instead: nothing is sent,
  the step is left as it was, and the run ends with "Error: step N can't be
  continued where it stopped, because none of its work was kept. Use Rerun
  step N to start it over." (`cantPickUp`). Which steps count as stopped is
  one rule shared by the plan runner and the card's list (`isStoppedStep`,
  `shared/harness/stepStop.ts`): a failed step, or a pending one with a note
  or a recorded stop.
- **Rerun step N starts the step over**: back to pending, the recorded stop
  cleared, and a new "Do step N" message, as on its first run.

**How a step stopped** is saved on the step (`PlanStep.stopped`, the named
list `STEP_STOP_KINDS` in `shared/harness/stepStop.ts`), and each kind has its
note (`stepStopNote`):

| Kind | When | The note |
|---|---|---|
| `reasoningEnded` | The reply ended on reasoning alone twice (see [When a round ends on reasoning alone](#when-a-round-ends-on-reasoning-alone)) | "Your last attempt ended in a reasoning block, with no tool call and no reply." |
| `modelError` | The reply failed with an error | "Your last attempt was cut off by an error between the app and the model server: <the error message>." |
| `windowFull` | The step's next request would reach 92% of the window and every compaction try failed (see [Compaction inside a reply](#compaction-inside-a-reply)) | "Your last attempt stopped because it filled the model's context window." |
| `appRestarted` | wicho restarted mid-reply (a clean shutdown, or a server that died, found at the next start) | "Your last attempt was cut off because the app restarted." |
| `userStopped` | You pressed **Pause** (the run's Stop) | "The user stopped your last attempt." |
| `checkCommand` | The folder's check command still failed | "`<command>` still fails: <first lines of output>." |
| `checkMissing` | The step check (when on) still said the step isn't done, after a dispute that didn't hold or the recovery rounds | "The check still says this step isn't done: <what's missing>." |
| `noResult` | The step's reply never reported finishing (`report_step_result`), even after the one reminder | "Your last attempt ended without reporting whether the step finished." |

Nothing is saved for a waiting, disputed or done step, or when another server
took the run over. A kind the app doesn't know, or one
missing its details, reads as none (`readStepStop`), as do chats saved before
this.

**A step whose window was full is summarized first when it must be.** On
Continue after a `windowFull` stop, what the step would send now (from its
latest summary, with the note) is measured against the current model's window
with the same test that ended it, the real count replaced by an estimate
(`estimateIsFull`, `shared/harness/toolResults.ts`; the turn loop's
`pickUpFull`). Still full: the step writes a summary first (see
[Compaction inside a reply](#compaction-inside-a-reply)), its requests cut as
with smart trimming on whatever the setting says, since sending everything is
what no longer fits, and the note follows the summary. It fits (a bigger
window on the server, or another model, since the stop): the kept history and
the note go as they are, with no summary. From then on the step is sent from
its latest summary, and compacts again at 92% like any reply. If the summary
fails, nothing else is sent: the step stays stopped
with its `windowFull` stop, its note says the summary failed and why
(`PICK_UP_SUMMARY_FAILED`), and Continue tries again. Continue never starts a
step over; only Rerun step does.

**After the picked-up reply** the step goes through the usual path as if this
were its first reply: the check command, then the step check if it's on, then
fresh follow-up and recovery rounds. Which of those the step was in before, or
how many rounds it used, is not saved. The stop is cleared when the step runs
again.

**Continue is offered only when it differs from Rerun step.** For a stopped
step the server lists `continue` only when the step can be picked up
(`pickUpAt`): it has a stop that can be read and some kept work (a reply round
or tool result that is sent) after its latest "Do step N" message. Otherwise
(no stop saved, an unknown kind, an unmarked start, nothing kept) there is
nothing for Continue to pick up and the runner would refuse it, so the card
shows only **Rerun step N** (plus **Mark step N done** where it applies). A
`windowFull` stop is no exception: it gets Continue whenever work is kept,
also after a summary that failed or one that filled the window again. A stopped step always has
**Rerun step N**. When the plan just moves on after a done step, **Continue**
shows as before. A waiting or disputed step is unchanged.

**A wicho restart mid-reply picks up too**: the restart clean-up saves
`appRestarted` on the step (see [After a restart](#after-a-restart)), and the
plan's next run picks it up the same way, with the restart note and the
half-written round marked cut off.

### Running in the background

A plan runs in the server, not in the page (`backend/sessions/runners.ts`, no React),
one run per session. Closing the tab, reloading it, or switching to another
session doesn't stop it: open the session again and it shows the run as it is.
The run uses the same code the page used to (`runPlan` and the reply in
`shared/harness/` and `shared/harness/runnerReply.ts`), and holds the session as plain saved
data. It saves it (debounced, through the server's owner of the session: see
[Saved sessions](#features)) as it goes, and while it runs the page doesn't
save that session at all. A restart doesn't cut a run off: the server waits for
every open request to close on its own, with no timeout, and saves every run's
last state before it goes down (see
[A restart waits](#a-restart-waits)). Nothing starts again by itself: see
[After a restart](#after-a-restart).

- **Run** saves the session first, then sends a `run` command with what the
  page has chosen for that chat: the server (connector), the model, whether tools
  are on and the model's settings as one object, `modelOptions` (the thinking level for
  llama.cpp, effort for a Claude model that takes it; see
  [Connection kinds](#connection-kinds)). Anything set in the page travels
  with the message this way; the server never looks a setting up itself, and
  checks the object against the connection (a level the model doesn't take is
  a 400). A page that hasn't reloaded still sends `thinkOn` and `effort`
  beside each other; its `effort` is read as the object and its `thinkOn`
  ignored (the old Think switch is no longer read). The server looks up the connector, its models and the tools
  itself. The API key never goes to the page and never into the run: the run
  talks to the server's own `/api`, whose proxy adds the key to the request.
- The page is a view. It listens to the server's events (`frontend/state/runClient.ts`)
  and shows the session as the run changes it: the saved copy first, then the
  run's own as soon as the event stream sends it. What you press goes back as
  an ordinary request (a command): `stop` (the card's **Pause**), `approve` (allow
  or deny) and `answer` (the files or folders you picked). Each is a `POST` to
  `/api/sessions/<id>/commands/<name>`, and answers `ok` or a 409 with a plain
  reason.
- **Two windows can't both run one plan.** The second **Run** is refused
  with "This plan is already running." The second window shows the same run,
  and **Pause** works from either.
- A question a step asks (approve a change or a command, allow a folder, find
  a file) is stored in the run as plain data: what is asked and a number for
  that question. The prompt in the plan card answers it by that number, so
  the first answer wins: an answer to a question that was answered already (in
  another window) is ignored. A question waits for as long as it takes, also
  while the page is closed; open the session and it is there, and the
  sessions panel's dot ("Needs you") shows while another session is open.
- Two plans, or a plan and a chat turn in another session, can run at the
  same time: nothing in chat holds a lock or a limit across sessions, only a
  second run of the same session is refused. Whether the requests then run
  side by side is up to the model server. A local one often handles one
  request at a time, so a second session's reply, or a message answered while
  a plan runs, can wait in its queue until the request before it is done; it
  starts as soon as the server is free.
- **Pause** on the plan card is an outlined button in the row under the steps.
  It shows only while the plan runs, in place of **Run** or **Continue**. It ends the run at once: it aborts the request, the
  step goes back to pending with the note "Paused", and the plan stays. The run
  is over, so a paused plan survives a server restart, and **Continue** picks
  that step up where it stopped (see
  [Continue or Rerun step](#continue-or-rerun-step); earlier steps' answers
  are kept). While a plan runs the message box stays an ordinary one: a
  message sent is answered beside the plan (see
  [Chatting while a plan runs](#chatting-while-a-plan-runs)). While a chat
  reply, or a message answered beside the plan, streams, **Send** turns into
  **Stop** (**Esc** does the same).
- When the run ends (every step done, stopped, or failed), the page reads the
  session once more from the server. That is the session it shows and the one
  its next save is based on.
- While a plan runs the folders can't change: the folder chip's menu shows "Folders
  can't change while a plan or a reply is running. Pause the plan, stop the reply, or wait until it finishes." and
  turns off choosing and clearing the working directory, and adding and
  removing allowed folders. The run
  works in the folders it started with, and the server owns the session
  until it ends. A folder the model asks to use, and you allow, is still
  attached, by the run.
- **Discard plan** is on the card only while nothing runs. It asks first, then
  removes the plan; the removal is an ordinary save. If a run has started since
  the question was asked, it is stopped first and the page waits until it is over.
- Deleting a session that is running stops the run first, and so does a run in any session nested under it: the delete takes the whole family or none of it.

### Chatting while a plan runs

The message box stays an ordinary box while a plan runs. Type and press
**Send** and the message goes as an ordinary chat message (a `message`
command), answered straight away **beside the plan**: a reply of its own runs
on a request of its own, and the plan's request is not touched. The message
and its answer are recorded in the chat as ordinary messages — no marking, no
label — and once the plan has ended they are part of the conversation like
any other.

- **The plan never sees them.** Every step starts with a fresh context and
  only sees what the plan itself brought, and the plan's work happens in its
  own worktrees, so chatting while it runs can't change what the plan does,
  and a reply here doesn't collide with the plan's folders.
- **The reply has the normal tools**, with no read-only restriction — but it
  never stops to ask: a question it would need you for (an approval, a folder
  to allow) is turned down, so it never competes with the plan's own
  questions. It sees the conversation so far (not the steps' own messages,
  which would fill its context), plus a note that a plan is running and where
  it stands now, so "what is it doing?" has an answer.
- **One at a time per session.** While one is being answered, a second
  message is refused with a plain reason and your text is back in the box.
  While the answer streams, **Send** turns into **Stop the reply**: **Stop**
  or **Esc** ends only that reply, keeping what it had written; the plan goes
  on. The end of the plan's run ends the answer too.
- **Text only.** Images are refused while a plan runs ("Images can't be
  attached…"); remove them and send the text, or wait for the plan to finish.
- A local model server that handles one request at a time may make the answer
  wait behind the plan's own request; it starts as soon as the server is free.
- A thread running a plan works the same way: open the thread and type there;
  no step sees it. The chat that started the thread gets just the outcome and
  the report when the run ends.

### Sending while a reply is being written

You can keep typing while the model answers. A message sent during an ordinary
chat reply is not refused and is not lost: the box empties and the message goes
into the chat's **queue**. Queued messages show under the running reply, in
order, in a lighter style, with a line saying how many are waiting. This is a
first version of the rules; they are meant to be tuned after trying them.

- **Sent in order.** When a reply ends normally, the server sends the first
  queued message as an ordinary reply, with the server, model, tools,
  model settings (`modelOptions`) and planning choices it had when you sent it (and its pictures and quoted
  text). Then the next one, and so on. This happens on the server, so it
  carries on with the page closed.
- **Pause on Stop or failure.** If you press **Stop**, or the reply fails, the
  queue pauses and nothing more is sent. A quiet line under the queued messages
  says why ("Paused because you stopped the reply" or "Paused because the reply
  failed") and offers **Send next** (sends the first queued message now and
  resumes the queue) and **Clear queue** (removes all of them and clears the
  pause). Send next waits while a reply is running.
- **Edit and Remove.** Each queued message has a hover toolbar. **Remove**
  takes it out of the queue. **Edit** takes it out and puts its text and
  pictures back in the message box, like Edit on a sent message, and only
  while the box is empty.
- **At most 10.** With 10 waiting, another message is refused with a plain
  note and your text stays in the box.
- **Kept with the chat.** The queue is saved in the chat itself, so a window
  on another computer, or the same chat opened later, shows the same queue.
  A copy of the chat made as a nested session doesn't take the queue along.
  A message sent while a restart is waiting joins the queue (paused): see
  [A restart waits](#a-restart-waits). After a server restart a queue that
  was waiting is kept and **paused**: nothing is sent by itself until you
  press **Send next** or **Clear queue**.
- **Not changed.** While a *plan* runs, a message is not queued: it is
  answered beside the plan right away (see
  [Chatting while a plan runs](#chatting-while-a-plan-runs)): the queue is
  for ordinary replies only.

The commands behind it are `message` (answers `queued: true` when it was
queued), `queue-remove`, `queue-clear` and `queue-send`, listed at the top of
`backend/sessions/commands.ts`.

### When a round ends on reasoning alone

Words: a **step** is one plan item; a **reply** is one model answer (in a
chat, or within a step), made of many **rounds**; a round is one model call.

A model sometimes ends a round after its reasoning with no text and no tool
call (seen: about 19k tokens of thinking, stop reason "stop", nothing else).
That is no end of the reply: a step would pass for done with nothing written.
The turn loop (`runTurn` in `shared/harness/agent.ts`, `askAgain`) checks
every round of every reply it runs, in a regular chat and in a plan step,
with the step check on or off. What the reply did in earlier rounds doesn't
matter. A round the wire reports as completely empty ("The model sent
nothing") is treated the same way. A reply already being stopped (Stop, or
the round limit) is not asked again; there is no special case for a length
or max-tokens stop.

- **The retry.** The request that led to that round is sent again, without
  the round, plus one note at the end (`REASONING_RETRY_NOTE`, a user message
  marked `retryNote`, conversation bucket): "Your last attempt ended its
  reasoning without a tool call or a reply. Continue from where you stopped,
  and end with a tool call or a reply."
- **One retry at a time.** Once the retried round brings a tool call or
  text, the retry is reset: a later round in the same reply that ends on
  reasoning alone is asked again too. Only two such endings in a row fail
  the reply.
- **If the retry ends the same way**, the reply ends with `REASONING_ENDED_ERROR` as the run's
  error, the way the round limit ends one. In a regular chat that is a red
  banner with Dismiss (a run's error is always that kind, set by
  `mirrorRun` in `frontend/state/chatErrors.ts`). In a plan the step is marked **failed** with
  `REASONING_ENDED_STEP_NOTE` ("The step's reply ended its reasoning without
  a tool call or a reply, twice (it was asked once to continue).") and the
  plan stops (`runPlan`). This covers every reply of a step: the first, the
  retry after a failed check command, the reply to a disputed check and the
  recovery rounds. Any other failed reply still leaves the step pending.
- **What stays.** The round is kept in the chat where it streamed and in the
  saved chat, marked `endedEmpty` (`shared/types/chat.ts`); it is only left
  out of requests (`sendable` in the turn loop, and the request repair in
  `shared/api.ts`, which also skips `cutOff`). A round that brought nothing
  at all has nothing to keep. On the page, under the reply, a short label
  says "Ended without a tool call or a reply, so it was asked again" (or
  "…again, so the reply stopped" for the second); its thinking stays in its
  steps row with Show steps on. The note shows as one quiet line, "Asked to
  continue", like the progress check-in line, and is never treated as your
  message (not editable, not a pin target, not a new reply for the results
  window).

This replaced two older rules: a plan-step-only nudge after an empty round
that followed a note, and the "step did nothing" ask with the step check
off.

### When a reply looks stuck

A model that is stuck keeps calling tools without getting anywhere, which costs
time on your llama server (or money on a paid one). Plans must run unattended,
so the app's job is to help the model get back to the right work, not to end
it. A count of rounds can't tell a loop from a long job that is getting
somewhere, so the app watches what the calls did (`shared/harness/progress.ts`)
and feeds back what it sees, like a control loop: a small nudge first, a
stronger one if the loop goes on, and never a stop.

**Detectors never stop a reply or a plan step.** Only the hard limits end one,
and this work left them as they were:

- `MAX_TOOL_ROUNDS` (2000) rounds in one reply (`shared/harness/agent.ts`);
- the window-full stop: a next request at 92% of the model's context window
  (`WINDOW_FULL_SHARE`, `shared/harness/toolResults.ts`) is compacted first,
  and the reply stops only when every compaction try fails (see
  [Compaction inside a reply](#compaction-inside-a-reply)).

A step that hits neither runs until the model ends it, so a loop sign never
sends a step back to pending or halts the plan. Clarifying questions to the
user work as before. The watch looks only at calls and results, with nothing
about a language or a tool's output format.

The repeat guard (`MAX_REPEATS` in `agent.ts`) still refuses the third
identical call (same tool, same arguments) until something succeeds in
changing a file or running a command. A refusal is one failed call, not a
stop. It refuses only when the earlier result was whole and still in the
request: after a result that was cut off, empty or failed, or one the
results window dropped, the call runs again.

#### Progress check-ins

A model going round in circles (add a debug print, re-run one test, repeat)
often finds its own bug when asked from outside. So the watch scores each sign
of a loop, puts a one-line note on the call's result at first, and asks a
check-in when the sign keeps coming (`shared/harness/checkIn.ts`, the signals
in `shared/harness/violations.ts`). This works the same for plan steps and for
ordinary chat replies, since both run the same turn loop. Check-ins can be
switched off with `CHECK_INS.on` in the turn loop (the notes still go); they
are on, since a check-in only gives feedback and never stops a step.

**The signals.** One list, `VIOLATIONS` in `shared/harness/violations.ts`.
Each kind has a name, a `detect` that looks at the call, its result and what
the watch recorded *before* the call (so a call never matches itself), a
`note` (the line added to the call's result), a `subject` (the path or the
shortened call, for the check-in's facts), a `fact` (the check-in's line about
it) and a `request` (what the check-in asks the model to do about it). One call
is at most one hit: the first kind in the list that matches wins. In order:

- **`reread`:** a successful `read_file` of a path nothing has written since,
  when at least `REREAD_OVERLAP_SHARE` (half) of its lines were already shown
  by earlier reads of that path made in the last `REREAD_RECENT_CALLS` (20)
  calls, whose results are still in the request. Reading a different part of
  the file is not a reread, and lines read more than 20 calls back don't count
  toward the half even while still in view. Not a reread either: a failed
  read, a read after a successful write or edit of that file, a read whose
  earlier result was cut off or empty, or one whose earlier result the results
  window dropped from the request (`forgetDropped` in `agent.ts` counts the
  cut as the request will, and a doubtful case counts as dropped, so unknown
  removes a note rather than adding one). An exact repeat `read_file` is a
  `reread`, not a `same-call`. Note, stating the fact only: "Note: you read
  lines 40-120 of <path> 3 calls ago and it hasn't changed since." (the latest
  recent read sharing some lines; a whole file of unknown length is named
  without lines). Request: say what the earlier reads didn't show and where to
  look for it instead.
- **`same-call`:** the same tool with the same arguments as an earlier call,
  with no successful disk-changing call since (the repeat guard's key and
  reset), when the earlier run gave a usable result. Notes never count. A
  command that ran counts as a disk change even with a non-zero exit, as it
  does for the guard. There is no 20-call limit here. Note: "Note: this exact
  call already ran, with nothing changed on disk since.", also under the
  guard's refusal of the third identical call. Request: say what the repeat
  was expected to give that the first didn't, and what comes instead.
- **`same-failure`:** a call that ran and failed (an `Error:` result, or a
  command with a non-zero exit or killed) with the same output as an earlier
  failure, compared by `failurePrint` (`progress.ts`): colours, timings and
  clock times out, every number that stands on its own replaced by `#`
  (digits inside a word, such as `part3`, stay: they name a thing), and a
  command's `$ <command>` header left out, so a changed flag or pipe that
  fails the same way still matches (a command that printed nothing keeps its
  header, so two different silent failures don't). A later success of the
  call that gave the failure clears it; a call refused before it ran never
  counts. Note: change something that could change the result before running
  it again. Request: write one guess at the cause and the result that would
  disprove it before running again.
- **`edit-churn`:** a successful write or edit of a path whose earlier edits
  were followed by a failed command `CHURN_FAILED_BATCHES` (2) times with no
  command that succeeded since (edit, fail, edit, fail, edit). Edits with no
  command between them are one planned batch and count once; a passing
  command starts every path over, so write, test fails, fix, test passes is
  never a hit. Also a hit whenever it comes: an `edit_file` whose new text
  equals the old text of an earlier edit of that path (an undo, such as a
  debug line added and then removed). Request: read the whole function once,
  remove any debug lines added, then make one change.
- **`nothing-new`:** `NOTHING_NEW_CALLS` (6) calls in a row whose results all
  matched earlier ones, compared by `resultPrint` (`progress.ts`) with the same
  normalising: the same output again from any command, a read that gave what
  it gave before, an error already seen. A successful edit alone is not news
  (edit, re-run, same output is the loop this catches): it neither adds to the
  stretch nor breaks it. The stretch starts again after a hit. It comes last,
  so a call that is also a more specific kind is that kind. Request: try a
  different way of finding out, and say which.

**Adding a signal.** Add one entry to the list, in the right place in the order,
with its detect, note, subject, fact and request, plus a test in `shared/harness/__tests__/violations.test.ts`. If its
detect needs something the watch doesn't record yet, add that field to
`ViolationState` and record it in `progress.ts`. Scores, notes and check-ins
need no change.

**Scores, decay and levels** (`progress.ts`). Each kind keeps its own score:
+1 per hit, back to 0 once `FEEDBACK_DECAY_CALLS` (15) calls in a row bring no
hit of that kind.

- **Hits 1 and 2** (up to `FEEDBACK_NOTE_HITS`): the kind's note is added to
  that call's result, so it is part of the result, in the conversation bucket,
  and stays on screen with the call.
- **Hit 3:** no note; a check-in is due. It lists, under "What made this
  check-in due", the kind's fact, its score, the paths or calls involved since
  it was last 0, and the kind's own request.
- **Later check-ins for the same kind** quote the model's answer to the
  previous one and ask "Did that happen?".

Answering a check-in sets the kinds it was about back to 0; other kinds keep
their scores. A score never stops anything: far past the check-in level it
only keeps a check-in due.

**Re-reads and repeats state the fact, and count at once.** A `reread` or
`same-call` note says what happened and asks nothing; the hit counts when the
call happens, like every other kind, so a check-in can come right after the
round of the third hit. The app checks its own facts first: if the earlier
result was cut off for length (a tool's line starting with "… "), empty, or
failed (`resultUnusable` in `progress.ts`), the repeat gets no note, no count
and no refusal. An earlier version asked the model for a "Reason:" line and
held the hit until its next text; models never wrote one (none in a clean
six-step plan of 442 calls, none in 32 replies of another step), and the wait
only delayed check-ins by a round, so it was removed.

**What the model is shown.** A check-in is a user-role message in the
conversation bucket. It lists plain facts since the last check-in, all counted
by the app from the calls and results it recorded, never from what the model
said about itself: rounds, files edited with counts, commands run and how many
distinct outputs they gave, failed calls, re-reads of unchanged files, and the
signals that made it due with their requests and the
last answer about them. It asks, in free text, for the current guess, what the
last attempts showed, whether the step's own assumption or a test could be
wrong, and what comes next. Tools stay in the request (so the llama.cpp prompt
cache holds), but any tool call in that answering round is refused with a
reason. In the chat the check-in shows as one quiet "Progress check-in" line
that stays; the model's answer is the bubble under it. It isn't treated as
your message: no Edit, no up arrow, not pinned.

**What the answer does.** Nothing in it is parsed and no answer stops the
reply, not even an empty one or one that says it is blocked: the watch's
counts start again, the kinds the check-in was about go back to 0 and keep the
answer to quote next time, and the work goes on. After a text-only answer the
loop adds a short "go on" user message (not drawn), because a request can't
end with the model's own message.

**What was removed, and why.** Each of these ended or interrupted healthy work,
or stopped a plan step, which halted an unattended plan until someone pressed
Continue:

- **The stuck stops:** 4 identical command outputs in a row, and 6 rounds with
  nothing new (where any successful edit counted as new). They are now the
  `same-failure` and `nothing-new` signals; a loop of edit, re-run, same
  failure with only timings changed slipped past both.
- **The status question** ("STATUS: on track | changing approach | blocked")
  and its three stops (blocked, no status, on track twice). In a real looping
  step the model wrote "on track" 13 times out of 13, so the answer carried no
  information; check-ins now ask for free text and specific facts.
- **The round timer** (every 20 rounds, halved after each "on track" down to 5)
  and **the 8-commands trigger.** They asked healthy work to stop and report;
  check-ins now come only from signals.
- **The check-in after 5 edits of one file**, replaced by `edit-churn`, which
  counts failed tries, not edits.

**Later layers, not built yet:**

- a fresh restart of a step with a summary, as the top feedback level above a
  check-in;
- narrowing: noticing that a few subjects dominate the recent calls;
- checking "tests pass" claims against the runs the app recorded;
- sending the digest to a second, stronger model for the check-in;
- the chat proposing a split of a stopped step.

### Chat replies run on the server too

A message to a session with no plan running is one chat reply, and it runs on
the server as well, as a run one reply long (`startTurn` in
`backend/sessions/runners.ts`). So every session has one owner, whether you are chatting
in it or it is running a plan.

- **Send** (Enter on a wide screen, which has no button and uses Shift+Enter for a new line; on a phone the Send button, and Enter starts a new line) saves the session first, with the messages before this one, then
  sends a `message` command with the text and whether planning is on. A session
  the server already holds exactly as it is (it was just opened, or arrived from
  the server, and nothing changed) isn't saved again: a long chat is megabytes,
  and on a phone that was seconds with nothing on screen. From the tap until the
  message has gone, the box is read-only (and on a phone the button shows a spinner), and
  another tap or Enter does nothing; if the message is refused the text stays
  and the error shows. Nothing is checked on the page first: the server looks
  whether the model is loaded as it starts the reply, so a message is one
  request from the tap, and if the model isn't loaded, or is still loading, the
  reply says so ("isn't loaded, so nothing was sent" or "is still loading").
  What you have typed and not sent is kept in this browser, per chat (the
  newest 30), so a refresh brings it back; it goes when the message does.
  **Editing a message:** with an empty box, no plan running and no reply
  streaming, the up arrow puts your last message back in
  the box, under a small "Editing your last message" label. Sending it replaces
  that message and everything after it, and keeps its pictures. The ✕ on the
  label, or **Esc**, cancels and empties the box (when not editing, Esc still
  stops a running reply). On any earlier message you sent, the hover row has an
  **Edit** button that copies its text into the box, only while the box is
  empty; sending then is a normal new message and cuts nothing. The reply
  streams back as events and shows the way a plan's steps do: the messages as
  they grow, the usage, the session's name when the model has written it, any
  question for you (a command to approve, a folder to allow) in the chat, and
  an error if the reply failed. Reloading or closing the page doesn't cut it
  off; open the session and it is still streaming.
- **Resend** on a failed reply cuts the failed reply off, saves the shorter
  chat, then sends the message again. A message typed while a reply is being
  written is not refused: it waits in the chat's queue (see below). **Stop**
  works as before; a chat reply has no **Pause**, only Stop.
- An error message about one session shows only in that session: open another
  session and it is gone, and it stays gone when you come back. Problems with
  the whole server, such as a server that can't be reached or a model that
  won't load, show in every session.
- The reply is made by the same code as before (`runTurn`, the naming, the
  usage and the planning turns work as they did); only where it runs changed.

### How the page holds the open chat

The open chat's data (its messages, plan, todos, queue and the rest of what is
saved with it) lives on the page in one place, the session store
(`frontend/state/sessionStore.ts`), a small store outside React shaped like the message
box's (`frontend/state/messageBox.ts`) and the steps setting's (`frontend/state/showSteps.ts`).

- **One copy.** Drawing the chat reads it through a subscription
  (`useSyncExternalStore(store.subscribe, store.get)` in `frontend/components/chat/Chat.tsx`), so
  the page redraws when it changes. Code that runs across waits (a send, the
  plan runner, a tool call, a save) reads `store.get()`, which is always the
  latest state and never a value left from an older drawing. There is no
  second copy in a ref: a send once read the drawn messages while the latest
  ones were three ahead, and dropped messages. A test
  (`frontend/__tests__/noSessionRefs.test.ts`) fails if such a ref comes back.
- **A value with the same content is not a change.** The server's copy of a
  chat is parsed afresh each time, so each piece is a new object even when
  nothing in it changed. The store keeps the object it holds when an update's
  value has the same content (`sameValue` in `frontend/state/reuseMessages.ts`; Maps,
  Sets and Dates are never compared by content), and an update that changes
  nothing doesn't notify. Each such "change" used to redraw the whole chat,
  about 60 ms a time on a phone and in the middle of the send slide. Messages
  are also kept as the same objects wherever they match (`reuseMessages`), so
  the bubbles that are memoized by identity aren't drawn again.
- **One way to change it.** `store.update` takes a partial change, or a
  function from the current state to one. A change that alters nothing (every
  key the same by `Object.is`) is dropped: nothing redraws and the save timer
  doesn't start again.
- **Message changes are marked.** Each new message list is reported as
  `msgs:<source>:<before>><after>` to the scroll recorder (see `scroll.trace`
  in "The server's log"), so a recording shows what replaced the list.

A shared provider for the rest of the page may come once the chat page is
split into smaller parts; for now the store is made and read in the chat page.

### A restart waits

A restart request is a drain, not a cut. When it is asked for (the restart
tool, which sends the manager's `POST /restart` with the app's secret, see
[The restart manager](#the-restart-manager)), the server
marks itself pending and keeps serving while it waits:

- **Nothing is cut.** The server waits for every open LLM request of the
  process to close on its own, **with no timeout** — there is no timer that
  gives up on a slow reply, and the manager waits with no timeout too: an app
  that does not answer is waited on, never gone past. A wedged request is
  cleared only by **Stop** or a take-over, never by a timer.
- **A run parked at a question never keeps the wait going**: it waits on you,
  not on the model, and the drain answers at once around it. The parked
  question itself is saved and survives.
- **New runs are refused while pending** (a plain refusal, reason
  "restarting"); a message sent meanwhile waits in the session's queue instead
  of starting a reply.
- The chat shows a banner while the wait is on, drawn from the server's own
  `restart` event: how many replies are still in flight ("Waiting for N
  in-flight replies to finish. Nothing is cut."), then "the server is saving
  and going down" once the last one closed. The page draws only what the
  event says and never counts anything itself.
- When the last request closes, the shutdown saves every run's last state
  (a parked question stays parked, queued messages stay queued) and exits
  clean. The server's state goes back to idle only after the drain, so pages
  are told the truth for as long as the wait lasts.
- **The page is told the restart is done, by the server that comes back.**
  Every `restart` event names when the restart was asked for (`askedAt`) and
  carries a `kind` the server decides: "pending" while the restart is this
  server's own, "done" when the event names an ask from before this process
  started — which can only be the server that went down, so it is the new
  server's word that the restart is over. The chat's banner says so once,
  but only to a page that saw the restart go pending — the message is for
  clients connected for the restart — and clears ("The server restarted.
  Everything was saved before it went down."). A page that never saw the
  pending is shown nothing: a stream that merely dropped and reconnected,
  or a page that opened after the restart, gets no done banner. The event
  stream reconnects by itself (the browser's own retry), so a page that was
  away through the restart is told the new server's state with its first
  snapshot. The page never works the "done" out itself: it only draws the
  `kind` the server puts on the event, and never reads a dropped stream as
  a restart.
- The "The server restarted during this reply." line with **Continue** comes
  only from the escape paths — **Stop**, a take-over, or a second shutdown
  signal that kills the process — never from a restart that waited and saved.

The whole flow, top down, in the order it happens:

```
YOU ask in a chat.
        │
        ▼
Chat / model  —  calls the restart tool (restart_wicho) once.
A plan step is refused ("a restart belongs to the chat").
        │
        ▼
YOU approve  —  declined: nothing restarts.
        │
        ▼
Restart tool  —  sends ONE request to the restart manager
(POST http://127.0.0.1:5170/restart) with the app's secret.
        │
        ▼
Restart manager  —  checks the secret: missing or wrong
(a bare curl) gets 403 and nothing happens. Otherwise it
answers 202 at once (409 if a restart is already going),
then builds the page. A failed build leaves the running
app alone and the restart stops here.
        │
        ▼
Chat / model  —  on 202 its reply ends right after the call
(the tool's ends-the-reply marker), so it doesn't hold the
drain up.
        │
        ▼
Old server  —  told a restart is coming: marks itself
pending, tells the pages (restart event), refuses new
runs ("restarting"); a message sent meanwhile queues.
        │
        ▼
Drain  —  the manager asks the old server to drain. It
waits: re-checks every 100 ms and on every run update;
a run parked at a question never keeps the wait going
(it waits on you, not on the model). Nothing is cut,
there is no timeout.
        │  drained
        ▼
Old server goes down  —  SIGTERM, no kill-after timer;
it saves every run's last state and exits clean.
        │
        ▼
New server  —  the manager starts it, telling it when the
restart was asked for.
        │
        ▼
Pages  —  the new server's first restart event says the
restart is done; the event stream reconnects by itself.
A chat a cut or crash interrupted waits for your Continue.
```

A stop that was *not* a restart is different: it ends its runs through the
graceful path (as **Pause** does), with a 5-second grace for the connections;
only a restart takes the drain path above.

### After a restart

A run lives in the server's memory, so when the server stops, so does the run.
When it starts again it looks at every saved session whose file still says a run
was going (the `run` record in `session.json`), and settles each one, once.
A clean restart (the drain waited and saved) leaves a run parked at a question
and its queue exactly as they were; what follows is for a run the server
couldn't finish — a cut, a crash, or an escape path:

- A step that was running goes back to **pending** with the note
  "Interrupted by a restart", and saves `appRestarted` as how it stopped, so
  **Continue** picks it up mid-reply (see
  [Continue or Rerun step](#continue-or-rerun-step)). An answer you had given
  it is kept.
- A question the run was waiting on is gone: nothing is left that could take
  the answer. **Continue** asks again if the step still needs it.
- A tool call that never got its result is closed with a result saying it was
  cut off, so the next request to the model isn't refused for it.
- A message of yours that no step had seen goes into the chat, marked as not
  seen.
- The chat shows the last reply as cut off (the same as a reload in the middle
  of a reply), and a chat reply that was streaming shows as failed, with
  **Resend**.
- Messages waiting in the chat's queue are kept and the queue is paused: none
  is sent until you press **Send next** or **Clear queue**.
- The run's record is removed and the revision goes up by one. If the session
  was a thread, the note in the chat that started it says **Not finished in a
  thread**, with "The server restarted while this was running, so it stopped
  after 1 of 3 steps. Open the thread and press Continue to go on." No model
  is asked for that report.

Nothing starts again by itself: a plan someone wanted to keep running could
change files or spend a lot of time, so you decide. The plan card shows
**Continue** (it also does after a **Pause**, since a step was paused), and
Continue runs the plan where it is. A server that isn't restarted but is closed
while the same program goes on (`npm run dev` after a change to its config)
stops its runs first, as **Pause** does, so they end properly and are not left
running with no server.

To see how the pages got back after a restart (say a phone's restart banner
stayed up), run `npm run why -- <chat id> --at HH:MM` with the restart's time.
With `--at` the timeline takes every process in the 5-minute window, so it
shows, in order: the old server's `events.close` lines with `why` `shutdown`,
the new one's `server.listening`, any `network.refused` before
`network.ready`, the new `events.open` from each device, and the page's own
`page.connection` moments (its `error` drops and `open`) at the page's clock.
A long gap between the shutdown and a device's next `events.open` with no
refusals means the browser didn't try to connect. The lines are described in
"The server's log".

### Who marks a step done

The step itself, and the check. A step is done only when its own reply
reported `finished: true` with `report_step_result`, and, with the step check
on, the check agrees; with the check off, the report alone (plus the folder's
check command) decides. A blocked report, no report after one reminder, an
error or a Stop leaves it not done, and the run stops there ("A plan step is
never skipped" under "Principles: full wording"). The model writes only the
steps' text in a plan: statuses it sends are ignored. When it makes a new plan, a step keeps its status (and its
note and history) only if it's the same step as before: the step with
exactly the same text. A reworded or new step starts pending. Matching
by position once let a plan that dropped its finished steps hand their "done"
to the steps that took their places, which then never ran.

While a plan runs, the model cannot change it at all, not even to reword the
step it's on, and a step is not even given the means: a plan step's request
has no `create_plan` tool and no text explaining it. A plan changes only when
you talk to the model in the chat: the model writes a new plan and you press
**Run**. Never mid-run, never by a step.

If a step still calls `create_plan` (a model that remembers the tool from
elsewhere), the call is a safety net: it does nothing and the model gets an
"Error:" result (`PLAN_RUNNING_REFUSED`) saying a running plan can't be
changed, to say why and stop or ask the user, and that you change the plan in
the chat. The plan, its step ids and statuses stay exactly as they were, and no
proposal is saved. The same goes for a call with bad arguments. Letting a running step be reworded once
reset a whole plan: the reworded steps lost their "done" and the running step's
id moved to the new first step.

A step that can't do its work as written says why in its reply and stops, or
asks you, through `report_step_result` with `finished: false` and a
`question`: every step reply has that tool, with the step check on or off.
The step shows as **waiting** with your answer box, and the run stops there.
A recovery round's `ask_step_question` does the same. Saying it in words
does nothing: a step that stops without a report is reminded once, then
fails with `noResult`. Before, a step's own replies had no ask tool, so with
the check off a step that asked in words was counted done.

A plan that's under way (some steps have run, some aren't done) isn't changed
by the model outside a run, in a planning turn or not. Its `create_plan`
still runs the summary and steps turns, and the new steps become a
**proposal**: the plan card shows "Llama suggests a change to the
plan", with the step it came from if any, "Why:" and the reason (the model's
own text from that round), new steps marked + and dropped steps struck out.
The model is told "Proposed, not made" and that you decide. Only when no run is
going does the server list the action `answerProposal`, and only then does the
card draw **Use this plan** and **Keep the plan**. The page never works the
buttons out itself: if the owner is another server or can't be read, the action
is absent. Using the proposal applies its steps (steps that match keep their
status); keeping the plan drops the proposal. This came from asking the model
about a failed step: it "proposed" a fix by sending only that step, which
deleted the other 7.

### What the check sees of a step's output

The check doesn't see the whole output of a step's tool calls. It sees one
entry per call, the same rule for every tool: the tool's name, a short form of
its first text argument (about 100 characters), and the start and the end of
the result (about 200 characters each, with a note of how much was cut). The end
is kept because a result often ends with its answer (a test summary, a
measurement). When the entries pass about 12,000 characters the oldest are
left out and a line says how many. After the list comes the last 3,000
characters of all the output together, when it is longer than that. Before
this the check saw only those last 3,000 characters, and in a review of 26
failures where the check said a measurement was missing, 25 had longer
output and in 17 the model had produced the measurement. The sizes are
constants in `shared/harness/plan.ts` and nothing in them depends on the tool or the
project.

### The verification loop

The short explanation, and exactly what reaches the model's context, is in
[The verification loop](verification-loop.md).

Chat replies get a verification too, the way plan steps get a step check. Most of the time
(and money) goes into conversations, and a reply that answers the wrong
question, or states something it never looked at, costs a whole extra round
with the user.

- **When it runs.** After a main-chat reply ends (a round with no tool calls),
  with tools and planning on. Not for plan steps, messages answered beside a
  running plan or compaction, and not when the reply was stopped.
- **The setting.** Settings → Agent → **Verification loop**: verify the reply,
  feed what's wrong back to the model, let it correct. A verification kind is
  dynamic (a model reviews the reply) or, later, static (checks such as tests
  or a build). The preference `answerVerification` stores the id of a
  verification kind from the server's list
  (`backend/sessions/verificationKinds.ts`): today `off` and `singleCheck`
  ("Single check", dynamic: the one read-only verification and at most one
  verification correction described here, a loop capped at one round). The
  server sends the list with the
  preferences answer as `verificationKinds` (id, label, description) and
  accepts only ids in it; the page draws it, as one **Verify chat answers**
  switch while the list has one kind besides `off`, and as a picker once it
  has more. A new settings file starts at `singleCheck`. An older file
  carries over: a saved `answerValidation` (the preference's earlier name)
  is read as `answerVerification` when that is absent; with neither,
  `checkChatAnswers: false` reads as `off` and anything else as
  `singleCheck`. Neither old key is written again, and the preferences
  route refuses both. A saved id the server doesn't know reads as
  `singleCheck`. Where a run starts, the server turns the kind into the
  turn loop's `verifyAnswers` and the kind id, which is saved with the
  verification result as `kind`. To add a kind, add an entry to the list and
  handle its id there. Plan steps have their own switch just below it,
  **Plan step replies**, built the same way (see the step check under plans).
- **What it sees.** A verification is a separate conversation with the same connection and
  model as the chat (its own chat id ends in `:verification`, like the step
  check's `:check`), with the read-only tools of the step check, limited to
  the chat's working folder and attachments, for at most 8 rounds of reads.
  It gets the question, a short summary of the chat before it (the last few
  user and assistant texts, without tool calls, plan steps or
  compaction), one entry per tool call of the reply (the same entries the
  step check gets), and the reply's text. A reply counts as answered when,
  checked first, every part of the question (each question and request in
  the user's message) gets a direct answer, answer first; then its claims
  rest on what was looked at, the only unknowns left are ones a read-only
  look couldn't settle, and an earlier wrong claim in the chat is corrected.
  A part left out or answered only indirectly is the FIX, naming that part,
  and it wins over any fact fix. Style and length aren't judged.
- **While it runs.** The turn loop puts the "verifying" mark on the reply,
  `answerChecking: true`, just before the verification starts and removes
  the mark when it ends (any verdict, a failure or a stop), so no saved reply
  carries it and it is never sent to the model. The page's live line reads
  that mark from the server's messages and says "Verifying response…"
  (without the streaming speed) while it is there; the page never guesses
  that a verification is running.
- **The verdict.** One line: `OK`, or `FIX: <short sentence>`. An answer that
  is neither is "unclear" and asks for nothing, so noise never starts a
  correction. A verification that fails to run leaves the reply as it is.
- **One correction.** On a FIX the reply stays where it streamed and the
  model gets the verification correction: a user message saying what the
  verification found, repeating the user's question (cut to about 300
  characters), and asking it to answer that question fully first and then
  say plainly what changed; that message is drawn as a short status line
  ("Verification: …"), not as a message from you. The corrected reply comes
  after it. At most one correction per turn: the corrected reply isn't
  verified again.
- **What's saved.** The verified reply carries the verification result as
  `answerCheck`, with the `verdict` (`ok`, `fix` or `unclear`), the `fix`
  text, the verification's `rounds`, its time in `ms` and the verification
  kind as `kind` (left out in records written before it existed); the
  verification correction carries the same. When the provider reported
  token counts, it also carries `usage`: the verification's rounds summed
  (fresh input, output, read from cache, written to cache). A provider that
  gives no counts leaves the field out.
- **Where its tokens are counted.** A verification is paid for like the
  reply it verifies: its tokens are added into the turn's usage record, so
  the daily totals and the daily limit include them. The same record also
  keeps them apart as `answerCheck` (the four counts and the verdict), so
  they can be told from the reply's own. A verification that failed or was
  stopped adds nothing. Records written before this have no such field and
  are skipped.
- **Where they're shown.** The usage report (`GET /api/usage`) has an
  `verifications` summary: how many verifications ran, how many asked for a
  correction, and their summed tokens. Settings → Usage shows it as one
  line next to the compactions line: "No verifications yet.", or
  "3 verifications, 1 asked for a correction. They used … fresh input, …
  output, … read from cache and … written to cache." Those tokens are
  already inside the totals above it, not on top of them.

A verification's requests have their own purpose (`verification`), which each
connection treats as it treats the step check's. The code is in
`shared/harness/verification.ts`; the turn loop calls it through a callback the
server provides. A different model for verification is a later layer: the
callback is the place it attaches.

### Where plans show

A plan card shows in the chat right after the turn that wrote it, and stays
there as you scroll; later messages go below it. A step's messages show under
the step, not in the chat.

- The card is one column with the same gap between its parts. From the top:
  the plan's one-sentence summary; a quiet **Context** line that opens the
  context; the bold heading "Plan · 2 of 4 done" (with the total time and, while
  it runs, the elapsed counter) over a thin progress bar; the steps; the row of
  buttons; then the **Result** once every step is done. A step shows its status
  icon, its number and title, its time, and any note or question under it.
  Clicking the step opens its details (the chevron at its right only shows
  whether they are open); hovering it shows its tools in the usual hover
  toolbar. The buttons appear only when they apply: **Run** or **Continue**
  and **Discard** on a plan that isn't running or finished, **Pause** while it
  runs, **Clone** on a plan you can only read. When the next open step is
  disputed or failed, **Mark step N done** and **Rerun step N** join them
  (**Rerun step N** also for a waiting or stopped step). A stopped step shows
  **Continue** only when it can be picked up where it stopped (see
  [Continue or Rerun step](#continue-or-rerun-step)). A disputed step adds the line
  "The check and the model disagree about step N. Your call." above the row.

- Once every step is done, the plan is finished and read-only: no step
  buttons (rerun, edit, remove) and no **Discard plan**. Nothing in it runs
  again. To redo it, **Clone** starts a new plan with the same steps, all
  pending, at the end of the chat; the original stays as it ran. Clone shows
  only while no other plan is unfinished, since the clone would replace it,
  and not while anything runs. Or send a message and the model writes a new
  plan. While a reply runs, a finished plan keeps its Result and the room of
  its button row even with Clone gone, so the cards above a message you just
  sent don't shrink and move it; the Result hides only while that plan itself
  runs.
- When the model writes a new plan, a finished one stays where it is, and
  the new one shows after its own turn. Its steps all start pending, even
  ones with the same text as a done step.
- A plan under way keeps its place when it changes: a suggestion you accept,
  or a change the model makes during a run. A plan that hasn't started yet,
  rewritten by the model, moves to the turn that rewrote it.
- When a plan runs in a thread (see [Running a plan](#running-a-plan)), a
  note takes its place in the chat, one note for each thread, laid out like
  the plan card: one padded box with a bold heading, the text under it, and
  buttons along the bottom. While the thread's run is going the heading is
  **Running in a thread**, with a spinner, and the plan summary under it. When
  the run ends, the spinner goes away and the heading says how it ended, with
  an icon: **Done in a thread** (every step done), **Done in a thread, not
  committed** (every step done, but the worktree has files not committed; a
  warning look, not the error one, and the same buttons as Done),
  **Failed in a thread** (a step failed, or one didn't pass its check; a failed
  step with uncommitted files is still Failed; notes saved earlier keep
  Failed, nothing is migrated) or **Not finished in a thread**
  (stopped, or waiting for you). Under the summary is a short report of what
  happened: a sentence or two when it worked, with a **Follow-up:** line only
  if something is still to do (restart the server, commit); when it didn't,
  what went wrong and a **Next:** line with the move to make. The buttons at
  the bottom: **Open thread** (while the thread exists), which opens it with
  the chat scrolled to the plan, and, on a done note with more than its
  follow-up to say, **Details**, which shows the rest of the report (then
  **Hide details**). The heading and summary are not a button.
- Statuses look the same everywhere: a thread note's heading, a plan step, a
  done action box and a failed reply all draw them from one shared table of
  looks (see [How a status looks](#how-a-status-looks)).
- Pressing Run does not open the thread: you stay in the chat. When the thread
  needs you, its note shows the question with the same buttons the thread shows:
  approve or deny a command or a file change (with the command or diff), or
  allow a folder. The answer goes to the thread's session, the first answer wins,
  and the prompt goes away when it is answered in another window. A question
  the note can't show well (finding a file or folder) makes it say **Needs you**,
  with a button that opens the thread. Open the thread and its prompt works as
  it always did.
- The thread reports back by itself, even if you aren't looking at the chat or
  the page was closed when the run ended; the note is up to date when you
  open it. Only the outcome and the report are sent to the chat that started
  the thread; the thread's messages stay in the thread.
- The report is plain text in the note: select it and copy it as you would
  any text.
- The chat's model is told how each ended thread went: its next message carries
  a "Chat update" with the outcome and report of every thread that has one, so
  you can say "go on from what the thread found" and it knows. Each report is
  clipped to 400 characters there (ending "… (read_plan_results for the rest)"), so
  older long reports don't fill the chat, and the model is told to say a done
  thread is done in one line, without recapping it. (Like the other
  parts of the update, it is only sent when tools are on, and only when it
  changed since the model last saw it.)
- The report is written by the model that ran the plan, in one more request
  with no tools, once the run has ended. It is shown the thread's last message
  whole. If every step is done it says so in a sentence or two, with no list of
  results, and adds a follow-up line only if you must do something after. If
  not, it says what went wrong and ends with a "Next:" line (at most 600
  characters; a longer answer is cut there). If that request fails, or you
  stopped the run yourself, the report is a plain sentence made from the
  steps instead (for example "Step 2 failed. Open the thread to see what
  happened."). The note shows the outcome as soon as the run ends, and the
  report a moment later. Running the plan again (Continue or
  Restart) puts the spinner back and hides the old report until the new run
  ends.
- If the server restarts while the thread runs, the note says **Not finished
  in a thread** and that it was interrupted (see
  [After a restart](#after-a-restart)); open the thread and press
  **Continue**.
- The note is not kept up to date if you change the thread yourself later
  (say you mark a failed step done): it shows how the last run ended. A note
  made before notes had a report shows the thread's saved state, with no
  report. If the thread was deleted, the note says so.
- A plan in a chat saved before plans had a place is pinned after the last
  message when the chat opens, so new messages go below it. A plan whose
  turn is compacted away moves to the top, where that turn was.

### How a status looks

Every status is drawn from one shared table of looks (`frontend/components/plan/StatusMark.tsx`),
all outlined icons. Change a look there, not where it is used, and give any new
status one of these six rather than its own icon. Only the look is shared: the
states themselves and their words (a step's pending, running, done, failed,
disputed or waiting; a thread's done, failed or not finished) are unchanged.

| Look | Icon | Used for |
| --- | --- | --- |
| Running | spinner | a step that is running; a thread note while its run goes |
| Not started | grey empty circle | a pending step |
| Done | green check circle | a done step; a thread that is done; an action marked done |
| Failed | red circle with an exclamation | a failed step; a thread that failed; a reply that failed |
| Needs you | amber circle with a question mark | a step that is waiting for an answer or disputed |
| Stopped | amber warning triangle | a thread that is **Not finished** (stopped, interrupted or waiting) |

A failed step used to show a filled red cross; it now shows the same outlined
exclamation as a failed thread and a failed reply.

A step and the thread that holds it are not drawn alike on purpose. A disputed
step shows **Needs you**, because it is waiting for you to decide. But a thread
with a failed or a disputed step is **Failed**, as a whole, since something went
wrong in it and it can't go on by itself. A thread that merely stopped, with no
step failed or disputed (you paused it, the server restarted, or a step is
waiting for an answer), is **Not finished** and shows **Stopped**.

Besides plan steps and thread notes' headings, the same icons are used in these
places, so nothing draws done or needs-you its own way:

- The **Welcome** checklist: a small **Done** check on a finished step,
  **Not started** on one that isn't, and a small **Done** check before
  "Connected. Next: choose a model." and "You're all set."
- The key row in **Settings**: **Done** beside "key saved", **Not started**
  beside "no key".
- **Needs you** on a thread note (before the words) and in the sessions list
  (where the amber dot was).

Chips (such as Online / Offline or a model being loaded) and MUI alerts are
deliberately not part of this: they keep their own looks.

### Who decides which buttons a plan card shows

This is a core principle of the app, not a preference (see the top of
`AGENTS.md`). **The server decides which actions a plan card offers; the page
only draws what the server lists.** The card starts with no buttons and shows
none until the server has answered. When the page doesn't know who owns the
run, that is never read as "nobody owns it": not knowing removes buttons, it
never adds them. When another server owns the run, the card offers only Take
over, never Discard, Pause or Run. The page must not work an action out from
its own state (a step marked running, a missing run). The rules live in the
server's `backend/sessions/allowedActions.ts`; the server sends the list with the session
answer and again whenever the owner or the plan's state changes. The page may
remove Send when no model is chosen, and nothing else.

**Two actions for a stuck step.** When the first step that isn't done is
disputed or failed, the plan can't go on by itself and Run / Continue are not
listed. The server then lists two actions of its own, which the card draws as
labelled buttons in the bottom row, with the step's number in the label:

- `markStepDone`, drawn as **Mark step N done**: the user overrules the check.
  Listed for a disputed or failed next step (the statuses `canMarkDone` in
  `shared/harness/plan.ts` allows). It is the filled button for a disputed
  step, outlined for a failed one.
- `rerunStep`, drawn as **Rerun step N**: the step goes back to pending, its
  recorded stop cleared, and starts over. Listed for a disputed, failed,
  waiting or stopped next step (a pending step with a note or a recorded
  stop). Outlined.

`continue` for a stopped next step is listed only when the step can be picked
up where it stopped (`pickUpAt`; see
[Continue or Rerun step](#continue-or-rerun-step)); otherwise the plan runner
would refuse it, since Continue never starts a step over, so only Rerun step
is listed.

Both are listed only when nothing holds the chat (no plan run and no chat
turn by this server), the plan exists and is neither running nor finished,
and the next open step has one of those statuses. They are never listed when
another server owns the chat or the owner is unknown, for a pending, running
or done next step, for a finished plan, or when there is no plan; the tests
for each case are in `backend/__tests__/allowedActions.test.ts`. Once the step
is marked done or rerun, the server lists **Continue** or **Run** as usual.
For a disputed step the card also shows one line above the buttons, "The check
and the model disagree about step N. Your call.", only while one of the two is
listed. The buttons and the step's hover toolbar call the same functions
(`markStepDone` and `rerunStep` in `PlanStepRow.tsx`), so they can't diverge;
the toolbar stays as it was, the buttons are the clear way to it.

### Pausing and discarding a plan

**Pause** on the card ends a running plan at once and keeps it: the step in
flight goes back to pending and **Continue** picks it up. A paused plan can wait
as long as you like.

**Discard plan** is for a plan that isn't running: it asks first, then removes
the plan. The steps' messages stay in the chat, and what they changed stays
changed; finished plans above it stay too. A finished plan can't be discarded.

### Step times

A finished step (done, not done or disputed) shows how long it took in small
print after its title, and the plan card's header adds them up ("Plan · 5 of 5
done · 13m 21s") once two or more steps have a time.

- A step's time runs from its "Do step" message until its check finishes: the
  reply, the check, and any retry and second check. It's wall-clock time, so
  waiting on an approval prompt counts too.
- Running or rerunning a step clears its time until it finishes again, and
  editing a step's text clears it.
- The times are saved with the plan, so they're there after a reload.
- They read like reply times: "2.8s" under 10 seconds, "42s" under a minute,
  then "1m 05s".

### Rerunning and editing

- **Rerun** a done or not-done step to run it again on the files as they are
  now. For the next open step, when it is disputed, failed or waiting, **Rerun
  step N** is also a button at the bottom of the plan. The done steps after it are marked "An earlier step changed; this may
  need a rerun", since they were built on the old version.
- **Editing** a step's text makes it pending again.
- The step's earlier messages stay with it, so its history shows every run.

### Where the step messages go

A step's messages (the "Do step" message, the reply, its tool calls and any
retry) carry the step's id and don't show in the chat. Click a step (its row,
or press Enter on it) to see them. They're still sent to the model, so later steps know what
earlier ones did. The plan, with each step's status, is saved with the chat; a
step that was running when the page closed comes back as pending.

## Features

- **Saved sessions**: each session is saved to `~/.wicho/sessions/<id>/session.json`
  a moment after it changes, so reloading the page reopens it. Sessions with
  images also store them in `~/.wicho/sessions/<id>/images/`. Sessions saved in
  `~/.wicho/chats/` by earlier versions move there the first time the app
  asks for the list. The **Sessions** panel on the
  left lists them newest first; click one to switch, **+** starts a new session,
  and the trash icon deletes one.
  - **Two windows and the revision**: every time the server writes a session
    it counts up a `revision` number in `session.json` (a session saved before
    this has none, which counts as 0). A page remembers the revision it loaded
    or last saved and sends it with each save. If the session has changed since
    (another window saved it, or something else did), the server refuses the
    save with a 409 and writes nothing, so a window that is behind can't
    overwrite newer work. The page then loads the session again and says so:
    "This session was changed in another window, so it was loaded again.
    Changes made here since the last save were not kept." If a reply is still
    streaming in that window, it loads again when the reply ends. A save with
    no revision (an older client, or a new session's first save) is still
    taken. A session with a plan running on the server is closed to saves from
    the page: the server refuses every one with "A plan is running in this
    session", and the page shows the run instead (see
    [Running in the background](#running-in-the-background)).
  - **Two servers on one folder**: the dev server and the prod server both use
    `~/.wicho`, and neither knows what the other is writing. While a
    server reads and writes a session it holds a lock file,
    `~/.wicho/locks/session-<id>.lock` (`backend/platform/fileLock.ts`), and lets go
    when the write is done, so the revision check and the write after it can't
    be split by the other server. A save that finds the lock held waits up to
    3 seconds, then is refused with "Another wicho process is updating
    this session right now. Try again in a moment." A lock a crashed server
    left behind clears itself: it is taken over when the process that made it
    is gone, or when it is more than 30 seconds old. What the lock does not
    do: a server that starts up still settles every `run` record it finds as
    interrupted, including a run the other server has going, so start one
    server at a time when a plan is running.
  - **Live updates**: the server also streams what happens to its sessions as
    server-sent events (an ordinary request that stays open; the browser
    reconnects by itself). `GET /api/events` is for the list: it starts with
    the runs live now, then sends a `saved` event (the list row and the new
    revision) for each save or rename, `removed` for a delete, `status`
    when a run starts, asks something or ends, and `thread` when a
    thread's run ends and its note in the chat that started it changes (see
    [Where plans show](#where-plans-show)). It also sends `work` (no session, so
    its id is empty and its data is `{}`) when a merge starts, is approved or is
    discarded, and when a worktree is made or removed. It means only "ask the
    list again": it carries no list and no buttons, and it goes to this stream
    only, never to a session's own. It also sends `update` (no session, its id
    is empty) right after every snapshot and whenever the set of build file
    names moves: the answer to whether a new build is on disk (see "The page is
    told when it runs an old build", below). Every open page re-fetches the
    check (`GET /api/update-check`) on that event and draws the pinned reload
    banner when the fresh answer differs; the event also carries the new bundle
    name and the build's version label, but the endpoint stays the source of truth. The server clears its saved answer for the
    work list (shared for 5 seconds so many tabs cost one set of git calls)
    before it sends the event, so the page's reload right after is fresh. The
    work list in the page reads again on that event, when the tab becomes
    visible, when a run ends, and on a one-minute timer. The timer stays
    because events only come from the server that made the change: a commit made
    by hand, or a change made by the other server (dev and prod share
    `~/.wicho`), sends nothing, so only the timer catches it. The git calls behind the list are read-only,
    quiet and lock-free, and the timer is never made faster; guard tests fail
    if a new call per worktree or a faster poll is added. The Sessions panel
    follows it, so a session saved or deleted in another window changes its
    row without reloading, and the list is read again after a dropped
    connection. The page opens one `/api/events`
    connection and shares it (`frontend/state/appEvents.ts`) between the run client and the
    Sessions panel: a browser keeps only about six connections open to one
    address, and a request that finds none free (a click on Run, a page load)
    waits, so each tab holds as few as it can. `GET /api/sessions/<id>/events` is for the open session: it
    starts with the session, its revision and its run, then sends `status`,
    `step`, `ask`, `session` (only what changed: the changed fields and the
    messages from the first one that differs, at most about ten a second),
    `ack` (the step that will see a message you sent to the run),
    `thread`, `saved` and `removed`. A quiet connection gets a comment line every 15
    seconds. The events hold no API keys: keys stay encrypted in `.keys`, and the
    server never hands one to a run.
  - **Nested sessions**: the button beside the trash icon on each row makes a
    new, empty session under that one. It keeps the same working directory,
    attachments and model, but none of the messages. Nested sessions show
    indented under their parent, and only one level is shown: a nested session
    made inside another nested one appears under the same top-level parent. A
    small arrow on a parent hides or shows its nested sessions. Deleting a parent
    asks first and says how many nested sessions it holds; they are deleted with
    it, at any depth. While a plan is running in a session, the delete buttons
    of its whole family (the top-level session and everything nested under it)
    are off until it ends; the server refuses such a delete too, deleting
    nothing. A worktree in a deleted session's folder is kept. The link to the
    parent is saved as `parentId` in
    `session.json` and in the sessions list. Tools on/off is one setting for the
    whole app, so a nested session follows it. A plan that hasn't started
    also makes one: **Run** opens it in a nested session (see
    [Running a plan](#running-a-plan)).
- **Long messages fold**: a message of yours taller than about five lines shows
  its first lines in a box that scrolls, so you can read it all without
  unfolding; **Show all** (then **Show less**) sits under it, beside the
  formatted/raw toggle. Replies never fold, and a short message has no button. It isn't saved, so a
  reload folds them again.
- **Search and groups**: the box at the top of the Sessions panel filters the
  list by title as you type (**Escape** or the ✕ clears it). A session that
  matches keeps everything nested under it; one that only has a nested match
  stays, showing just those. On a top-level row, the folder icon moves the
  session into a group you name (**New group…**), into one that exists, or back
  out (**Remove from group**). Groups list first, A to Z, each with a count and
  an arrow that hides or shows it; sessions in none sit under **Ungrouped**
  (the header shows only once a group exists). A nested session follows its
  parent. A group is just a name on its sessions, saved as `group` in
  `session.json` and the sessions list, so it exists while a session is in it
  and is gone when the last one leaves. Searching opens every group.
- **Session naming**: after the first reply, the model is asked to name the
  session in 3–6 words. The name shows as the session title unless you give it
  one yourself. Hover the session and click the **✎** icon to rename it: a text
  field appears, press **Enter** to save, **Escape** to cancel, or leave it
  blank to fall back to the model's name.
- **Resend**: when a reply fails, your message gets a red outline and a line
  saying what went wrong (the reply was cut off, the llama server couldn't be
  reached, or it returned an error), with a **Resend** button. Hover the line
  for the raw error. A reply cut off by a reload or closed tab can still be
  resent after the chat reopens. A tool call that never finished (the page
  reloaded or the server restarted while it waited) gets a result saying it
  didn't run, when the session loads and before each request, so Resend works.

- Connection and model are chosen per chat. The **Connection** drop-down lists
  the connectors by name, with **Manage connections** at the bottom to open
  Settings → Connectors. The choice is saved with the chat, so reopening it
  brings back its connection and model. An old chat saved before this takes the
  last-used connection. If the chat's connection has since been deleted, the
  drop-down is left empty and the chat says to pick another: it never switches
  by itself. Changing the connection reloads its models and keeps the current
  model if the new server has it, else uses that server's default model. Both
  drop-downs are disabled while a run is going.
- Model picker from the chat's connection's `/v1/models`, laid out like the Models
  page: each model's status, context and source, with ▶ / ■ to load or unload
  it. A model that is loading shows the same live loading bar as the Models
  page (its status reads "loading" with the percent when the server sends one);
  the picker listens for the live events only while it is open or a load
  started from the chat is going. **Manage models** at the bottom opens
  Settings → Models, where models are also deleted.
  The picker is in the toolbar at the top right, which starts expanded on a
  wide screen and folded on a phone, so the chat is what you see first; the
  arrow on it folds or unfolds it, and the browser remembers what you chose.
- Models load only when you ask. A llama server in router mode would load a
  model on its own when a request names it, so before every request (a
  message, a plan step, its check, Resend) wicho asks the server whether
  the model is loaded, and sends nothing if it isn't: your message stays in the
  box, with a note to load it from the model menu. Opening an old chat picks
  its model, but doesn't load it.
- Streaming replies with a Stop button (on a phone) or Esc (wide screens).
- **Show steps** (Settings → Chat) turns the steps lines on, and it is off until
  you do: with it off a reply shows each round's text before its tool calls and
  the answer, and no steps lines; while it runs the live line (below) still shows
  what the model is doing now ("Working…" while a tool runs). A reply that was only steps (say, stopped in the
  middle of a tool call) says so, and where to turn them on. The choice is
  kept in this browser, not in the settings file, so each device has its own,
  and the page knows it before it draws a reply (a setting kept on the server
  is only known once settings load, which made steps flash and then vanish on
  reload). The description below is of a reply with steps shown.
- A reply reads in the order the model worked. Each round (one trip to the
  model) shows the short text it wrote before its tool calls first, and below it that round's steps (its
  thinking and its tool calls) folded into one grey line, for example
  "3 steps". Then comes the next round's text and line, ending with the
  answer. The model sometimes skips that text and goes straight to more steps;
  such a round joins the line above it, so two lines never sit side by side
  with no text between them (the count adds up and the step rows inside stay
  in order). Whether the model meant a new round or more steps of the same one
  isn't shown. The last round has no tool calls, so its thinking line (if it
  has any) sits above the answer, and it doesn't join the line above. Each
  line starts closed; click it to open the
  step rows (the **Reasoning** and the tool calls), each with how long it
  took (hover for token counts). The line itself reads like "3 steps · 12s",
  the time those steps took. Reasoning looks the same for every connection
  (Claude's summary and llama.cpp's raw thinking alike): a closed
  **Reasoning** bar you click to read, with its time (hover for the token
  count). A row draws its contents only when it is
  opened, which keeps a long chat light; closing it removes them again. A line
  stays open only while the chat is on screen. The reply's total time is in the small
  print under the reply. A reply that is only steps (say, stopped in the
  middle of a tool call) shows just the line.
- While a reply runs, one **live line** sits at the bottom of the reply: a small
  spinner, what the model is doing now on a single line (cut off with "…" if
  it's long), and the time since the task started. Tap the line to read all of
  its text: it opens in a box capped at the same height as an opened
  **Reasoning** bar, which scrolls inside itself, and a tap closes it again.
  While a
  tool call runs it says "Running" and the call's title, as its row shows it
  (with Show steps off, "Working…", since a call is a step); while text streams,
  "Model is replying…"; while a verification looks at the finished
  reply, "Verifying response…"; otherwise the latest line of the model's
  thinking (marks stripped), or "Thinking…" before any. This is the same for
  every connection: on Claude that line is from its thinking summary (usually
  one paragraph, so opening it shows the whole summary), on llama.cpp it is the
  latest non-empty line of its raw thinking, which streams as it arrives. It never repeats text already in
  the chat. It holds no history, and no large content that a person could spend
  30 seconds reading and that would vanish when the reply moves into the chat:
  the
  reply's history is drawn above it, laid out exactly like a finished reply, as
  it comes. The rule is that nothing on screen is hidden again, except by Show
  steps. So a round's text stays where it streamed. A round's tool calls arrive
  only when its stream ends, so until then its steps line (Show steps on) isn't
  drawn; it appears under the round's text once the calls arrive and stays. The
  final round's steps line, if it has one, appears above the answer when the
  reply ends. Thinking follows the same rule: while the model thinks, only the
  live line shows it and nothing for it is drawn in the chat; the round's
  closed **Reasoning** bar appears inside its steps line when that line
  appears. While the answer is being written the live line stays, and shows
  the streaming speed beside the time. When the reply ends the line disappears.
  A reply with no start time (one that isn't a live task) has no live line: it
  keeps the waiting dots and shows its history as it comes.
- The chat follows new output while you're at the bottom. Scroll up to read
  back, even while a reply streams, and it stays put; a down arrow at the
  bottom jumps to the latest and follows again, as does scrolling back down.
  Following is smooth: one animation eases the view toward the bottom and
  re-reads where the bottom is on every frame, so text arriving in bursts
  moves the view steadily instead of in jumps. Scrolling yourself cancels it,
  and with "reduce motion" on in the system the view jumps instead.
  There is no setting for what happens when you send: sending a message, or
  Resend, always moves that message to the top (the old "When I send a
  message" choice is gone, and a leftover `wicho:scroll-mode` key in the
  browser is ignored):
  - Sending a message, or Resend, moves that
    message to just below the top bar and the reply flows in below it without
    moving the view, so you can read it from its start. The message first
    jumps to about 12rem below its place under the top bar (or stays where
    it is, if it is already closer) and then glides up to that place, the
    same on phone and desktop, so the glide always starts from the same
    distance even while the phone keyboard closes (with reduced motion
    turned on in the system, it jumps straight there); a touch or scroll
    during the glide stops it and lets go. The page moves the chat itself on
    every animation frame, over 350 ms, with a curve that starts and ends
    gently (60% smoothstep, 40% straight line: a pure ease-out started with a
    jump and ended in a crawl of under 1px a frame). While it runs the room
    under the chat is given 20rem of extra headroom, because sending empties
    the message box a frame or two later, which makes the chat area taller
    (125px on a phone) and the browser would otherwise clamp the scroll
    position and push the chat away from its target. The browser's own
    smooth scroll (scrollTo with behavior "smooth") is built but SWITCHED
    OFF on purpose: `USE_BROWSER_SMOOTH_SCROLL` in `frontend/scroll/pinGlide.ts` is false,
    with a long note there on why and what to check before turning it on.
    While it is off, its stall check (`slide-fallback`) and push-back
    (`pushed:<px>`) do nothing. The message stays
    there until you do something yourself: scroll with the wheel or
    trackpad, touch and drag, press a scroll key (arrows, Page Up/Down,
    space, Home/End), drag the scrollbar, or tap the down arrow. A question
    or approval waiting for your answer also lets go, so it comes into view.
    Nothing else ends it: the view shifting on its own (the phone keyboard
    closing, a steps line appearing, the space below shrinking, the server's
    copy of the chat arriving) keeps the message at the top instead of
    following the bottom. Once it lets go, the chat follows as usual.
    Changing the choice takes effect on the next send.

  The choice is saved in this browser only, so a phone and a computer can
  each have their own.

  Messages sent by a plan run and queued messages always follow the bottom.
- While a reply runs, a counter shows how long it's taken: on the live line
  (with the speed it's streaming at, once the answer is being written); during a plan run it's on the plan card. A finished reply keeps the total in small print, for example
  "2.8s · 52 tps (client) · 58 tps (server)": the client speed is what reached
  the browser, the server speed is llama.cpp's own figure for generating it. A
  big gap means the server was slow to deliver (say, while loading another
  model), not the model slow to generate.
- Messages render as Markdown, yours and the model's: bold, lists, tables,
  links (opened in a new tab) and code blocks with a Copy button. Text inside
  ``` blocks shows exactly as typed, and images show as links instead of
  loading. In your messages a single line break stays a line break. Turn it
  off in **Settings → Chat** to see the raw text, or switch one message with
  the **<>** button in its bottom-right corner.
- Context indicator (under Send on a phone; the share of the window used, "2%"), orange then
  red as the window fills. Click it for tokens used of the model's window and generation speed,
  and for **Compact session** (see Compaction below). There is no Clear context button any
  more; for a new topic, start a new chat. It is always shown once the chat has context; there is no
  setting to hide it.
- **Thinking before answering**, per llama.cpp model in **Settings → Models**:
  a **Thinking** dropdown on the model's row (None by default; Claude models
  have **Effort** instead, if they take it, see the Anthropic connector above).
  **None** sends `chat_template_kwargs: {enable_thinking: false}`; any other
  entry turns thinking on and shows the model's reasoning in a collapsible
  panel. The entries depend on the model's template, read only while the model
  is loaded:
  - template lists effort levels: None, Default, then those levels (for the
    test model: low, medium, xhigh);
  - template has the thinking switch but lists no levels (Qwen): None, Default;
  - model not loaded (capabilities unknown): only None, with the line "Load the
    model to see its thinking options.";
  - template known to have no thinking switch: no dropdown.
  Saved by model id, so it follows the model to any server, and it's what chat
  uses. A saved level stays saved while the model is unloaded or its template
  doesn't list it (the dropdown shows None then) and shows again once the model
  lists it; only a pick changes it. With None, small models like Qwen 9B rarely
  call tools, so the note under the models in **Settings → Models** says so.
  With thinking on, every request of a reply thinks, Plan on or not: the first
  one, every tool round after it, plan steps and their checks. Background calls
  never think. What each entry sends: "Thinking" below.

## Models management

**Settings → Models** shows the models currently on the selected llama server.
Each model row displays:
- The model id and its status (loaded, loading, unloaded), and where it comes
  from: "preset" (the server's preset file) or "cache" (downloaded)
- The context it runs with, in tokens: what the server reports for a loaded
  model, or the `--ctx-size` it starts with. It's "n/a" when the server doesn't
  say: an unloaded model with no `ctx-size` in the server's presets starts with
  llama.cpp's default (4096), not the context the model was trained for.
- A trash icon to delete a model the server downloaded (with confirmation).
  Models defined in the server's preset file can't be deleted, and a loaded one
  has to be unloaded first.
- ▶ / ■ to load or unload it. The server does it in the background, so the
  page asks again each second until the status changes.
- **A live loading bar** while a model loads: a thin bar with "Loading 42%" in
  the place of the ▶ / ■ button (`LoadingBar`). It also shows for a model the
  server already lists as loading when the page opens, or one loaded from
  another page or device. The percent comes from the server's live events
  (`GET /models/sse`, the `model_status` events, read by
  `shared/lib/loadProgress.ts` and kept by `useModelLoad`): it is the whole
  percent over every stage the server lists (main model, draft model,
  vision part), the finished stages plus how far the current one is. Only newer
  llama.cpp builds send progress; without it the bar has no percent and just
  shows "Loading…". The percent is the server's own and a memory-mapped load
  can report it inaccurately. When an event says loaded, unloaded or sleeping,
  the page reads the list again. The one-second polling stays as the backup
  when no live events arrive.
- The model's settings, as the connection kind gives that model (see
  [Connection kinds](#connection-kinds)): a **Thinking** dropdown for a
  llama.cpp model (None first, then Default and the levels its template lists;
  only None, disabled, while it isn't loaded, since only llama.cpp knows the
  levels and it tells them only for a loaded model; see "Thinking before
  answering" above), explained right under
  the list. A Claude connection's models have an **Effort** picker instead
  (Default, then only the levels that model supports), also explained under its
  list; a model that takes no effort has none. Saved by model id in
  `settings.json`'s `models` (`thinkingLevel`: `"default"` or a level, left out
  for None; `effort` only when one is set); the page reads them and sends them
  with each message as one object, cut down to the settings that model has now.
  A saved level is never cut, even while the model is unloaded. The old
  per-model `think` field is left in the file but no longer read.

### What the llama server does with a download (tested 2026-11-22)

Checked against the live llama server through `POST /api/c/<id>/models`,
watching `GET /models/sse` and the models list. Each test model was removed
afterwards with `DELETE /models?model=<id>`.

- **No quant in the name** (`unsloth/SmolLM2-135M-Instruct-GGUF`, 7 quants):
  the server picked **Q4_K_M** and fetched only that file (105,454,144 bytes).
  The list entry became `unsloth/SmolLM2-135M-Instruct-GGUF:Q4_K_M`. This is
  the "server default" (verified once, on this repo; the rule for a repo with
  no Q4_K_M was not tested).
- **`repo:QUANT`** (`...:Q2_K`): the server fetched exactly that file
  (88,201,792 bytes) and the list entry is `repo:Q2_K`.
- **Progress** comes as `download_progress` events keyed by file URL
  (`{done, total}`), first event `{done: 0, total: 0}`, then `download_finished`
  and two `models_reload` events.
- **Sidecars**: `ggml-org/tinygemma3-GGUF:Q8_0` came with its `mmproj` file
  automatically (the list entry shows `sidecars: ["mmproj"]`), but the
  progress events named only the main file; the mmproj never appeared in them.
  So the progress bar shows the main file's bytes only.
- **The `sidecars` request option is not honoured**: sending `sidecars: []`
  did not stop the mmproj from being fetched. The server decides on its own.
- **Not tested**: whether `mtp-` / `dflash-` files are fetched (no tiny repo
  has them; `ggml-org/Qwen3.8-27B-GGUF:Q4_K_M` already lists
  `["mmproj","mtp","dflash"]` but was not downloaded again); a repo with split
  files; a repo with no Q4_K_M.

## The template profile and the template bench

**What it holds.** For a llama.cpp model, the model's capabilities carry an
optional `template` profile (`TemplateProfile` in `shared/connections/types.ts`):
whether the chat template keeps assistant thinking (`keepsThinking`), the effort
levels it renders (`effortLevels`), whether it takes tools and parallel tool
calls (`takesTools`, `parallelToolCalls`), a system role (`systemRole`), video
(`video`), whether it numbers images itself (`numberedImages`), and `raw`, the
names of any capability keys the reader did not know.

**Where it is read.** Only in `shared/connections/llama.ts` (`readProps`), from the
props answer the server already fetches once per model. Shared code and the page
never look at the server's raw fields.

**Unknown means unknown.** A field the server did not state is left out, never
set to false. A missing capabilities block, an empty answer or a template
without the feature all leave the fields undefined (`templateProfile.test.ts`).
Code that uses a field must treat "left out" as "don't know" and keep today's
behaviour. In use today: `keepsThinking`, `effortLevels` and `takesTools`; the
rest are read but nothing acts on them yet.

**How later layers attach.** Each one reads one field and adds its own beside it;
none changes how the profile is read:
- sending thinking back: reads `keepsThinking` (in the connector, so the shared
  code never sees this field);
- finish reason handling: a new field here, filled by the connector;
- effort control: reads `effortLevels`, for the entries of a llama model's
  Thinking dropdown (`thinkingKnobs`) and for which level a request may send
  (`effortFor`); a level the template doesn't list is never sent;
- image and video options: read `numberedImages` and `video`;
- tools: reads `takesTools` (next paragraph).

**Tools and `takesTools`.** The llama connector answers one question,
`withholdsTools(caps)`: true only when `takesTools` is exactly `false`. Unknown
(field left out, no capabilities yet) and `true` both answer false, so tools are
sent as they always were; the Anthropic connector always answers false. When it
is true:
- the request leaves out the tool list (`req.tools`) and the tools figure of the
  round before, so the context meter's tools bucket counts zero;
- the system prompt is built without its tool text (the page and thread runs ask
  the server for the tool context with `withoutTools`), so no tool-related text
  is sent either;
- the message box shows a plain line saying the model's template can't take tools,
  so none are sent. It depends only on the model, so it is not drawn and taken
  back during a reply. The page draws it only when the connector's answer is yes.

**Not verified.** No real model reporting `takesTools: false` was found on the
test server (`docs/bench/takes-tools-check.md`), so this behaviour is checked
with fixtures and request-body tests only. Whether a real template that refuses
tools can still chat well without them is not known.

Sending thinking back is decided by the **connection**, not by the API style.
There is no setting for it: thinking always goes back where the model can take
it. The connector answers one question, `thinkingBack(caps)` (`types.ts`):
which form earlier thinking goes back in ("none", "signed" or "plain"). Each wire only formats the answer: the Messages style puts it in
thinking blocks, the OpenAI style in `reasoning_content`. Which replies keep
their plain thinking is decided before the wires, by the same size budget as
old tool results (`CutItems` in `shared/harness/toolResults.ts`): `streamChat`
takes the reasoning off the replies whose thinking is among the oldest items
left out (`withoutOldThinking`), and the wires send whatever is left.
The size estimate counts exactly what is left, in the conversation bucket
(see "What fills the context").
Each block taken off leaves one app-written note naming its id (a hash of the
saved reasoning, `thinkingId`, so it survives reloads and compaction) and the
read-back tool (`read_thinking`, `backend/tools/thinking.ts`, Thinking group:
takes the id and nothing else, reads the chat's own saved history, no
approval; an unknown id is a plain error). The note goes before the content of
the first tool result after that reply (a skill's result is skipped, to stay in
the conversation bucket), or, for a reply without calls, in the next user
message's update. It never goes in the reasoning or in the reply's own text,
which the model could copy as its own words.

The turn loop asks the same question, since the harness can't reach a connector
itself. Once per reply, `shared/harness/runnerReply.ts` calls the host's
`thinkingBack`; the server's host (`backend/sessions/harnessHost.ts`) answers
with `thinkingSentBack` in `shared/api.ts`, which asks the connector with the
model's capabilities, the way the request does. Only "plain" makes thinking an
item (`cutItemsFor`); a host without the member, or a failed ask, counts results
alone.

- **llama.cpp**: "plain" form whenever the model's template keeps thinking
  (`keepsThinking`). Each reply's
  thinking, whatever its size, is one item in the tool-result budget,
  so a short chat sends all of it and a long one leaves the oldest out first;
  this replaced a fixed count of the 6 newest replies since the last user
  message. With `keepsThinking` `false` or unknown, no thinking goes back.
  This holds on either API style, not only the OpenAI one. Checked against the
  local llama.cpp server (build b13118): a request with one ~66,000-character
  thinking block was counted 16,971 tokens against 81 without it
  (`/v1/messages/count_tokens`), so the block reaches the prompt. The model's
  behaviour inside a real reply was not re-measured.
- **Anthropic (Claude)**: always "signed", with no limit: Claude's own signed
  thinking blocks go back unchanged and never unsigned thinking, which
  Anthropic refuses.

The request's purpose decides whether thinking goes back at all
(`thinkingSentBack` in `shared/api.ts`): a chat reply, a plan step and a side
question send it; background requests (chat naming, thread reports), step
checks and reply verification never do. The bench sends thinking back explicitly
and showed about twice the prompt tokens sent, better reuse in plain replies, but much more
fresh processing right after tool calls, so no clear gain overall
(the thinking-sent-back summary in `docs/bench/`); on one hidden-choice task it made the
model answer much faster, on others no difference (`docs/bench/quality-summary.md`).
An earlier version of the summary file said "no change" because the bench had not
actually sent thinking back. Reply reading is unchanged.

**The bench.** `npm run bench:template -- <connector id> <model id> <label>
[--base <url>]` (`scripts/templateBench.ts`) sends a fixed 6-turn conversation
(two turns with a tool call, thinking on) through the app's own route and its own
message conversion, after one warm-up request. It prints, per request, reused
and fresh prompt tokens, generated tokens, speeds, time to first token, total
time and finish reason, then a summary, and saves
`tmp/bench-results/<label>-<date>.json`. It refuses if the model is not loaded.
Run it with nothing else using the model, since another chat takes the slot and
wipes the cache. To compare, run the same label three times before a change and
three times after, and compare the medians of fresh and reused tokens first
(wall time moves with how long the model thinks). The first run may start cold.
The baseline is in `docs/bench/baseline-before-profile-summary.md`, with the
model, build and context size it used.

**Wire captures.** To see what really went over the wire (rather than what
`session.json` says), three scripts record and read the raw traffic between the
app and a model server. Captures go to `tmp/wire/<label>-<date>/`.

- `npm run wire:relay -- --target <url> [--port 9940] [--label relay] [--out <folder>]`
  (`scripts/wireRelay.ts`) is a pass-through: point a connection's URL at
  `http://127.0.0.1:<port>`. It forwards every request and response untouched
  and streaming, and saves per exchange the request (method, path, headers,
  body exactly as sent), the response status and headers, the raw response
  bytes and when each chunk arrived. Keys are never saved: authorization,
  cookies and any header whose name holds "key", "token" or "secret" are
  written as `[masked]`.
- `npm run wire:show -- <capture folder> [N]` (`scripts/wireShow.ts`) reads the
  saved files only and prints each exchange: model, thinking fields sent, the
  history's shape (and any thinking sent back), then the reply in arrival order
  (Anthropic content blocks, or OpenAI reasoning/content/tool_calls runs) with
  times.
- `npm run wire:chats -- [--app <checkout>] [--target <url>] [--model <id>]
  [--prompts <file>] [--label <name>]` (`scripts/wireChats.ts`; more flags in its
  header) runs real chats through the relay: it starts the app from `--app` on
  spare ports (5150/5156/5157) with HOME set to a temporary folder, so the
  user's own `~/.wicho` is never read or written, sets the preferences, sends one
  chat per prompt with tools on in a small temporary project, waits for each
  reply, then stops the app and relay. The capture folder also gets the app's
  log and each chat's saved `session.json` to compare with the wire.

**Replaying a captured request.** `npm run replay -- <recording folder |
request body file> [runs] [out folder] [--connector name] [--path /v1/...]
[--server http://127.0.0.1:5172]` (`scripts/replay.ts`) sends one captured
chat request again and again and records how each reply ended. The source is
either a recording folder from the Dev tab below (its connector and path come
from `meta.json`, its body byte for byte from `request.bin`) or a saved request
body file: for a body file the connector is resolved by name against the
server's `GET /api/connectors` (the only one when the server has just one),
and the wire path from `--path` or the body's shape (a top-level `system` is
Messages, a `system` role message is Chat Completions). Only `/v1/messages`
and `/v1/chat/completions` can be replayed — the two wires the shared readers
know.

The request goes through a running wicho server's own proxy, at
`/api/c/<connector id><path>`, so the stored key is added by the server: the
script never reads a key or settings file and never talks to the model server
directly; the only thing it sends is the recorded body plus the allow-listed
request headers the recording kept. `--server` defaults to the plain-http port
of the main checkout (5172); `runs` defaults to 5.

Per run the out folder (default
`tmp/wire/replay/<name>-<timestamp>`) gets `<n>.res.raw`, the reply body as
received, and `summary.jsonl` gains one line per run as it finishes: outcome
(`acted` — text or a tool call —, `empty`, `length`, or `error`), the stop
reason, the model, tokens (input, `cacheRead` reused tokens when the server
reports them, cache write, output), seconds, tool call names, text and thinking
lengths, any stream error, and the request id the proxy labelled the reply
with (`x-wicho-request`, so a replayed request can be found in the recordings).
A `summary.json` with the totals is written at the end. The reply's own reading
comes from `shared/connections/tap.ts` and `shared/connections/replyView.ts` —
no vendor parsing in the script.

## Recording model traffic (the Dev tab)

**Record model traffic** (Settings → Dev, off by default; the `recordWire`
preference) records the exact request and streamed reply every model request
puts over the wire, so debugging rests on the real bytes rather than on what
`session.json` claims. The proxy (`backend/models/connectors.ts`) decides per
request, reading the preference on the same settings load it already does, so
flipping the switch takes effect on the next request with no restart. Only
requests with a body are recorded (GETs like `/v1/models` never are), and the
recording never touches the reply: a recording failure is logged once
(`wire.record-failed`) and the request carries on.

One folder per request under
`~/.wicho/wire/<chat id or "no-chat">/<request id>/`
(`backend/platform/wireRecording.ts`):

- `meta.json` — what the request was and how it ended: id, chat, connector,
  method, path (without its query string, in case a provider puts a key
  there), model, start and end time, outcome, the kept headers and the
  dropped-header count per side, sizes, the response's status and chunk count,
  and the token counts and stop reason from the wire's own tap.
- `request.bin` / `response.bin` — both bodies, byte for byte.
- `chunks.jsonl` — one line per response chunk: time in ms since the request
  started, its offset and its size.

The request id is the proxy's own request id: the same id as the `upstream.end`
log line and the `x-wicho-request` response header. The chat folder is decided
server-side from the chat the request names; only a well-formed id of a saved
chat is accepted, anything else goes under `no-chat`.

**Headers: an allow-list, never a deny-list.** Only these names are kept,
values as they were: on requests `content-type`, `anthropic-version` and
`anthropic-beta`; on responses `content-type`, `request-id` (Anthropic's) and
`x-request-id` (OpenAI-style servers). Everything else is dropped, not masked,
and the recording keeps only HOW MANY were dropped per side — no names. So an
API key, a cookie or a header nobody thought of never reaches the disk. Adding
a name means changing `WIRE_HEADER_ALLOW_LIST` in
`backend/platform/wireRecording.ts` and its test. Files are owner-only, and
every write goes through `backend/io/fs.ts` in batched mode, so the audit log
gets one line per file per minute and never the content.

**Cleanup: after 3 days, unless kept.** At start-up and then every hour,
`pruneRecordings` deletes recordings whose start is more than 3 days old
(`WIRE_RETENTION_MS` in `shared/lib/wireRetention.ts`), skipping kept ones and
ones still being written; a chat's folder goes when its last recording does.
The viewer marks, unmarks and deletes through the `/api/wire` routes
(`backend/api/wireRoutes.ts`, behind the same `isAllowed` gate as every route;
headers are filtered by the allow-list again on the way out, so an edited
`meta.json` can't serve a key either).

**The viewer.** Dev-only for now, a page of its own
(`frontend/components/wire/WireViewer.tsx`) at `#/wire`, one recording at
`#/wire/<chat>/<id>`, opened in its own browser tab by the Dev tab's
"Recordings → Open viewer" link. The list groups recordings by chat, newest
first, with a chat filter. A recording's page shows the request as its wire
reads it (`shared/connections/requestView.ts`, one reader per wire, picked by
path like `tapForPath` — the page never reads a vendor's field itself): model
and parameters, the system prompt, the tools with their input schemas, and
every message including thinking sent back; then the reply in arrival order
(`shared/connections/replyView.ts`) with per-part times, the server's timings,
token counts and stop reason; both raw bodies behind Show buttons; and
**Compare with previous request**, described next.

**Compare: what the server had against this request.** A server with a prompt
cache (llama.cpp's slot, for one) holds the previous request plus the reply it
wrote, and can reuse only as far as the new request repeats that. So the
compare puts the same two things side by side: on the left "The server had
(previous request + its reply)", on the right "This request", and names the
first place they differ. Comparing raw request text would always stop where
the newest turn begins; this finds the first real difference, such as
sent-back thinking cut short, which is what shows why a long reply's cache
could be reused only in part.

- **Which previous recording.** The newest earlier recording in the same chat
  that went to the same path and the same model (`previousRecording` in
  `WireViewer.tsx`); a request to another model or endpoint in between is
  skipped. When none matches, the section says so ("No earlier request in this
  chat went to … with model …") and compares nothing.
- **Which reply.** The reply that recording got, as its wire reads it
  (`previousReply`). It is left out, with a note ending "…, so this compares
  the requests only.", when there was no answer, it is still being recorded,
  the HTTP status is outside 2xx, the outcome isn't "done" (a reply the user
  stopped counts as failed), no wire reads it, or the stream carried an error.
  The left side is then labelled "previous request only".
- **How it compares.** `compareConversations` (`shared/lib/conversationDiff.ts`)
  works only on the vendor-neutral views, never a vendor's field: it adds the
  reply's parts, in order, to the previous request as one assistant message,
  then compares the system prompt, the tools (count, name, description,
  schema), and each message's role and parts in order. Cache markers are
  ignored, since they move every turn; tool-call arguments that differ only in
  JSON spacing match (the views pretty-print them), while key order and values
  still count.
- **The location wording.** "First difference:" then where it falls, pieces
  joined by "·": `system prompt`, `tools` (`tools · 2 before, 1 now (removed:
  write_file)`, or a tool's name, description or schema), or `message N
  (role)` with message numbers counted from 1 in what the server had, then the
  part (`sent-back thinking`, `sent-back redacted thinking`, `tool call
  <name> arguments`, a tool result, text; `part N` when a message has several
  of one kind), then the place in it: `character N of M` (first differing
  character, M the server's length), `cut after character N of M` (the new
  request has only the first N), `goes on after all M characters`, `missing
  from the new request`, `only in the new request`, or `part N: X before, Y
  now`. Example: `message 2 (assistant) · sent-back thinking · cut after
  character 40 of 84`. A line under it says how much matched (the system
  prompt, the tools, the first N messages), and each side shows a little text
  before the difference with the differing piece lit up ("(end)" when that
  side ran out, "(nothing)" when it has no piece there). When everything
  matched it says so and where the new turn starts.
- **Parameters apart.** Differing parameters (and the model) are listed in
  their own note, "Parameters that differ…", as old → new; they don't change
  the conversation, so they are never the first difference.
- **Raw-text fallback.** When either request isn't one a wire reads, the
  section says so and compares the raw bodies instead, without the reply: the
  first differing character (`compareRequests` in `shared/lib/textDiff.ts`),
  how many characters matched, and each side.

**Not a model tool.** Nothing about recordings goes into any prompt or tool
list. When debugging, the assistant reads the recordings as files or via a
command, not through a tool.

The wire capture scripts above stay as they are; the two are different tools.
The relay records every exchange with masked headers chosen by name pattern;
the recorder is in-app, off by default, and keeps only allow-listed headers.

## The trajectory view (the Dev tab)

A debugging page of its own, like the wire viewer and not a tab next to the
chat: a chat's run as an ordered list of events, with its plan steps, their
status and a strip across the whole run
(`frontend/components/trajectory/TrajectoryViewer.tsx`). Opened in its own
browser tab by the Dev tab's "Trajectory → Open view" link, at `#/trajectory`
for a chat picker (every saved chat, newest first) and `#/trajectory/<chat id>`
for one chat's run.

**What it reads.** Read-only, from the server's `/api/trajectories` routes
(`backend/api/trajectoryRoutes.ts`, behind the same `isAllowed` gate): the
list, then one chat's trajectory built by the pure reader
`shared/sessions/trajectory.ts` from what the chat's `session.json` saved.
Reading never writes. The reader knows four event kinds: `user` (a message the
user wrote), `model` (one round: text, thinking length, why the reply ended,
output tokens and the server log's token counts, times and speeds, each only
where saved), `tool` (a call with
its arguments and its result where saved; a result starting `Error:` counts as
failed, the convention `shared/harness/progress.ts` already reads), and
`marker` — the app's own lines (step start and end with the step's saved
status, check-ins, retries, the verification fix, the compaction request),
which become markers instead of user messages. It never guesses: a missing
time stays missing, never zero, and the session is never changed.

**Where the times come from.** Each time is one saved field with one meaning,
and the reader never fills one from another (`shared/types/chat.ts` documents
each field):

| On | Field | What it is | Event field |
|---|---|---|---|
| assistant message | `turnMs` | that one turn's own time: sending its request to its stream ending; every round of chats and plan steps, compaction rounds included | `timeMs` |
| assistant message | `stats.ms` | the thinking only ("thinking took") | `thinkingMs` |
| last message of a finished reply | `took.ms` | the whole reply, every round and tool call in it | `replyMs` |
| tool message | `callMs` | the call's whole time: the turn loop taking it up to its result being saved, approval and other waits for the user included | `timeMs` |
| tool message | `stats.ms` | the tool's own run, restarted at the user's answer, so a wait is left out | `runMs` (and `timeMs`, marked `timeFrom: "run"`, when there is no `callMs`: "Older chats" below) |

`turnMs` and `callMs` are saved by the turn loop (`shared/harness/agent.ts`),
never sent to the model, and missing on messages saved before they existed; a
compaction round's refusals and calls closed off after a stop have no
`callMs`, since no tool ran. The whole reply's time is never a turn's: before
`turnMs`, the reader took `took.ms` as the last turn's time, so a step's
closing turn looked as long as the whole step.

**Older chats.** An assistant message with no `turnMs` but a
`replyLog.requestId` gets its time from the server log: the `ms` of that
request's `upstream.end` line, the same span `turnMs` measures
(`backend/sessions/logTurnTimes.ts`, `upstreamRequests`, called by the
trajectory route whenever a turn saved a request id). It reads only
`server-<day>.log` for the day the id was made and the next, never the audit
log (`backend/__tests__/recoveryNeverReadsAudit.test.ts`), and writes nothing;
a turn timed this way carries `timeFrom: "serverLog"`, and a saved `turnMs`
always wins. The server log keeps two weeks, so once those days are gone, or
for a reply with no request id, the turn stays untimed. Tool calls are not in
the server log, so an older result with no `callMs` is timed by its saved run
time (`stats.ms`), marked `timeFrom: "run"` in the data but shown like any
call time on the page: it leaves out any wait for an approval, so it may be
shorter than the call was, never longer. A saved `callMs` always wins; a
result with neither stays untimed. Every row shows its own time in the same
place, at the end of its first line, for model turns and tool calls alike; a
model turn's details carry its thinking ("thinking 144 chars in 734 ms") but
not its time, and never the reply's total, which is on the step header.
`totals.toolRunTimes` counts the calls timed this way, and `totals.toolMs`
includes them.

**Where the token counts come from.** For every turn, old or new, since a
saved message keeps only its output tokens: the same server-log lookup
(`upstreamRequests`, by `replyLog.requestId`, for every assistant message
with one) returns the `upstream.end` line's `tokens` — `input` (sent fresh),
`cacheRead` (sent, read from the cache) and `output` (written) — which become
the model event's `tokens` (`fresh`, `reused`, `written`). A line without all
three valid counts is treated as having none (a partial set is dropped, not
completed). Then `written` falls back to the saved `replyLog.outputTokens`
(marked `writtenFrom: "saved"`) and fresh and reused stay missing; with
neither, the turn has no `tokens`. Nothing is estimated, and reused is never
folded into fresh. Each step's group and the run's totals add these up as
`tokens`: `fresh`, `reused`, `written` and `total`, each null when nothing
went into it, and `turnsWithoutCounts`, the turns the log had no counts for.
Their sent tokens are not in the sums (their saved written count is), so a
total with turns without counts is a lower bound, and the view says how many
there were instead of hiding them. The run's totals include turns outside any
plan step. Tokens are never read from the audit log.

**What it draws.** A totals line for the run (events, the run's tokens in the
same pieces as a step's tokens line below, or "tokens not recorded" — they
replace the old "N output tokens", since written already holds the saved
output counts — then total time — the sum of the replies' `took.ms`, only from saved values, "not
recorded" where nothing was; the reader's totals also hold `turnMs` and
`toolMs`, the turns' and calls' sums, which are parts of the replies, not
added to them); a
three-lane strip across the run — Input green, Model purple, Tools orange,
failed tool calls and cut-off replies red. The three lanes share one time
axis (`stripLayout` in the viewer): the events in order, each starting where
the one before ended, a block's place and width the fractions of the strip's
saved time that come before it and that it took — a model turn's own time
(`turnMs`, or the server log's for an older one) and a tool call's whole
time (`callMs`, or its run time for an older one), never a reply's total or
the thinking time. Places are percentages, so
the proportions are the same at any screen width. An event whose time wasn't
saved is a faded thin marker at its point, taking no time (the view never
makes one up); a strip with no times at all has markers in order only, and
says so. Then a search box, and the rows: "Outside plan steps" plus one
section per plan step (past plans labelled "Past plan n"), each step with its
status chip, its saved outcome, the step's time and its replies' total time
on its header ("step 470.5 s · replies 469.1 s": both on the step, never drawn
as a turn), a tokens line under it ("Tokens: sent 20,522 (6,972 fresh,
13,550 reused) · written 1,431 · 21,953 tokens total · 1 turn without
counts", from the step's `tokens` sums; each piece only where counted, "tokens
not recorded" when only turns without counts went in, nothing for a step with
no model turns; `tokenPieces` in the viewer, the same pieces the run's totals
line uses), its own strip on its own axis and its rows. A model block's width
is that turn's own time, a tool block's the call's whole time, an input
block's nothing (a marker); the closing turn's row shows "whole reply …" apart
from its own time, and "thinking took …" is only a detail. A tool
row shows the call's name, short arguments and an arrow to the start of its
result ("failed: …" in red when it failed); a model row shows the start of its
text. Tapping a row opens the full arguments, result or text.

**Search and filters.** A chip row under the search box: one chip per event
kind (You / Model / Tools / Markers, coloured like their strip lanes) and an
"Errors only" toggle — the same marks that turn the strip red (failed tool
call, cut-off reply, failed step). Search and filters combine into one
predicate; each step's rows and strip narrow together, while the whole-run
strip stays unfiltered on purpose. When nothing matches, the message says
whether the query or the filters emptied the list.

**Not yet.** Saving run ids to group events, comparing two trajectories, and
linking an event to its wire recording are separate, later work, as is the
duration/turns/calls filters from the design reference. Like the recordings,
nothing on this page goes into any prompt or tool list.

## Llama options

llama.cpp connections have no connector-wide preferences: how hard a model
thinks is set per model, with the **Thinking** dropdown in Settings → Models
(see "Thinking before answering"; what each entry sends is below). Sending
thinking back and thinking on every request are not preferences. There is no
Settings → Llama page any more; the old connector-wide Reasoning effort
preference (`reasoningEffort`) and the per-model Think switch (`think`) are no
longer read.

**Qwen4 hot fix** (no setting; Qwen4 models only). Qwen4 sometimes writes
`<|endoftext|>` (token 248044) partway through a long thinking phase, and
llama.cpp ends the reply there, with no text and no tool call
(https://github.com/QwenLM/Qwen4/issues/26). Every request to a model whose
id contains "qwen4" sends `"logit_bias": [[248044, -30]]`, which pushes that
token far down; no other model gets it. A full ban is not possible: llama.cpp
refuses one when tools are sent. Replaying one real empty plan step request 6
times gave 4 empty replies as sent and 0 with the bias. The fix lives in the
llama connector (`qwen4Fields`) and goes once Qwen fixes the model.

- **Sending thinking back** (always on; no setting). Whenever the model's
  template keeps thinking, its replies carry it back on either API style, in the shape the connection uses
  (thinking blocks on the Anthropic style, `reasoning_content` on the OpenAI
  style). Earlier thinking counts in the same size budget as old tool results:
  once the request passes the start line (see Tool result trimming), the
  oldest thinking is left out first and the newest
  is always kept. Each block left out leaves one short app-written note naming
  its id, and the model can read it back with the read-only `read_thinking`
  tool; how often it does so is counted per reply and summed per turn, like
  re-reads (see "Measuring it as you go" under Tool result trimming).
  The connection decides this, not the
  API style: the Anthropic connector always sends only Claude's signed blocks
  (never unsigned thinking, which Anthropic refuses); a template that drops
  thinking gets none, and background requests send none; see "Sending thinking
  back" above. Requests get 13-56% bigger. In the bench it made a model that
  thinks a lot about a hidden choice about 5 times faster (12 s vs 53 s), changed
  nothing on tool tasks, and scored lower on two no-tool tasks (10/12 and 8/12
  vs 12/12, mostly empty replies).
- **Thinking on every request** (always on; no setting). When the model's
  Thinking level (Settings → Models) is not None, a llama model thinks on every request of a reply: the first one, every
  tool round, plan steps, messages answered while a plan runs and the step
  check. Background
  requests (naming a chat, a thread's report) never think. Since thinking no
  longer switches inside a reply, the template's effort line never changes
  the start of the prompt, so the server keeps its cache at any effort level.
  The trade-off: thinking only on a reply's first request is faster (about
  2.5 s less and 65-75% fewer generated tokens per tool trial in a small test,
  with no measured quality loss), but unless the effort is medium it costs one
  re-read of the system prompt and tools per chat (about 5,800 tokens, 4.5 s
  in the plan bench).

**The thinking level** is saved per model as `thinkingLevel` in
`settings.json`'s `models`: `"default"` (`THINKING_DEFAULT`) or a level the
template listed; left out means None. The dropdown's entries come from the
connector's knobs (`thinkingKnobs` in `shared/connections/llama.ts`), which
give every entry with its label and meaning: None (value left out, tagged
off), Default (tagged default), then the template's levels; while the model
isn't loaded, only None, disabled (a saved level stays saved and shows again
once the model loads). The levels come only from llama.cpp, never from a
template found elsewhere (such as Hugging Face's). The page draws
them with the shared `ChoiceDropdown` and adds no entry of its own. For the
test model the entries are None, Default, low, medium, xhigh.

**What each entry sends.** Worked out when a request is built, in the llama
connector (`fields` and `effortFor` in `shared/connections/llama.ts`) and
nowhere else; nothing is written back to the settings. The page and the server
only pass the saved value along.

- None: `enable_thinking: false` and no effort.
- Default: thinking on, and medium (`DEFAULT_EFFORT`) only if the template
  lists it; a template that lists low, high and xhigh, or none (Qwen), gets no
  effort.
- A named level: thinking on, and that level only if the template lists it. It
  is never swapped for medium. Choose xhigh to get the behaviour from before
  the medium default (a request with no level behaved as xhigh on this
  template, so the prompt is identical).
- Capabilities unknown (model not loaded when the request is built): thinking
  on for Default or a level, but no effort is sent, since the server answers
  500 to a level its template doesn't know.
- Background calls never think and never get an effort, whatever is saved;
  Anthropic never gets this field.

**Why Default means medium.** Facts about the test model's template
(`docs/bench/effort-levels-check.md`): the field is `reasoning_effort`
inside `chat_template_kwargs`; low, medium and xhigh are accepted, "high" makes
the server answer 500. With thinking on, the template writes a line "Reasoning
effort is set to ..." at the top of the system message. With no level it
behaves as xhigh. Low adds a short line; medium adds no line; with thinking off
no line is added and the level is ignored.

That top line mattered for the server's cache while a chat switched thinking
off after a tool result; with a thinking level set, thinking now stays on for every
request of a reply ("Thinking on every request" above), so the line no longer
changes inside a reply and the numbers below are what the old rule cost. The
server re-reads a prompt from the first place it differs. At medium the thinking-on prompt is an exact prefix of
the thinking-off prompt; at unset, low and xhigh they differ after 19
characters (`docs/bench/effort-cache-prompt-check.md`). Cost model
(`docs/bench/plan-cache-summary.md`, a chat with a plan and a system prompt
of about 5,700 tokens): with unset, low or xhigh the server pays one extra full
read of the system prompt and tools per chat, about 5,800 tokens and 4.5 s, at
the first request that switches thinking off; later switches read only the new
content (173 against 66 tokens). Medium costs the same as a chat that never
thinks: 7,145 fresh tokens per run against 13,300-13,900, and 9.3 s of prompt
time against 14-14.5 s. The extra read per switch should grow with what the user
sends between tool results; that was not measured.

Quality (`docs/bench/effort-summary.md`, 36 trials per setting): right 34,
35, 36 and 35 out of 36 for unset, low, medium and xhigh, all within luck. Low
and medium used about a third fewer tokens on thinking-heavy tasks (low -38%,
medium -34%). Time differences under about 20% were noise. The earlier
`effort-cache-summary.md` overstated the cache effect and carries a correction.

**Not measured:** other models or templates, other system prompt sizes, large
pasted content, long real chats, and quality on harder work than the puzzles
used. The server ran one slot. A model without medium is unchanged. Changing
the level in the middle of a chat re-reads the chat once.

**To measure again:** `npm run bench:plan`, `npm run bench:quality` and
`npm run bench:scripted` (see `scripts/`). Without `--effort` they test the
app's default; add `--effort xhigh` for the old behaviour, or `--effort low`.
The older result notes were taken when "default" meant no level sent.

**Where it lives.** On each llama model's row in Settings → Models, declared
by the llama connector as a model knob (`thinkingKnobs`; basalt reuses it)
and drawn by `frontend/components/models/ModelKnobs.tsx`. The old Settings →
Llama page and its Reasoning effort row are gone; an old `#/settings/llama`
link opens the first Settings page. Old saved values are not migrated: a
per-model `think` stays in `settings.json` unread (a model with it starts at
None), and a saved `reasoningEffort` preference is ignored and dropped the
next time preferences are saved.

**Evidence.** The bench result notes in `docs/bench/`:
`thinking-everywhere-summary.md` (quality and speed of sending thinking back),
`cache-after-tool-summary.md` (why switching thinking between requests costs a
re-read) and `thinking-template-check.md` (how the template reads sent thinking),
`effort-levels-check.md` (what the effort levels render) and
`effort-summary.md` (speed and quality per level).

## Thinking

Whether a request thinks, how hard, and whether earlier thinking goes with
it, in one place. Numbers and reasons are in "Llama options" above and under
**Connectors** in "Settings".

**When thinking is asked.**

- llama.cpp: only when the model's **Thinking** level (Settings → Models) is
  not None. Then every request of a reply thinks: its first request and every tool
  round, in a chat reply, a plan step, an aside or the step check. There is no
  setting for it. Background calls (naming a chat, a thread's report) never
  think. The rule is `thinks` in
  `shared/connections/llama.ts`.
- Claude: there is no switch; every request to a model that can think
  adaptively asks for it.

**How the reasoning effort is chosen.** llama.cpp sends it only on a request
that thinks, as `reasoning_effort` in `chat_template_kwargs`, from the model's
saved thinking level (`effortFor`). A named level is sent if the model's
template lists it, else nothing. Default sends medium (`DEFAULT_EFFORT`) only
if the template lists it; a template that lists low, high and xhigh gets no
effort on Default. With the model's capabilities unknown nothing is sent.
Claude gets the model's **Effort** as `output_config.effort`; on Default,
nothing.

**When earlier thinking goes back.** The connection decides, whichever API
style it uses (`thinkingBack`, see the llama options above); each wire only
formats the answer.

- llama.cpp: an earlier assistant turn carries its thinking only when the
  template says it keeps thinking (llama.cpp's `supports_preserve_reasoning`),
  always, with no setting. On Chat Completions it goes as
  `reasoning_content`, on the Messages API as a thinking block with an empty
  signature. Which replies keep theirs is the same size budget as old tool
  results ("Tool result trimming" below): the oldest go first, each dropped
  block leaves one app-written note naming its id, and `read_thinking` reads
  one back ("Sending thinking back" under Llama options).
- Claude: only its own signed blocks go back, unchanged; never unsigned
  thinking.

**What each reply records.** The settings are not saved with a chat, so each
assistant message's `replyLog` keeps what its request actually carried:
`thinking` (whether it asked for thinking), `effort` (the level sent; left
out when none was) and `thinkingBack` (how many earlier assistant turns went
with their thinking; 0 is saved). Each value is read where the request is
built, by the connector from its own fields (`thinkingAsked`, `effortSent`)
and by the wire for the count, so shared code checks no vendor field.
Messages saved before a field existed lack it: missing means "not recorded",
never zero or "none".

**How `npm run why` shows it.** The Chat section has a `thinking:` line for
the whole chat, and each plan step that ran has one under it: the number of
requests, how many asked for thinking, how many replies held reasoning, the
efforts sent with a count each ("none" when a recorded reply sent none), and
how many requests sent earlier thinking back. Replies without a field are
named, for example "asked on 1 (not recorded on 1)". No message text is
printed. A reply's effort counts as recorded only when it also has
`thinkingBack`, since the two were added together. The counting is in
`backend/why/chat.ts`, the line in `backend/why/report.ts`.

## Connection kinds

Everything about a model's settings and the request fields they turn into is
decided in one module per connection kind, `shared/connections/llama.ts` and
`shared/connections/anthropic.ts`, behind one interface (`types.ts`; `index.ts`
picks the module by kind). The turn loop, the page and the server don't check
the kind; they ask:

- **Knobs**: the settings a model has and their allowed values. llama.cpp:
  Thinking, with None (tagged off), Default (tagged default) and the
  template's levels; only None, disabled, while capabilities are unknown; no knob for a
  template with no thinking switch. Claude: Effort with the supported levels, or nothing, from the
  model's capabilities. Settings → Models shows exactly these.
  Every model-row dropdown is the one shared `ChoiceDropdown`
  (`frontend/components/shared/ChoiceDropdown.tsx`), which owns only the look:
  the connection's knob gives everything it draws — the entries in order, each
  with its value, label and meaning, the dropdown's label and help, an
  optional helper line and a disabled flag. The dropdowns look alike; their
  entries are each connection's own. Each entry's meaning (`ChoiceMeaning` in
  `types.ts`) is never shown, but it is checked: **"off"** is the entry that
  turns thinking off (usually "None"); **"default"** is a real default
  reasoning level, thinking on with the level left to the model or the app
  (usually "Default"), never an off switch; **"level"** sends that level.
  Claude's Effort is Default then its levels, with no off entry; llama.cpp's
  (and basalt's) Thinking is None, Default, then the template's levels. Guard:
  `shared/__tests__/choiceEntries.test.ts` runs every entry through the
  connection's real request fields.
- **Thinking back** (`thinkingBack`): which form earlier assistant thinking
  goes back in ("none", "signed" or "plain"); there is no turn limit. Claude:
  always signed, none left out. llama.cpp: plain when the template keeps
  thinking, none otherwise, with the size budget deciding how many
  replies keep theirs. Details in "Llama options".
- **Validation**: checks a settings object for that model. The settings route
  (`PATCH /api/model-settings`, with the `connectorId`) uses it for saved
  settings, and the commands (`run`, `message`) for the settings a
  message carries. A connection the server doesn't know is checked by shape only.
- **Request fields**: the settings plus the request's **purpose** (a reply's
  first request or a later tool round, a plan step, a step check, a message
  answered while a plan runs, a background call) become fields of the request. A chat reply is
  an ordinary reply whether or not planning is offered.
  `shared/api.ts` asks for them; `runTurn` and `reviewStep` only say why they
  ask. llama.cpp: `chat_template_kwargs.enable_thinking` is true on every
  request of a chat reply, plan step, message answered while a plan runs or
  step check, tool rounds included, when the thinking level is not None,
  with `reasoning_effort` as in "Thinking" above; it is never true in the
  background. Claude:
  adaptive thinking on every purpose if the model supports it (background
  calls too: one-shot and short, and a name with reasoning in it would be
  worse than the few tokens), and `output_config.effort` when a supported
  level is set.

### Dropdown entry meanings: None and Default

Every entry a connection puts in a model-row dropdown carries a meaning tag
(`ChoiceMeaning`, `shared/connections/types.ts`), and the tag must be true:

- **off**: the entry that turns thinking off. Label it "None".
- **default**: a real default reasoning level: thinking stays on and the
  level is left to the model or the app. Label it "Default". Never use it as
  the off switch (a new connection kind once did, which is why this is
  checked).
- **level**: sends that named level.

The dropdown (`ChoiceDropdown`) never shows or relabels the tag; it draws
only the knob's entries, labels, helper line and disabled flag.

Guards: `shared/__tests__/choiceEntries.test.ts` takes every connection
module in `shared/connections/` (a kind without sample capabilities doesn't
type-check; a module no kind reaches fails), builds the real request fields
with each entry chosen and checks: off → `thinkingAsked` false; default →
thinking not turned off and no level beyond the connector's documented
default (the connection's `defaultLevel`: llama.cpp's `DEFAULT_EFFORT`,
medium; Claude has none); level → `effortSent` is that
level. It also fails an entry labelled "Default" not tagged default, or
"None" not tagged off. `frontend/__tests__/ChoiceDropdown.test.tsx` checks
the dropdown draws no entry or word the knob didn't give and honours
`disabled`.

### What a model can do

Each connection also says what a model can take, from what its server reports
(`Capabilities` in `types.ts`; each module has `capabilitiesPath`, `fromList`
and `fromAnswer`, and `getCapabilities` in `shared/api.ts` asks once per model and
keeps the answer). The common facts are `images`, `pdf`, `thinking` and
`contextSize`, and for Claude `maxOutput` and `deprecated` / `retiresAt`. A fact
the server doesn't give is **unknown, which is not "no"**: only an explicit
"no" takes a feature away, so a model whose server says nothing still gets
images and the Thinking dropdown (with only None until it is loaded).

- **Claude**: the Models API (`GET /v1/models`, and `/v1/models/<id>` for one):
  `capabilities.image_input`, `pdf_input`, `thinking`, `effort`, plus
  `max_input_tokens` (the context size the ring uses), `max_tokens`,
  `lifecycle` and `retires_at`.
- **llama.cpp**: the model list's `architecture.input_modalities` (images,
  known for every model) and `GET /props?model=<id>` (`modalities.vision`, the
  `chat_template`, and `chat_template_caps.reasoning_effort_levels`). The proxy
  passes `GET /api/c/<id>/props` through (read-only, with the key added as for
  any call). Only a **loaded** model answers: the page sends `autoload=false`,
  because a router would otherwise load the model just to be asked. An unloaded
  model keeps what the list said, and is asked again a few seconds later or when
  the list is read with the model loaded. The server has no "thinks" flag, so
  the Thinking dropdown is shown unless the model's template has no
  `enable_thinking` (the variable wicho sends); a template that always thinks
  has no switch to turn. `reasoning_effort_levels` (kept as the template
  profile's `effortLevels`) gives the dropdown's levels after Default; Qwen's
  is empty, so it gets None and Default only.
- **Where it shows**: the paperclip (above), the model picker (small image, PDF
  and thinking icons for what the model can do, the context size on its second
  line, and "Deprecated, retires <date>" for a Claude model Anthropic is
  retiring), the context ring (Claude's real `max_input_tokens`), and Thinking in
  Settings → Models.
- **Never an image to a model that takes none**: `streamChat` checks the
  capabilities before every request, and for a model that says it reads no
  images takes the images out of the request, with a line in their place telling
  the model they weren't sent. The saved chat keeps them.

A new setting is added to `ModelOptions` and to the modules; the run options,
the queue (`QueuedMessage.options.modelOptions`) and the turn loop carry the
object as it is. A saved queue from before this has `thinkOn` and `effort` in
each item; they are read as the object (`readModelOptions`), and the `think`
it carries is kept but no connection reads it.

A model's context and other settings come from the server's preset file
(`--models-preset`); the load API takes only the model's name. For a context
on every model, set it in the file's `[*]` section, for example
`ctx-size = 131072`.

You can also **Search Hugging Face** for GGUF models:
1. Enter a model name (e.g., "llama-2", "mistral", "qwen") and press Enter or
   **Search**
2. The 20 most downloaded matching GGUF models show, each with its owner,
   downloads and likes
3. The download icon at the end of a result downloads it to the server
4. The downloaded model appears in the model list and can be loaded/unloaded

The search goes through our server to Hugging Face's API. Its results don't
include an author, so the owner comes from the model id ("owner/repo").

## What a Claude chat costs

A llama.cpp model costs nothing per token. On an Anthropic connection you pay
Anthropic per token, on your key. Prices change, so check
[Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing)
before quoting one; the numbers below are as of November 2026.

**What's billed.** Every request, not only your messages: each tool round, plan
steps, step checks, messages answered while a plan runs, and the small
background calls (naming a chat, a thread's report). Each request is billed for:

- **Input**: everything sent, which is the whole conversation so far, the
  system prompt, the tool descriptions and the tool results (old ones are
  left out once the chat is long: see [Tool result trimming](#tool-result-trimming)).
  A reply with ten tool calls sends the conversation ten times. In a long chat
  this is usually most of the bill.
- **Output**: the reply text, the tool calls, and **all** of Claude's
  thinking. The Reasoning bar shows a summary written by another model; the
  summary costs nothing extra, and hiding it would save nothing. The thinking
  token count on the bar counts the summary's pieces, so it is lower than what
  you pay for.

**Prompt caching.** Each request asks Anthropic to cache the conversation
(`cache_control`, the default five-minute cache). Reading a cached part costs a
fraction of the input price; writing it costs 1.25 times the input price. So a
request is cheap when the conversation before it is still cached, and costs
more than an uncached one when it has to be written again. That happens when:

- **more than about five minutes pass** between requests (stepping away), since
  the cache lives five minutes from the request that last used it;
- **the model changes** mid-chat (each model has its own cache), so a cheaper
  model for one question saves nothing in the same chat;
- **Effort changes** (thinking or effort settings are part of what is cached);
- **an earlier message is edited**, or the system prompt or the tools change
  (attaching a folder, changing the working directory, turning a tool on or
  off).

**Prices, per million tokens** (November 2026):

| Model | Input | Output | Cached read |
|---|---|---|---|
| Haiku 5.5 | $0.10 ($0.50 above 100K-token prompts) | $0.50 ($2.50) | |
| Sonnet 5.5 | $2 | $10 | $0.10 |
| Opus 5.5 | $4 | $20 | $0.20 |
| Fable 5.2 | $8 | $40 | $0.20 |
| Haiku 4.5 | $1 | $5 | |

An older model isn't cheaper: Haiku 4.5 costs ten times Haiku 5.5, and Sonnet
4.5 (deprecated, retiring 30 November 2026) costs more than Sonnet 5.5.
Running without thinking (Haiku 4.5, Sonnet 4.5) doesn't make a model cheaper
either.

**What lowers the cost**: a lower **Effort** (less thinking, fewer tool calls,
shorter replies); a new chat when the topic changes, so
the old history stops being sent; asking for parts of files rather than whole
ones; replying within a few minutes while the cache is warm; and keeping one
model and one Effort for a chat. Turning thinking off is not a saving: Claude
then writes its reasoning into the reply instead, and once that is quoted back
Anthropic refuses later requests (`reasoning_extraction`).

### Tool result trimming

Tool result trimming is what the code calls clearing, and the point it has
reached is the cut. It is **smart trimming**, a setting that sits on top of
compaction: compaction always happens when a request would reach 92% of the
window ([Compaction](#compaction)), and smart trimming, when on, keeps most
requests well below that line.

**The setting.** Settings → Agent → **Context** → **Smart trimming**, a
switch just below **Plan step replies**, saved as `smartTrimming` (a boolean)
in `~/.wicho/settings.json`, **on by default**. One setting for chat replies
and plan steps alike, with the same rules in both:

- **On**: requests trim old tool results and thinking as described in this
  section.
- **Off**: every request sends everything (`keepAll` on the request), chat
  replies and plan steps alike; compaction at 92% does all the work.

The server reads it (`backend/sessions/store.ts`: anything but a saved
`false` reads as on; `backend/api/preferences.ts` accepts only a boolean) and
copies it into every run when the run starts (`backend/sessions/runStart.ts`),
so a change applies from the next reply or plan run; a run already going keeps
what it started with. The page's row
(`frontend/components/settings/AgentSmartTrimming.tsx`, a shared
`SettingsOption`) draws nothing until the server's answer holds a true/false
value. There is no separate choice for plan steps any more: the old **Plan
step context** row and its `stepContext` preference ("trim" or "compact") are
gone. Loading settings keeps only the preference keys this version knows, so
an old `stepContext` in `settings.json` is dropped from the file at the next
save of any setting, with no code that names it.

Every request carries the whole chat, and in a working
chat most of that is tool results: whole files and command output. Replayed
over the saved chats (November 2026), tool results were 50–90% of a long
chat's history. The model needs a result while it acts on it; after that,
its reply already says what mattered. So once a request is long, old tool
results are left out of what the model is sent, and a one-line note takes
the place of each (`toolResultStub`):

> [Removed to save space: the result of read_file (84,312 characters). It is
> not recoverable here; a new call returns current content, not what was here
> before.]

The note says which tool and how long the result was, so the model reads it
again instead of guessing. The chat you see and the saved chat keep
everything; only the requests change. The code is `shared/harness/toolResults.ts`; the
numbers below are its constants.

**Which results.** Only once the whole request, with nothing left out, passes
the **start line** (below: 80% of the window, at most 160,000 tokens), counted
as the system text, tools, messages and items together, in real tokens or the
calibrated estimate (`reachesStart`); when thinking is sent back as plain text
it counts toward that same line, since it is part of the budget (see "Sending
thinking back" under Llama options). Then the whole history's items are one
pile, whatever reply they belong to, and the oldest go, by weight, until what
is kept is under the **cut-back line** (`wholeCount`), with the newest kept
down to the floor (below). No reply is kept whole for being the last one: a
follow-up like "fix that error" right after a long reply still has the newest
results, since the floor and the cut-back line keep the newest ones. Only
results are replaced with such notes: tool calls
(what the model sent, such as a file it wrote), your messages, the replies
and the thinking are never touched. When thinking is sent back as plain text,
though, the oldest thinking may be dropped whole: each dropped block leaves
one short app-written note naming its id, and `read_thinking` reads the
block back ("Sending thinking back" under Llama options). Every result and
every thinking block is an item whatever its size, short ones too: the cut
goes oldest first over one ordered list, so the results and thinking before
it go together, in message order, each leaving its note, on every
connection. Until November 2026 items under 1,000 characters were left out
of the count and never cut, so short thinking stayed behind the cut: replayed
over a real plan step (97 requests, 196,608 window), up to 14 old thinking
blocks went in one request below the cut, 456 over the step; counting every
item, none do, the cut moves about as often (13 times against 14), and the
largest request is the same.

**When the cut moves: decided by each request alone.** A cache is reused only
up to the first thing that differs from the last request; everything after
that is written again (Anthropic, at 25 times the price of reading it) or
processed again (llama.cpp, which costs time). Moving the cut changes the
history partway in, so each move rewrites everything after it. What keeps
moves rare is the gap between the two lines (below), not saved state: each
request decides its cut from the history it sends alone (`requestCount`), the
same for a chat reply, a plan step, a side question and a page's own request,
so the same history always gives the same cut, and the cut moves only when
the kept items pass the high mark again. Nothing about the cut is saved with
the chat. A chat saved before this may still hold a `toolResultCut` field;
nothing reads it.

`requestCount` is the larger of two counts: the whole history as one pile
(`wholeCount`, above), and the newest reply on its own when its own items are
heavy (`heavyCount`: when that reply's items kept pass the high mark, the
oldest go until those kept are under the low mark, `replyWindow`). A step's
history starts at its own "Do step" message, and after a retry (the check
said not done, a dispute, a recovery) its first reply sits behind the retry
note, so the whole-pile count is what reaches it.

Until this rule, chats trimmed differently from plan steps: a chat kept the
last reply's results whole (`crossReplyCount`), and its cut was decided once
per turn, saved as `toolResultCut`, and moved only when the chat had been idle
5 minutes (`IDLE_MS`) or about 50,000 tokens of old results had piled up
(`WARM_MOVE_TOKENS`). All of that is gone; chats and steps use the one rule.
Taking out the last-reply rule also lowered some steps' cuts (one test's count
went from 16 results to 14).

**Two lines for the whole request (`requestLines`).** One measure decides all
of it: the whole request against the model's window. The **start line** is the
smaller of 80% of the window and 160,000 tokens; the **cut-back line** the
smaller of 40% of it and 80,000 (`START_LINE_SHARE`, `START_LINE_CAP_TOKENS`,
`CUT_BACK_LINE_SHARE`, `CUT_BACK_LINE_CAP_TOKENS`; rounded down). The start line
leaves about 20% of the window for the next reply (its text, calls and the
results they bring) before the server would refuse a request; it was 60% and
120,000 until a replay showed a third of a heavy chat's requests already past
it before any result was counted. With no window known (missing, 0, not a
number) the lines are the caps themselves:

| Context size | Start line | Cut-back line |
|---|---|---|
| 32,000 | 25,600 | 12,800 |
| 128,000 | 102,400 | 51,200 |
| 196,608 | 157,286 | 78,643 |
| 1,000,000 | 160,000 | 80,000 |
| unknown | 160,000 | 80,000 |

The items' marks follow from the lines (`replyBudget`): the high mark is the
start line minus the request's **fixed part** (system text, tools, the step's
instructions, and the model's own text and tool calls, which are never hidden),
the low mark the cut-back line minus the same, and neither goes below the floor
(below). So items start to go when the whole request passes the start line and
are cut back until it is under the cut-back line. The gap between the lines
keeps the cut from moving often, so the cache is rewritten rarely; the caps
keep a big window from carrying more than a request is worth paying for. There
are no separate caps on the items.

On a reply's first request there is no real count yet, so the fixed part is
estimated from the request itself (`fixedEstimate`, about four characters a
token, or the tools' size from an earlier request) and calibrated by the chat's
last measured real tokens per estimated one (`fixedScale` on the request; with
none, the estimate is taken as real), and the same lines apply (`replyWindow`).
The limit is
the app's on both connections: on llama.cpp the app removes the results itself;
on Claude the app works out how many results go (`requestCount`) and tells
Anthropic to keep that many, and Anthropic carries it out. The reply runner
hands the size to the request (`contextSize`) on every connection, and the
chat's last scale (`fixedScale`); nothing about the cut is saved afterwards.
Trimming the whole history as one pile (`wholeCount`) was first made for plan
steps: a replay of a real step 3 on a 196,608 window went from 13 requests
over the window (up to about 249,000 tokens) to none, and a retried step's
first-reply results are cut too. Chats now use it as well. Check-ins and the
note after a round that ended on reasoning alone are not new replies here.
All of this applies only with smart trimming on; off, a request cuts nothing
and compaction at 92% shortens it instead ([Compaction](#compaction)).

**Later requests use the real count (`nextResultsWindow`, `replyBudget`).**
The estimate is low for code-heavy content: in a plan step of 287 tool calls on
a 196,608-token window the app thought the request fitted, and the server
refused it at 196,772 real tokens (a factor of 1.414 over the estimate). So from
a reply's second request on, the fixed part comes from what the previous
request really cost:

1. **What cannot be hidden**, in real tokens, is that request's real total
   (`contextTokens`) minus the results and kept thinking it carried whole
   (`keptResultTokens`, an estimate, times the usage's `scale`, the real
   tokens per estimated one). It is
   the system text, the tools, the step's instructions and the model's own text
   and calls, which are never hidden.
2. **The marks** are the start line and the cut-back line minus that. With a
   196,608 window and 75,000 that cannot be hidden the high mark is 82,286 and
   the low mark would be 3,643, so the floor (8,000 or more) applies; with
   nothing, 157,286 and 78,643.
3. **A floor**: never fewer than the newest three items (results, and thinking
   too when it is counted), or 8,000 real tokens,
   whichever is more (`RESULTS_FLOOR_KEPT`, `RESULTS_FLOOR_TOKENS`).
4. The marks are divided by the scale to go back to estimated tokens, which is
   what the cut counts.

With no window, no real count or no kept-results figure (a connection that
reports none), the first request's marks stay in force. Nothing in it asks
which vendor it is: the same marks go to llama.cpp and, as the count to keep, to
Anthropic. On the refused run's numbers, the old fixed marks it ran under pass
92% of the window, and marks from the real count keep every request under it
(`toolResults.test.ts`, `resultsWindowTurn.test.ts`).

Replayed over step 3 of two real plan steps (196,608 window), the lines cut
about as often as the old marks (40 against 34, 54 against 51) with fewer
requests over the start line (93 against 106, 114 against 162). Cuts stayed
frequent there because, at a 60% start line, the model's own text and calls
alone passed it in about a third of the requests, which leaves the items at the
floor whatever the lines. At 80% the same replay cut 26 and 39 times instead
of 40 and 54, and the fixed part alone passed the line in 7% and 3% of the
requests. The second chat also had requests past the window at both lines (5
at 60%, 13 at 80%), all in a step's second reply, which carries the first
reply's results whole because a step's first reply is never cut; that is a
separate gap, and the higher line leans on it more.

**When trimming isn't enough (`windowIsFull`).** If, even with this reply's
results hidden down to the floor, the next request is projected at or above
92% of the window (`WINDOW_FULL_SHARE`, real tokens, the estimate times the
scale), the reply compacts before sending it ([Compaction inside a
reply](#compaction-inside-a-reply)) and goes on from the summary. This test is
how a trimming-on reply decides "full"; it counts only this reply's own
results, so it can miss a case where older kept results fill the window, and
it never fires on a guess: with no window or no real count it does nothing.
Only when every compaction try fails does the reply stop with the window-full
failure (`windowFullError`), described there.

On llama.cpp the note that replaces a left-out result also carries a short
outline the tool made when it produced the result (`outline` on the tool
message, `ToolOutcome.outline`; `backend/tools/outline.ts`): for `read_file` the
first line and the names and line numbers of its declarations (at most 30, and
700 characters), for `grep` the match count and the first 10 files with their
counts. The harness only copies it into the note (`toolResultStub`, cut at 800
characters); it never reads it. A tool message saved before the field existed,
or from a tool that gives none, keeps the plain note. Claude's note is Anthropic's
and has none. The turn loop does not save an outline with an error result.

**What was measured** (Sonnet 5.5, November 2026, test requests through the
proxy):

| What | Cache write | Cache read |
|---|---|---|
| No cut: one more tool round | ~500 tokens (just the new call) | the rest |
| Cut moving on every tool call | the whole prompt, every request | 0 |
| Cut steady within a turn | ~500 tokens per round | the rest |
| The request where the cut moves | the whole (shorter) history once | 0 |

Two things about Anthropic's clearing (context editing's `clear_tool_uses`,
a beta) that its docs don't say, found by measuring:

- With the `trigger` near the prompt's size, Anthropic stops clearing as
  soon as the prompt is under it, so how many it clears depends on sizes and
  drifts from one request to the next, which breaks the cache. wicho
  therefore decides when the chat is long itself, and sends the trigger far
  below any real prompt (1,024 tokens), with `keep` set to exactly the
  results it wants kept; Anthropic then clears all but `keep`, every time.
- `clear_at_least` is left out: when a request can't clear that much,
  nothing is cleared for it at all and the whole history goes again.

**Why Anthropic does it on Claude, not wicho.** Claude's thinking blocks
carry a signature bound to the exact conversation before them. Editing an
earlier message would make every later thinking block fail that check:
Anthropic drops them or refuses the request ("bound to a different
conversation"). Anthropic's own clearing happens after the check, so
wicho sends the history unchanged and Anthropic swaps in the notes. On
llama.cpp, whose thinking isn't signed, wicho builds the shorter request
itself.

**Replayed over the saved chats**, for the chat rule used before chats and
steps shared one (31 Claude chats, 12 llama.cpp chats, about 1,900 requests;
Sonnet 5.5 list prices; an estimate, since the messages have no timestamps,
so two cases). The current rule, cut by weight with a gap between the lines,
has not been replayed this way:

| Rule | You reply within 5 min | You reply after 5 min |
|---|---|---|
| Nothing left out | $12.41 | $48.48 |
| Cut moves at every message | $18.58 (worse) | $28.29 |
| Cut moves only when idle (the old chat rule) | $11.39 | $28.15 |

Tokens sent on Claude went from 59.2M to 44.8M (quick replies) or 37.3M
(slow ones). llama.cpp barely changed: its chats rarely get long enough
(reprocessing 1.2M → 1.1M tokens). In 24 of 581 tool calls made while
something was cleared (4%), the call's arguments held text found only in a
cleared result, typically an edit whose "find this" came from a file read
two replies earlier; each would have cost a read first.

**Measuring it as you go.** Each turn's line in `~/.wicho/usage.jsonl`
has `clearedResults` and `clearedTokens` (summed over the turn's requests:
Anthropic's own counts on Claude, an estimate from length on llama.cpp) and
`rereads`, the tool calls that asked again for a result that had been left
out (same tool and arguments, compared by meaning, not spacing). On Claude
the saving is roughly the cleared tokens at the cache-read price, less the
history rewritten when the cut moves (the cache write of that turn's first
request). Re-reads are what it cost. If they are often above 0, the cut is
too eager. The server log's `cleared` field says the same per request.

Thinking left out is measured the same way: `thinkingReads` on the turn's line
is the `read_thinking` calls that named a dropped block's id, summed over the
turn's requests, and each reply's saved `replyLog` keeps its own count (0
included; a reply that makes no calls has none, meaning "not recorded"). A
high count says the model needs the old thinking often; a low one says
dropping it is safe. `npm run why` shows the same per chat and per plan step
("thinking read back on …").

**What it doesn't do yet.** Tool *inputs* stay in, which can be 10–19% of a
heavy chat. When the model's own text and calls alone pass the start line, the
items sit at the floor and the cut moves about every second reply; the gap
between the lines only helps when items fill the request. Compaction (below),
always on at 92% whatever this setting says, is what shortens a chat or a
step for good.

### After a finished plan: one report per step

Each plan step runs with a fresh context of its own, so once the plan has
finished, the steps' history (each "Do step" prompt, every tool call and its
arguments, every result) is no use to the chat's next reply. Sent whole it can
still pass the model's context: one 10-step plan's history came to about
154,000 tokens against a 130,000-token limit, even with its tool results
already replaced by the removed note.

So chat messages and compaction send **one short report per step** instead
of the steps' history, for two kinds of plan:

- **Older plans** (moved aside into the chat's past plans when a new plan was
  written) are always reported: every one of their steps whose messages are in
  the history, whatever its saved status. Their reports start "Earlier plan
  ("summary"), step N (status):", without the summary in brackets when the
  plan had none, and come first, oldest plan first.
- **The current plan** is reported only once it has finished; while it runs
  or waits, its steps' history is sent as before. A plan counts as finished
  when none of its steps is running or waiting and its steps' messages are in
  the history (`justFinishedPlan` in `shared/harness/toolResults.ts`).

Each step's report is its number, its line, how it ended (its status), its
note if it has one, and its last words (what the step's model said last). Each unbroken run of step messages becomes
one message, worded "These plan steps ran earlier; their full history is not
shown here:" followed by the reports of the steps in that run. Anything
between the steps (a message answered while the plan runs, "Notes from the
plan", your own messages) stays where it was. The code is `shared/harness/planReports.ts`; the swap
happens in the one place that sends chat requests (`streamChat`), before
results are cut and the context is counted, so the counts are of what is
really sent, and the result cut is moved to point at the same results it did
before.

- **The saved chat keeps everything.** This is a view of one request only:
  every step message stays in the saved chat and on screen, and nothing moves
  the history start.
- **Chat messages and compaction get it.** Compaction summarizes from the
  reports rather than the steps' history, so a chat whose plan history alone
  passes the model's context can still be compacted. Plan steps and side
  questions send their own history as before.
- **Reports are whole.** No report is cut short yet.

**Later layers, not built:** a named setting to turn it off, and a size cap
per report.

## What fills the context

The context ring's popover shows, besides the total the server reports, where
those tokens come from. Every piece of a request belongs to exactly one of four
buckets:

- **System**: the system prompt (including the skills list), the project
  instructions file, the standing rules, the persona, and the attached/off note
  the app adds.
- **Tools**: the tool definitions. All of them are sent when tools are on,
  including ones switched off. None are sent, and the bucket counts zero, when
  the model's connector withholds tools (its template said it can't take them;
  see "The template profile and the template bench").
- **Skills**: only the text of skills the model has opened (results of the
  skill-loading tool). It is decided by a recorded fact: the call that
  produced the result was the skill-loading tool, found by the call's id and
  name. Never guessed from the text.
- **Conversation**: everything else.

A fifth row, **not accounted for**, is the server's real total minus the sum of
the four estimates.

- **The count is made on the request that is really sent**: in the one place
  that sends chat requests, after cut-off replies are dropped, unanswered calls
  closed, images stripped, a finished plan's steps replaced by one report per
  step (see "After a finished plan: one report per step"; the report message
  counts in Conversation, and the steps' history it replaces isn't counted)
  and old tool results replaced by the removed note
  (a skill replaced by the note counts as the note's size), and before the
  vendor's wire reshapes anything. Only the main reply loop's requests reach
  the chat; plan-step checks, naming, thread reports and messages answered
  while a plan runs don't.
- **Each reply scales the estimates to the real count.** The estimate is about
  1 token per 4 characters, which is far off on code-heavy chats (Claude often
  counts nearly twice as many). After every reply the pieces in the request are
  multiplied by one factor so they add up exactly to the real prompt: the
  server's total minus the model's own reply tokens. The factor is stored with
  the rows and the popover shows it ("estimates scaled x1.8"). It is kept
  between 0.5 and 3; if the gap is wider the rows stop short and the last row
  shows the rest. With no real count there is no factor and the rows stay raw.
  Claude's clearing is taken off first, so the scale is worked out on what was
  really sent.
- **Exact system and tools when the popover opens.** The page asks the server,
  which uses the chat's stored connection and model to ask the provider's free
  counting call for the system prompt and the tool definitions alone (each
  measured as the difference from a tiny baseline message). The conversation
  and skills get what is left of the real prompt, split by the stored ratio. The
  two exact numbers are kept per chat, keyed by the system prompt, the tool
  definitions and the model, so reopening asks nothing and a changed prompt asks
  again. The popover draws the scaled rows first, marked approximate, and
  swaps in the counted rows when the answer comes; the total never moves, only
  the split. If the connection can't count, fails or is rate limited, the
  approximate rows stay. Tools that this request did not carry are shown but
  not taken off the prompt.
- **The tools figure** is taken from a request that carried tool definitions.
  A turn's last request carries none, and keeps the previous figure rather
  than dropping to zero.
- **A message is counted as its vendor sends it.** A Claude reply that kept
  its saved blocks (thinking with its signature, text, tool calls) is sent as
  those blocks, so the blocks are what is counted, thinking included. Every
  other message counts as its text plus its tool calls' names and arguments;
  llama.cpp never counts blocks. Shared code asks the connector how big a
  message is as sent.
- **Thinking sent back counts in Conversation.** On llama.cpp, a reply's
  reasoning is counted only when that request really sends it: the connector
  is handed the same answer the wire uses (`thinkingBack`, form "plain"), after
  the cut has taken reasoning off the oldest replies. Reasoning taken off
  counts as its note (in the tool result or user update that carries it);
  with form "none" nothing is added. This matches the sizes the cut itself
  uses for kept reasoning (`keptItemTokens`). Before, the count left sent
  thinking out, so the real prompt looked far bigger than the estimate and the
  factor came out inflated (x2.4 where x1.25 was true, on a chat with 34k of
  sent thinking), which in turn made the fixed part of the cut's budget look
  far too small. Claude is unchanged: its saved blocks already include
  signed thinking. Test: `sentThinkingCalibration`.
- **Vendor-side clearing**: llama.cpp clears nothing on the server, so nothing
  is taken off. Anthropic clears the oldest tool results on its own side and
  says how many it cleared. The Claude connector takes the app's own estimate
  of exactly those first results off Skills (if the result was a skill) or
  Conversation, and adds back a small size for the placeholder left in each
  one. The count is clamped to the results there are and never goes below
  zero. Anthropic's own count of cleared tokens is not used, because it is in
  real tokens and the buckets are estimates. Shared code only asks the
  connector.
- **What the not-accounted-for row now holds**: the model's own reply tokens
  (the server's total includes them, and no part of the request does), plus
  whatever the factor's limits left over. **Later layer, not built:** a
  background exact count when the factor jumps between replies (images, new
  tools or large attachments make it jump), and an exact count of the
  conversation to show any piece still uncounted.
- **Where it is kept**: as optional extra fields on the chat's stored usage,
  for the latest request only. Compaction clears it with the rest of the usage;
  chats saved before it existed have none and show only the total. The page
  draws what is stored and works out nothing.
- **A new kind of text in a request must name its bucket.** The guard test
  `everyRequestPieceHasABucket` fails if a counted piece has none, or if the
  four estimates plus the leftover don't equal the server's total.

### What happens to opened skills (subtle, on purpose for now)

The skills list and the text of an opened skill are different things, and only
the text can go.

- **The list stays.** It is part of the system prompt, which is built again for
  every message, so after any clearing or compaction the model still knows which
  skills exist.
- **The text of an opened skill is an ordinary tool result.** Nothing marks it
  as special, so it goes the way any tool result goes:
  - **Old tool results being left out** (the clearing described above): once
    the request passes the start line the app stops sending old results and sends the note
    "Removed to save space... Call the tool again if you need it" in their place.
    On Claude, Anthropic does this on its side and the app can't exempt a tool.
  - **Compaction**: the opened skill is in the stretch the summary replaces. The
    compaction instructions (`content/prompts/compaction-instructions.md`) never mention
    skills, so the summary only keeps whatever the model chose to write down
    about them, and nothing says which skills had been open.
- **The model must open it again.** That costs the same tokens as the first
  time. This is the accepted trade-off for now: a skill's text is expensive to
  carry in every request, and the list is cheap.
- **The risk is quiet drift, not cost.** After a compaction nothing tells the
  model its skill text is gone, so it may carry on from the summary alone and
  stop following the skill without noticing. The removed-result note does say
  to call the tool again; a compaction summary does not. If this shows up, the
  cheap fix is a line in the compaction instructions asking the summary to name
  the skills that were open and to reopen them when needed.
- **The Skills row shows the cost.** It counts what is sent right now, so it
  drops when a skill's text is replaced by the note or by a summary.

Keeping opened skills from being cleared as old tool results is a separate
todo; this section only counts them and records the behaviour.

## Compaction

When a chat gets nearly full, the model writes a summary of the conversation so
far, and from then on it is sent that summary instead of the older messages.
**Nothing is deleted:** every message stays in the saved chat and on screen, and
compaction adds two messages and changes only `contextStart` and `usage` among
the fields that exist. A divider marks the **history start**, the point where
what the model sees begins. Old messages stay readable above it. Nothing else
ever moves the history start: starting a todo makes a new chat, and no action
clears a chat (`frontend/__tests__/noContextClear.test.ts`).

In `session.json`, after one compaction, it looks like this:

```
messages:
  0  user       "fix the login bug"
  1  assistant  (tool calls) ...
  2  tool       (result of a tool)
  3  assistant  "Fixed it."
  4  user       "please summarize..."     compaction: true
  5  assistant  "Summary: ..."            compaction: true

contextStart: 4
usage: null
```

### Words used here

- **Message**: one entry in the chat: yours, one from the model, or a tool result.
  `session.json` holds one flat list of them, in the order they happened.
- **Turn**: your message, the tool runs and the reply. Only a way of grouping
  messages: the page does it when it draws the chat, and the file has no turns.
  Compaction is a turn of its own: the request and the summary.
- **Reply**: the model's side of a turn, from its first round to its final answer.
- **Round**: one trip to the model inside a reply: it answers, or asks for tools
  and gets their results.
- **History start** (`contextStart` in `session.json`): the 0-based position in
  the message list of the first message the model is sent. It always points at
  the first message of a turn or at a compaction request, but it is stored as
  a plain number.
- **Run**: the server's hold on the chat while it is busy. A compaction before
  a message is a turn of its own inside that message's run, before the reply;
  a compaction inside a reply is part of that reply.
- **Estimated tokens**: the app's own count of a text, its characters divided by
  4 (`tokensOf`). It is what the app has before a request goes out.
- **Real tokens**: the count the model server reports for a request it has read
  (the prompt, plus the reply for `contextTokens`). It is about 1.15 times the
  estimate for typical chats (median over 102 saved local chats, middle half 1.08
  to 1.24) and up to 1.6 for code-heavy ones. `scale` is the real tokens per
  estimated one for one request, kept between 0.5 and 3.

### The flow, in the file

Compaction is always on, for chat replies and plan steps, whatever smart
trimming says: a chat is compacted when its next request would reach 92% of
the model's window (`COMPACT_SHARE`, the same line as `WINDOW_FULL_SHARE`).
There is no compaction after a reply any more (it used to start at 60%,
`COMPACT_AT`, now removed). "sent" is the part of the list the model is sent:
from `contextStart` on.

1. A reply is working. After a round's tool results the next request would
   reach 93% of the window. Nothing has been added yet.
   ```
   0 user       "fix the login bug"
   1 assistant  (tool calls)
   2 tool       (result)
   contextStart: 0     usage: 88%      sent: 0, 1, 2
   ```
2. Before sending that request, the reply adds the compaction request, and the
   model streams its summary into the next message. `contextStart` has not
   moved.
   ```
   3 user       "please summarize..."   compaction: true
   4 assistant  "Summary: ..."          compaction: true   (streaming)
   contextStart: 0     sent: 0 to 4
   ```
3. The summary is complete and the reply goes on from it. Its next requests
   send the reply's opening message, the request, the summary, a short app note
   (`CHAT_CONTINUE_NOTE`, never saved) and what comes after (`chatHistory`).
   ```
   5 assistant  (tool calls)
   6 tool       (result)
   7 assistant  "Fixed it."
   contextStart: 0     sent: 0, 3, 4, (note), 5, 6, 7
   ```
4. The reply ends. `contextStart` moves to the request; `usage` stays, since
   it is the count of the reply's last request, made from the summary on.
   ```
   contextStart: 3     sent: 3 to 7
   ```
5. You send a message. The model is sent the summary and everything after it.
   ```
   8 user       "now add logout"
   9 assistant  "Done."
   contextStart: 3     sent: 3 to 9
   ```
6. Much later the chat fills again and is compacted again. Messages 0 to 7
   stay in the file and on screen above the divider. The second summary is
   written from what was sent (3 onward), so the first summary is part of it.
7. If the summary can't be had (the request fails, the model writes no text,
   or its reply is cut off at its output limit), messages 3 and 4 of step 2
   are removed again and it is tried again, `MAX_COMPACT_TRIES` (2) times in
   all. When every try fails the reply stops with the window-full failure
   (below); `contextStart` stays 0 and nothing is cut.
   ```
   0 to 2 as in step 1
   contextStart: 0     sent: 0, 1, 2
   ```

A reply that ends with its last request at or above the line (it reached 92%
on its final answer, with no round after it to compact in) leaves the chat
full; the next message then compacts first, as a turn of its own (see "When",
below), and `usage` is cleared when that summary is had.

### How it works

- **How the summary is asked for.** As an ordinary message in the chat, through
  the same request as any reply: same system prompt, same tools, and the same
  old tool results left out as the reply's own requests (none with smart
  trimming off). That way the start of the request is exactly the last one's,
  and the server (llama.cpp, or Anthropic's prompt cache) reuses its work on it
  instead of reading the whole conversation again. The tools stay in the request
  but may not run: a call gets "Tools aren't available while you write the
  summary". The wording of the request is the file
  `content/prompts/compaction-instructions.md` (in `content/`, next to `content/personas/`),
  loaded by `backend/prompt/compactInstruction.ts`. It tells the model the summary is for
  itself, with no access to the messages above, and asks for headings: Goal,
  What I explicitly agreed to (only what the user approved, chose or confirmed
  in their own words, from any message; approved material copied word for word
  in full, typos included, with the message it came from), Proposed by you, not
  confirmed by me (everything the model proposed, restated or filled in that
  the user didn't explicitly approve; silence is not agreement, and each item
  is an open question, not a requirement), Where my words and your
  restatements differ (the user's exact words next to the model's restatement;
  the user's words win), What I rejected (and why), Where we are (the most
  recent part in the most detail), Decisions, Not working (error messages
  copied exactly), Exact details, Next. The agreed, not-confirmed, differ and
  rejected headings are the plan handoff's, word for word (see "Running a
  plan"). Before them, replays of the older wording on three recorded chats
  lost approved text word for word, didn't list rejections as rejections and
  never marked the model's own additions (0 of 9 runs passing the summary
  scorer, `scripts/evalSummaryScoring.ts`); a first version with "What I
  agreed to" and "Your own choices" kept approved pseudo code 3 of 3 but
  marked only 2 of 6 of the model's own choices and filed an implicitly
  approved design as the model's own, so those two headings were replaced by
  the handoff's. It also asks to say what was checked and what only assumed,
  and to keep what still matters of an earlier summary, carrying its
  explicitly agreed material forward word for word and its unconfirmed items
  as still unconfirmed. Everything in the file is sent, so it holds the
  message only.
  It is read each time a compaction runs, so a change applies to the next one
  without a restart; if the file can't be read, no request is made and it counts
  as a failed try. The request itself isn't shown in the chat: the divider says
  "Session compacted", and the model's summary is the reply under it.
- **The summary has to fit (`compactReplyLimit`).** At 92% only 8% of the
  window is left for the summary reply, thinking included (15,728 tokens of a
  196,608 window). So every compaction request (inside a reply, before a
  message, and the button) carries an output limit (`maxOutput` on the
  request): the 8% left, less 1,024 tokens of room for the instruction message
  (`COMPACT_PROMPT_ROOM`), at most 16,384 (`COMPACT_REPLY_CAP`) and never under
  1,024 (`COMPACT_REPLY_FLOOR`); with no known window, 16,384. For a 196,608
  window that is 14,704, which with the prompt at 92% and the instruction room
  fills the window exactly. A limit, rather than less thinking, because both
  wires count thinking against it (Anthropic's `max_tokens` includes it;
  llama.cpp counts every token it writes), so it bounds the whole reply, and
  the request otherwise stays the same as the reply's own, so the server's
  cache is still reused. The completions wire sends it as `max_tokens` only
  when set; the messages wire only ever lowers its usual cap of 32,768. Each
  wire reports a reply stopped by the limit (`cutAtLimit`, from its own stop
  reason, "length" or "max_tokens"): inside a reply that is a failed try ("cut
  at limit"); in the chat's own compaction turn it fails with "The summary was
  cut off at its length limit, so it wasn't used." (`COMPACT_CUT_AT_LIMIT`)
  and the history start doesn't move. Known gap: when the last round's results
  push the prompt well past 92%, a limit worked out from a fixed share may not
  fit, and the try fails.
- **When.** Always, for chat replies and plan steps, whatever smart trimming
  says; there is no setting to turn it off. The line is 92% of the window
  (`COMPACT_SHARE` in `shared/harness/compact.ts`, equal to
  `WINDOW_FULL_SHARE`; the meter turns orange earlier, at 80%).
  - **Inside a reply**, between two tool rounds, when the next request would
    reach the line: the reply asks for the summary and goes on from it
    ([Compaction inside a reply](#compaction-inside-a-reply), below). This is
    where nearly all compaction happens, while the server still has the
    conversation in memory, which is when it costs least.
  - **Before a message**, when the chat's last request already reached the
    line (`mustCompactFirst`, in the server's runner
    `backend/sessions/runners.ts`), the summary is asked for first, as a turn
    of its own, and the message answered from it.
  - **Not after a reply.** The chat's old compaction once a reply ended at 60%
    of the window (`COMPACT_AT`) is gone, and the before-a-message check that
    used to wait for 100% now uses the same 92% line.
  The model's window comes from the server's model list; a model that doesn't
  report one is never compacted by itself.
- **The Compact session button** is for emergencies. It is in the context
  meter's popup and asks for the summary now, whatever the chat's size. It is
  disabled while a reply runs, with no model chosen, and when there is nothing
  new to summarize. A message sent while a compaction runs waits in the queue
  like any other and starts after it, from the new history start.
- **Also on success:** the system prompt is made again for the next reply
  (working directory, persona text), and the model's record of which files it
  has read is cleared (`forgetReads`; inside a reply through
  `Host.forgetReads`), so it reads a file again before changing it: it no
  longer remembers their contents. Nothing about the trimming cut needs
  resetting: each request works its cut out from what it sends.
  On Claude the compaction turn's replies also lose their signed thinking: it was
  signed against the conversation before the request, which is no longer sent,
  and Claude would refuse it. They are sent as their text and calls instead.
- **Retries.** Inside a reply: up to `MAX_COMPACT_TRIES` (2) tries at once
  (one only when the server has no instruction text); when all fail, the reply
  stops with the window-full failure (below). Before a message: a failed try
  shows only "Session compaction failed." when the run ends, and the message
  is sent anyway; it is tried again before the next message, up to 2 times in
  a row (`MAX_COMPACT_TRIES`, kept in memory, so a restart forgets it); a
  reply that leaves the chat under 92% starts the count again. The button
  works regardless.
- **Cost.** A summary asked for after the chat sat idle (Anthropic's cache is
  five minutes; a llama.cpp slot may have been reused) reads the whole
  conversation again: slow on a local server, and billed on Claude. That is why
  nearly all compaction happens inside a reply, between rounds, while the
  cache is warm.
- **Measuring whether it compacts too much.** Each turn's line in
  `~/.wicho/usage.jsonl` also has `contextTokens` (how big the conversation
  was at the turn's last request), `compaction: true` on a compaction turn, and
  `forgottenRereads` (tool calls in the turn that repeat one from before the
  history start, the same tool with the same arguments compared by meaning: work
  the summary didn't carry forward; it is only there once a chat has a history
  start). Settings → Usage shows token use by conversation size (under 200k, 200k
  to 400k, 400k to 600k, 600k and over) and a Compactions table by the chat's size
  when it was compacted: how many, the replies after them, the repeated calls in
  those replies, and how many were compacted again within 5 replies. Repeated
  calls often above 0 mean compacting loses work; a chat compacted again soon
  means it compacts too early or the kept part is too big. The table also says
  how much of the summary requests was read from the server's cache (cache read
  over cache read, cache written and fresh input; a healthy one reads nearly all
  of it, since the request starts exactly like the one before) and how many read
  less than half (`LOW_REUSE`, a guess), which is the sign that the summary
  request stopped starting like the one before it. Tokens only, no cost. The
  test `shared/harness/__tests__/compactCache.test.ts` guards the same thing offline: it
  checks that the summary request has the same system prompt, tools, settings and
  messages as the request before it, and then only the reply and the request for
  the summary.
  This is what the 92% in `COMPACT_SHARE` should be judged by.
- **Not configurable.** When it runs is fixed in the code, and the wording of the
  request is that file; `rules.md` is for rules you choose. Smart trimming
  (Settings → Agent) changes only how full requests get before the line, never
  whether compaction happens.

### Compaction inside a reply

A chat reply or a plan step is often one long reply of many tool rounds, so
it compacts inside itself, between rounds; this used to be "step compaction",
a plan-step choice (`stepContext` "compact", Settings → Agent → Plan step
context). That choice, its server list (`stepContextKinds.ts`) and its row are
gone: every chat reply and every plan step compacts this way, whatever smart
trimming says. The turn loop does it (`compactInReply` in
`shared/harness/agent.ts`). A side question asked while a plan runs and a
compaction's own turn don't compact inside themselves; a side question that
reaches the line stops with the window-full failure.

- **When (`nextRequestFull`, `shared/harness/compact.ts`).** After a round's
  results, before the next request, if that request would reach 92% of the
  window (`COMPACT_SHARE`):
  - **Smart trimming on:** the request will be cut, so it reaches the line
    only when, even with this reply's items cut down to the floor, it is still
    at or above it: the window-full test (`windowIsFull`, Tool result
    trimming). It needs the last request's real count; without one, a
    trimming-on reply never compacts or stops on an estimate.
  - **Smart trimming off:** the request cuts nothing, so it is the last
    request's real count (`contextTokens`) plus what the round added, scaled
    by that request's `scale`; with no real count, the whole next request
    estimated and scaled by the chat's last scale.
  No known window: never. Each later round that reaches the line compacts
  afresh, from the shorter history, so the first summary is part of the next.
- **The request.** As in the chat's own compaction: the instruction from
  `content/prompts/compaction-instructions.md`, the reply's usual system
  prompt, tools and step reports, tool calls refused with "Tools aren't
  available while you write the summary" (at most `MAX_COMPACT_ROUNDS`, 3
  requests), and the output limit (`compactReplyLimit`, above). With smart
  trimming on its requests are cut like the reply's own (the same marks);
  off, they send everything (`keepAll`). The request and the summary are saved
  as compaction messages (a step's carry its id, `planStep`). Usage gets its
  own line with round `compaction`.
- **What the reply is sent afterwards.** A plan step (`stepHistory`): the
  step's opening message, the latest of its compaction requests that got a
  summary, that summary (without any refused tool calls), a short app note
  telling the model to continue the step from the summary and not repeat work
  it says is done (`STEP_CONTINUE_NOTE`), then every message after the
  compaction. A chat reply (`chatHistory`): the same shape from the reply's
  opening message, with `CHAT_CONTINUE_NOTE`. Neither note is saved; both
  count as conversation. After a summary the next request's trimming marks are
  estimated afresh, since the last real count no longer describes it.
- **When it fails.** Each time the line is reached it is tried up to
  `MAX_COMPACT_TRIES` (2) times in a row (once only when the server has no
  instruction text). A try fails on no instruction, an instruction that can't
  be read, a failed request, a reply cut off at its output limit ("cut at
  limit") or no summary text; its messages are taken out again. When every
  try fails the next request is not sent (the server would refuse it), and the
  reply ends with the window-full failure, `windowFullError`, shown by
  `failureLine`. For a plan step:

  > This step has used the model's whole window after N tool calls, so no more
  > requests were sent. Continue picks the step up where it stopped,
  > summarizing it first if it still doesn't fit; work saved in files stays.

  The step goes back to pending with a `windowFull` stop (see
  [Continue or Rerun step](#continue-or-rerun-step)). For a chat reply the
  same line ends "Nothing was cut from the chat." and does not mention
  Continue. The saved history is never cut. There is no fallback to trimming
  one request any more: the old `compactionFallback` reply-log field is no
  longer written, and stays in the types only so `npm run why` can still read
  old saved chats; `npm run why` shows per step how many summaries it kept.
- **The history start.** The saved chat keeps every message. A plan step's
  compactions never move the chat's history start (`contextStart`); only what
  the step is sent changes. A chat reply that compacted moves the history start
  to its latest summary's request when the reply ends, even if the reply then
  failed: the summary stands, and the next reply starts from it
  (`shared/harness/runnerReply.ts`). Its usage is kept, since it is the count
  of the reply's last request, made from the summary on.
- **On the page.** The request and the summary are drawn as the one line the
  chat's own compaction gets. In a step's details it reads "Compaction in
  progress", then "Session compacted" once a later message of the step
  arrives. In a chat it reads "Compaction in progress" until the history start
  reaches it, which is when the reply ends, then "Session compacted".

## The restart manager

`npm run prod` starts a small manager, not the app directly. The manager builds
the page, starts the app as its own child process (ports 5173 and 5172), and
stays running beside it. The app never reloads when files change; it restarts
only when asked. (`npm run prod:direct` runs the app alone, as before.)

The manager listens on port 5170, on this computer only (`MANAGER_PORT`
changes it). It has two requests:

- `POST /restart` answers at once, then builds the page and restarts the app.
  It needs the manager's secret (below): without it, or with a wrong one, it
  answers 403 ("Restarts go through wicho's restart tool; ask the model in a
  chat to restart wicho."), so a bare curl is refused. While a restart is
  already pending it answers 409. If the build fails, the running app is left alone. Before the signal the
  app is asked to drain: it tells the pages a restart is pending, waits for
  every open LLM request to close on its own (no timeout), saves every run's
  last state, and then goes down. The manager waits for that with no timeout —
  an app that does not answer is waited on, never gone past, and there is no
  kill-after timer. Runs in progress are not interrupted: see
  [A restart waits](#a-restart-waits). The manager also tells the app that
  comes back when the restart began (its own environment, `WICHO_RESTART_ASKED_AT`,
  a plain number from the manager's clock): the new server's first `restart`
  event then names an ask older than its own start, which is the server's word
  that the restart is done (the event's `kind`, see [A restart waits](#a-restart-waits)).
  The manager outlives both app processes, so it is the only one that can say
  when a restart began. The whole flow, top down, is drawn under
  [A restart waits](#a-restart-waits).
- `GET /status` says whether the app is running, stopped, restarting or
  crashed, its process number, and when it last started, restarted and built.
  It needs no secret.

**The restart secret.** Each time the manager starts it makes a new random
secret and hands it only to the app it starts, in the app's environment
(`WICHO_RESTART_SECRET`, with the manager's port in `WICHO_RESTART_PORT`); a
secret already set outside the manager is dropped, never passed on. The app
reads both once at start and deletes them from its own environment
(`backend/platform/restartSecret.ts`, before the login shell is read), so no
command it runs — shell tools, git, the commit hook's check — inherits them.
`MANAGER_PORT` stays out of the app's environment as before. The caller sends
the secret in the `x-wicho-restart-secret` header; the only caller is the
restart tool.

**The restart tool (`restart_wicho`).** A model restarts wicho with this tool,
never with curl. It is a dev-only tool in the repo-only tools folder
(`dev/tools/restart.ts`, see [Extra tool sources](#extra-tool-sources)), in
the Terminal group:

- It asks you to approve each restart (restarting is your call). The approval
  shows as a command, "Restart wicho (POST http://127.0.0.1:<port>/restart)",
  like every other command approval: it asks unless the project's permissions
  rules allow it, and nothing else waves it through.
- In a plan step it is refused with an `Error:` saying a restart belongs to
  the chat; the server checks its own run list for that, not anything the
  call says. A wicho not started by the manager (dev mode, `npm run
  prod:direct`) has no secret, and the tool says so with an `Error:`. Both
  refusals come before you are asked.
- Once approved it sends `POST /restart` with the secret through the audited
  fetch. A 202 ends the reply right there (the tool's
  [ends-the-reply marker](#tools-that-end-the-reply)): the restart waits for
  running replies, so the model going on would only hold it up. A 409, a 403,
  no answer or any other status comes back as an `Error:` saying what to do;
  none ends the reply.
- Other chats' replies are not affected: they are drained as
  [A restart waits](#a-restart-waits) describes.

It never passes page or API traffic along, so the app's own check of which
devices may connect stays in charge. It refuses a request that is not from this
computer or that carries a proxy header. It does not restart the app by itself
after a crash; the status shows "crashed" until someone asks for a restart.

**Rebuild instead of restart.** The app reads the built page from `genfiles/dist`
on every request (the page file is sent with "no-cache") and loads its own code
once, when it starts. So a change only inside `frontend/` needs only
`npm run build:frontend` (the page build, without the type check) in the project
folder, then a reload of open tabs. Nothing is interrupted. While the build
runs a request can briefly be answered "not built yet", and a tab left on the old
version can fail to load its old script files; a reload fixes both. A change in
`backend/`, `shared/` (which the app imports too, `shared/harness/` included) or
the dependencies needs the full restart. When unsure, restart.

**The page is told when it runs an old build.** `GET /api/update-check` names
the build on disk — `bundle` is the built page's main script filename (the hashed
one read from the built `index.html`), or `null` when this server does not serve
the built page (the dev and preview servers serve source) or there is no build.
It also names two version labels: `version`, the label the build stamped into
the folder (`version.json`, see below), and `serverVersion`, the running
server's own label computed the same way once when the process started
(`backend/platform/serverVersion.ts`). Both are `null` when there is nothing to
say — unknown, never a guess, and never a fallback to the other. That answer is
the server's alone (AGENTS.md: the server decides). On load the
page asks the check once and compares `bundle` against the script filename it
loaded itself: when the two differ, a pinned banner sits at the top of the chat
— the same look as the restart banner, never dismissing itself — saying a new
version of the page is available and offering a Reload button. When the answer
names the arriving build's version (`version`), the banner says which one is
arriving — "A new version (20261214-a1b2c3d4) is available. Reload to use it."
— and when that version is unknown (no stamp, a mis-shaped label) it falls back
to the wording without a number. Reloading picks
up the new build and the banner is gone; a server-side change still goes
through the restart manager's `POST /restart` (see
[The restart manager](#the-restart-manager)). A dev page, no build, or an
unreachable server all mean no banner: the page never works the answer out from
anything else.
A page that stays open hears too. While the server runs, it watches the build
folder: plain, non-recursive watches on the folder and its assets subfolder
(the recursive option is unsupported on Linux, so nothing uses it — the same
watches work on Windows, macOS and Linux alike). A watch event carries no
meaning, it only says "look again": after a second of quiet the server re-reads
the folder once and compares the set of file names against the last one it told
the pages about — a build names every file by its content hash, so a changed
set is a new version; modification times are never compared (some Windows file
systems report them only coarsely). When the set moves, the server sends one
`update` event on the app-wide stream (`GET /api/events`) carrying the current
answer, and each open page re-fetches `GET /api/update-check` and lets the
fresh answer drive the same banner: nothing reloads by itself, the banner stays
until the user reloads, and the endpoint stays the only source of truth. A slow
30 s poll runs beside the watches as a safety net for environments where an OS
watch silently fails (a network drive, a folder replaced under the watcher).
The first look after startup only records the set — a build that was already
there is not news — and a folder that cannot be read announces nothing, never
an error. The check only reads: it never writes the build folder or any state.

**Every build wears its age.** A build stamps a version label into the page
bundle: `<YYYYMMDD>-<8-char-git-hash>` — the build day and the repo's HEAD,
read at stamp time (`backend/platform/buildStamp.ts`; the shape and its checks
in `shared/lib/buildVersion.ts`). The stamp is read once when the build config
loads: `vite build` stamps the built bundle, and the dev server computes the
same value at startup. The page reads it through `appVersion()`
(`frontend/lib/appVersion.ts`), which answers null when no build stamped one —
no git, no repo, or a test run. A build also writes the stamp into the build
folder as one small file beside the bundles (`version.json`, written by
`vite build` only; the dev server and test runs never write it), so the server
can name the version the page SHOULD run from the folder it serves,
independently of the running server's own version
(`readStampedVersion`, `backend/platform/buildStamp.ts`). The server reports
both labels in the update check: `version` is the folder's stamped label,
`serverVersion` is the running server's own — computed the same way once when
the process starts (`backend/platform/serverVersion.ts`, started by every
serving server, so it never changes while the process runs) — and each is
null when there is no label to give. A missing or corrupt
file reads as unknown — null, never an error, and never a fallback to another
version source. When the update check announces a new build, the page's banner
names the folder's label (above), so the person can see which build is arriving.
The settings page also names both labels at the bottom of every section
(`VersionFooter`, frontend/components/settings/VersionFooter.tsx): the version
stamped into the bundle this browser loaded ("this page", `appVersion()`) and
the running server's own (`serverVersion`, asked once with `getUpdateCheck`,
shared/api.ts) — the per-device answer, since two devices on one server can
still run different pages. Unknown on either side is drawn as "unknown", and
until the check answers nothing is drawn. The label is only a label: it says
how old a build is.
Staleness stays decided by the bundle's file-name set alone (above); an
unknown version never means stale, and nothing compares versions.

To restart from a phone, ask a chat model to do it: it calls the restart tool,
you approve, and its reply ends; the chat reconnects by itself when wicho is
back. The restart skill (`.wicho/skills/restart-server/SKILL.md`) says the
same and what to do with each `Error:` the tool gives.

### Main, worktrees and the ports

`main` is the stable branch. The dev-stable servers (manager 5170, API 5172,
page 5173) run from the project folder, which stays on `main`. Merging into
`main` does not change what is running; the user restarts the manager when
ready, and that builds the page from the files in the project folder. So that
folder is not edited directly: it changes only when a branch is merged.

Each piece of work is done in a worktree started from `main`, with its own
branch. A copy of the app from a worktree is tested on spare ports, with its
own manager, for example
`MANAGER_PORT=5160 HTTPS_PORT=5167 HTTP_PORT=5166 npm run prod`, and stopped
when done. Never stop or restart the dev-stable servers to test a change. A
test copy reads and writes the same `~/.wicho` (chats, settings, keys), so
it can touch real chats.

## The server's log

wicho's server (the one `npm run prod` or `npm run dev` starts, not the page)
writes a log to `~/.wicho/logs/server-<day>.log`, one JSON object per line,
and keeps two weeks of it. It is for finding out afterwards why a reply was cut
off or a step "couldn't be checked". The server prints where today's log is, and
the `tail -f` command that follows it, when it starts. Each line has `t` (time), `pid` and `event`:

- `server.start`, `server.listening`, `server.shutdown`, `server.force-close`,
  `server.close`, `server.error`, `process.crash`, `process.exit`: the server's own
  comings and goings. A restart that cut replies shows up as a `server.close` or
  `server.shutdown` listing the requests to model servers still open (`upstream`).
  Vite restarting its dev server writes `server.close` and a new `server.start`
  with the same `pid`. `server.shutdown`, `server.force-close` and `server.close`
  also list `runs` (the chats whose replies or plans were still going) and a
  `reason`: `restart` for a production server on its way out, `reload` for the dev
  server's modules reloading in the same process (a Ctrl-C of the dev server reads
  `reload` too; `process.exit` says how the process really ended).
- `run.abort`: a run's request was cut short on purpose, in the audit log
  (`~/.wicho/audit`). It has the `session`, the `kind` (`stopped`, `restart` or
  `taken-over`), what was `open` (`request` or `aside`), the `request` kind and the
  `step`. The kind is also saved on the chat (and the run record) so the chat says
  "You stopped this reply" and so on; the kinds are in `shared/harness/runEnd.ts`.
- `upstream.start` (only for requests that aren't GETs) and `upstream.end`: every
  request wicho forwards to a model server. `upstream.end` says how it ended in
  `outcome`: `done`; `client-closed` (whoever asked hung up: Stop, a closed tab, a
  stopped run, a shutdown); `upstream-error` (the model server's connection broke
  mid-reply: `error` and `cause` say how, and `idleMs` is how long it had been
  silent); `connect-failed` (never reached it). A `client-closed` line also has
  `endedBy`: the kind the run gave for cutting the request (`stopped`, `restart`,
  `taken-over`), or `unknown` when nothing explained the hang-up (a closed tab, a
  dropped connection). It is found through the chat named in the request, and only
  counts if it was given after the request started. It also has `ms`, `headersMs`,
  `firstByteMs`, `bytes`, and `via` (`browser`, or `server` for calls wicho
  makes itself, which is what plan runs and chat replies are). A GET that went
  fine and fast isn't logged. A Messages API reply (`/v1/messages`) also has
  `model` and `tokens`: `{ input, cacheRead, cacheWrite, output }`, read from
  the stream's own usage events, which is what a Claude request is billed for
  (see [What a Claude chat costs](#what-a-claude-chat-costs); `output` includes
  all the thinking). When Anthropic left old tool results out of the request
  (see [Tool result trimming](#tool-result-trimming)), `cleared` says how many and
  the tokens that saved: `{ toolUses, tokens }`. When a Claude reply had thinking
  blocks the connection could not classify (neither a note for you nor reasoning:
  the signature's layout, which Anthropic doesn't document, was unreadable or
  held a label never seen), `thinkingUnclassified` says how many; it is absent
  when there were none. Nothing of the reply's text, and none of a thinking
  block's words or signature, is kept. To add up a day:
  `grep '"tokens"' ~/.wicho/logs/server-<day>.log`. Both lines carry an `id`
  that names the request; a model reply's saved message holds the same one (see
  [Finding a saved reply in the log](#finding-a-saved-reply-in-the-log)).
- `plan.over_guideline`: a steps answer (`write_plan_steps`, written by its
  server-side check, which the steps turn doesn't run today, so the line is
  currently not written when a plan is made) with a step text, step summary
  or plan summary longer than its guideline (600, 80 and 200 characters). `steps`
  is how many steps the call had, `over` lists each field that went over (`step`,
  `field` as `text`, `summary` or `planSummary`, `chars`, and the guideline as
  `limit`) and `refused` is true when it was far enough over to be refused. Never
  the words. The plan itself is saved unless `refused`. To see how often it
  happens: `grep plan.over_guideline ~/.wicho/logs/server-*.log`.
- `scroll.trace`: off by default. With `SCROLL_TRACE_ON` set to true in
  `shared/scroll/scrollTrace.ts`, written by the page about 4 seconds after each send
  (the message moves to the top, `frontend/scroll/scrollRecorder.ts`); turn it on to
  track down a jump or jitter, and off again after. `frames` holds one entry per
  animation frame: the box's scroll position and sizes, `off` (where the
  message is against its place under the top bar: negative is past it),
  `wy`/`vt` (the whole page moving), the spacer and the pin's state.
  `changes` lists what in the message list changed size, appeared or went
  away (`what` is a label such as `turn:12` or `plan`, `above` says whether
  it is above the message, `dh` the height change). `marks` are the chat's
  own moves: `glide-start`, `glide-shift:<px>`, `glide-end:<px>`,
  `slide-fallback` and `pushed:<px>` (only with the browser's smooth scroll
  switched on),
  `hold:<px>` (a correction, the snap back), `restore:<px>` (the glide's
  position put back after the chat grew, before the frame is drawn),
  `release:<input>`, `toBottom`,
  `unpin`, `msgs:<source>:<before>><after>` (the message list replaced, with
  where it came from: `send`, `run-<status>`, `load`, `final`, `queue` or
  `page`) and `drawn:<messages>:<turns>` (a new list drawn, with how many
  turns are on the page). `summary` gives the furthest overshoot (`worstOff`), the biggest
  one-frame jump after arriving, and `suspects`: changes above the message
  within 120 ms before either. Numbers and labels only, never text:
  `jq -c 'select(.event=="scroll.trace") | .summary' ~/.wicho/logs/server-<day>.log`.
- `page.watch`: on while `PAGE_WATCH_ON` in `shared/state/pageWatch.ts` is true; the
  Settings page records for 4 seconds after a field gets focus and sends it
  (`POST /api/page-watch`). Made to find why a phone's Settings page jumps to
  the top when a field is tapped. `entries` are moments, `t` in ms after the
  focus, `kind` one of `focusin`, `focusout`, `scroll` (`a` = scroll position),
  `resize` (`a` = window height), `vvresize`, `vvscroll` (`a` = visible height,
  `b` = how far the visible area is moved down) and `content` (`a`, `b` = the
  page's height before and after); `what` is a label such as
  `INPUT.MuiInputBase`. `summary` says `scrollBefore`, `scrollLowest`,
  `wentToZero`, `zeroAt` and `before`, the entry just before the jump to 0.
  Numbers and labels only, never text:
  `jq -c 'select(.event=="page.watch") | .summary' ~/.wicho/logs/server-<day>.log`.
- `events.open`, `events.close`: a live-updates stream opening and closing
  (`backend/api/events.ts`), for the app-wide one and each chat's. `stream` is
  `app` (`GET /api/events`) or `session` (`GET /api/sessions/<id>/events`; the
  chat id is not logged), `conn` an id that pairs the open line with its close
  line, `device` the address and browser agent (the same as `api.request`'s
  `who`), `http` the version (`2.0` or `1.1`). The close line adds `ms`, how
  long the stream was open, and `why`: `page` (the page or network went away)
  or `shutdown` (the server was going down; streams still open when a restart
  ends the process get their line as it exits). One close line per stream.
- `network.refused`: another device turned away while the server is starting,
  before it has read whether "Let other devices connect" is on
  (`backend/platform/lan.ts`). `why` is `not-ready`, `address` the device's,
  `ms` the time since the process started. At most one line per address per
  second; `skipped` counts the refusals held back since the last one. Refusals
  after the setting is known are the setting working and aren't logged.
- `network.ready`: the setting has been read; `ms` since the process started,
  `otherDevices` whether other devices are let in. The gap between a restart's
  `server.listening` line and this one is when phones are refused.
- `page.connection`: a page's own report on its live-updates streams
  (`frontend/state/connectionLog.ts`, sent to `POST /api/page-connection`
  right after a stream opens, then every 10 s while there is something new).
  `receivedAt` is the server's clock (epoch ms) and `device` as above, so the
  page's moments can be set against the server's lines. `entries` are moments,
  oldest first: `t` the page's clock (epoch ms), `kind` one of `open`,
  `error` (the browser saw the stream drop), `closed` (the page closed it),
  `visible`, `hidden` (the tab), `online`, `offline` (the network) or `other`;
  `stream` `app` or `session`; `readyState` the browser's state of the stream
  (0 retrying, 1 open, 2 given up); `msSinceDrop` the time since the last
  `error`. At most 100 entries per report (`dropped` counts the rest); a report
  over 16 KB is refused. The labels are listed in
  `shared/state/pageConnection.ts`.

  These five hold numbers and fixed labels only (plus the browser agent, as in
  `api.request`), never page text, chat titles, ids or keys. To read a restart
  in order: `grep -hE '"event":"(events\.(open|close)|network\.(refused|ready)|page\.connection|server\.(start|listening|shutdown))"' ~/.wicho/logs/server-<day>.log`,
  or one device's drops:
  `jq -c 'select(.event=="page.connection") | .entries[] | select(.kind=="error")' ~/.wicho/logs/server-<day>.log`.
  `npm run why` puts all five in its timeline ("Finding out why a chat is in
  its state").
- `llama.watch`, `llama.down`, `llama.up`, `llama.model`: every 15 seconds the
  server asks each llama server for its models and writes a line only when
  something changed: it stopped answering, answered again (`downForMs` is how
  long it was gone), or a model's state changed (say `loaded` to `unloaded`, in
  router mode that's a model's process having stopped).

Read the log next to the llama server's own: an `upstream-error` at 21:23:10 and a
`llama.model` going `loaded` to `unloaded` at 21:23:09 say the model stopped; an
`upstream-error` with the model still `loaded` says the connection broke on its own.

Nothing secret goes in a line: no API key, header, prompt or reply, and a path is
logged without its query. `jq` reads it well:

    jq -c 'select(.event=="upstream.end" and .outcome!="done")' ~/.wicho/logs/server-*.log

### Finding a saved reply in the log

Each assistant message in a saved chat has a `replyLog` with the facts of the one
request that wrote it, so a very long or runaway reply can be traced from the
chat itself:

- `requestId`: the `id` of that request's `upstream.end` line in the server log.
  The server sends it back in a response header (`x-wicho-request`) on a
  model reply, and the chat saves it with the message.
- `stopReason`: why the reply ended, as the model's server said it (`end_turn`,
  `max_tokens`, `stop`, `length`). `max_tokens` or `length` means it was cut at
  the limit, not finished.
- `outputTokens`: the tokens the reply wrote, thinking included.
- `thinking`: `true` or `false`, whether the request asked the model to think.
  A reply cut at the limit with `thinking: true` and no thinking text shown is the
  case this exists to tell apart from one that ran on in its answer.

To join them: take the `requestId` from the message and run
`grep '"id":"<requestId>"' ~/.wicho/logs/server-*.log`. The `upstream.end` line
has the same `stopReason` and the same output `tokens`, plus the time, the bytes
and the model's name, which the message doesn't hold. Plan step replies are saved
the same way as chat replies.

Each field is left out when the connection didn't give it (a reply that came
by a way that sends no request id has none), and **chats saved before this was added have no
`replyLog` at all**, so there is nothing to join for them. The message's `stats`
and `took` are unchanged. The trajectory view makes this join itself for
messages saved before `turnMs`, to time their turns (see "The trajectory view
(the Dev tab)").

Each line of `~/.wicho/usage.jsonl` also says what kind of turn it was: `round`
is `chat` (a chat message), `planning` (the plan being written), `step` (a plan
step; a retry of a step counts as the same one) or `compaction`. `step` is the
step's place in the plan, from 1, and is only there on a `step` line. A side
question and a step check write no usage line. Lines written before this was added
have neither field.

## The audit log

Apart from the server's log, wicho keeps an audit log of what the model and
the pages did that matters afterwards: which tools ran, what asked for approval,
who or what approved it, which requests were refused. It is for answering "what
happened to my files and commands, and who allowed it".

It is in `~/.wicho/audit/audit-<day>.log` (day in UTC, folder private to you,
files readable only by you), one JSON object per line with `t` (time), `pid` and
`event`. Each file is deleted once it is more than 90 days old (`KEEP_DAYS` in
`backend/platform/audit.ts`). The check runs when the server starts and once every 24 hours,
and each deletion is itself a line (`audit.pruned`) naming the files removed.
A failure to write a line never stops a reply or a request.

### What each event means

- `tool.call`: a tool ran, or was asked to. Written by the framework around every
  tool, so a new tool or plugin is covered without adding anything. It has the
  `session`, `tool`, `persona`, `outcome` (`result`, `error`, `needs-access`,
  `needs-location`, `needs-approval`, or `refused:unknown|off|persona|bad-args`),
  `ms`, `args` (argument names and sizes, never their values), `facts` (the plain
  facts the tool says about itself: a path, a command and its folder, a host, a
  query) and `noted` (facts found while it ran: an exit code, a timeout, or
  `approvedBy`).
- `ask.raised`: a tool needed an answer and the page was asked. `ask.auto`: a
  rule in the project's permissions file answered for you (`approvedBy` is
  `permissions-rule`). `ask.dropped`: the ask ended with no answer
  because the run was stopped. All three say what was asked (the kind, the path,
  command and folder, or host and address, and the reason text, never the diff),
  with the `session`, the kind of run, the step and an `askId`.
- `ask.answered`: someone answered from a page: allow, deny, plan or the paths
  picked, with `approvedBy: "user"`, the `askId` and who sent it. `ask.refused`: an
  answer that didn't take (a second answer to the same ask, or the wrong kind of
  answer), with the reason. `autoapprove.changed` is retired: it is no longer
  written (old files still hold it), because the session-wide approve-all
  switches are gone.
- `command.run`: a saved shell command run by the "check" button, which uses no
  tool and no approval: command, folder, exit code and time. `process.start` is
  retired: it is no longer written (old files still hold it), because every
  program wicho starts now leaves an `io.exec` line instead.
- `io.exec`, `io.fetch`, `io.fs`, `io.fs.batch`: the lowest layer. Every program
  started, every network request made and every file or folder changed by the
  server goes through one wrapper in `backend/io/` and leaves one of these lines,
  with a short `why` naming the reason and, when a chat tool call or an api request
  caused it, the same `session`, `call` or `request` as that call's own line. So a
  `tool.call` can be followed to what it did:
  `jq -c 'select(.call=="<id>")' ~/.wicho/audit/audit-*.log`. `io.fs.batch`
  is a once-a-minute count for state saved very often (a session's file, the
  usage log, the settings), so those saves are counted but don't drown the log.
  **One narrow exception:** the read-only git checks behind the work-in-progress
  list (`why` is `git.status`) are not audited. Before the work event (see
  "Live updates") the page asked for that list every 15 seconds from every open
  tab, and these checks made up about 95% of all
  `io.exec` lines (185,732 of 196,686 on one day, a 61 MB file) while carrying no
  decision. The wrapper skips the line only when a call sets `quiet: true`; the
  default is always audited, and only the list's own read-only git helper sets it.
  Nothing that writes (merge, approve, discard, creating a worktree) is quiet.
  The list is worked out for each repo once, its worktrees checked up to four at a
  time, and the finished answer is shared for 5 seconds (`LIST_CACHE_MS`), so many
  tabs cost one set of git calls. Starting, approving or discarding a merge clears
  that repo's saved answer so the page's reload right after sees the change. A
  failed load is not saved. Those actions, and making or removing a worktree, now
  also send the work event, so the page reads the list when something changes and
  asks on a one-minute timer only as a backup. The same exception covers the
  per-chat worktree status (each worktree a chat created: branch, uncommitted
  files, commits not on main): about 8 read-only git commands each time the page
  asks, which it does when a chat opens, when a thread starts or ends and when a
  run stops, never on a timer. It carries no decision either, so its helper also
  sets `quiet: true`. These two helpers are the only ones that do.
- `api.request`: every request that changes something, and every request that was
  refused or failed (cross-site, unpaired device, stale save and so on): method,
  route, status, time, the reason, and who sent it (address and the start of the
  browser's name). Plain reads that worked are left out.
- `session.seen`: the first time a session shows up in the log since the server
  started, with its title, folder and parent. `session.deleted`: written just
  before a session's files are removed, with the same facts and every session
  removed with it.
- `audit.pruned`: old files were deleted, naming them.

### The schema

This is the contract for a line. It was written from what the code writes, so
when an event or field is added, add it here in the same change.

Every line has three fields that `audit()` sets itself: `t` (ISO time, UTC),
`pid` (the server process) and `event`. `t`, `pid` and `event` are reserved: a
caller's own fields come after them, so a field with one of those names would
overwrite it. Everything else is the event's own fields, listed below. `?` marks
a field that is only there sometimes.

Fields that mean the same thing in every event:

| Field | Type | Meaning |
|---|---|---|
| `session` | string | The session's id. May carry a suffix after `:` for a thread's own run. |
| `who` | `{ address, agent }` | Who sent the request: remote address, and the first 80 characters of the browser's name. `address` can be empty (see below). |
| `ms` | number | How long it took, in milliseconds. |
| `call` | string | Short id of one tool call. On its `tool.call` line and on every `io.*` line the call caused. Only there when a tool call caused the line. |
| `request` | string | Short id of one api request. On its `api.request` line and on every `io.*` line it caused. Only there when a request caused the line. |
| `why` | string | On every `io.*` line: a short constant naming the reason (`page.fetch`, `git.status`, `rules.save`). Written by the code, never from user input. |
| `askId` | string | Ties `ask.raised`, `ask.answered`, `ask.refused` and `ask.dropped` of one question together. |
| `approved` | boolean | Whether the action was allowed, on every line that records a decision. |
| `approvedBy` | string | `user`, `permissions-rule`, `worktree` or `approval` (see "Who approved it"). |
| `run`, `step` | string, string or null | The kind of run (`turn` or `plan`) and the plan step in flight. |

The "what was asked" fields come from one place (`askFacts` in
`backend/sessions/runners.ts`) and are the same in every `ask.*` line and in `ask.answered`:
`ask` (`approval`, `access` or `location`), then for an approval `approval` (the
type: `change`, `command`, `worktree`, `page`...), `reason?`, and by type: a
change has `path` and `action`; a command has `command`, `cwd` and `readOnly?`;
a worktree has `action`, `repo`, `branch` and `path`; a page has `url` and
`host`. An access question has `path` and `pathKind`; a location question has
`description`, `pathKind` and `canSetWorkingDir`. Never a diff.

| Event | Fields besides the shared ones |
|---|---|
| `tool.call` | `session`, `call?` (a short id for this call; the same id is on the `io.*` lines the call causes), `tool`, `group`, `persona`, `outcome`, `ms`, `args` (name to `string:<size>`, `array:<size>` or a type; or `raw:<size>` if the arguments weren't JSON), `facts?` (what the tool's `audit` describer returned), `approval` (`{ type, target }` of the approval the call carried, or null), `needs?` (`{ type, target }` of what it asked for), `noted` (what the tool noted while running) |
| `ask.raised` | `session`, `run`, `step`, `askId`, what was asked |
| `ask.auto` | the same, plus `approved: true`, `approvedBy: "permissions-rule"` |
| `ask.dropped` | the same, plus `approved: false`, `stopRequested` |
| `ask.answered` | `session`, `askId`, `who`, what was asked (empty if the ask was already gone), `decision` (`allow`, `deny`, `plan` or `paths`), `approved`, `paths?` (the paths picked), `approvedBy: "user"` |
| `ask.refused` | `session`, `askId`, `who`, `reason`, `attempted` |
| `autoapprove.changed` | **Retired, no longer written.** Was `session`, `kind`, `on`, `via`, `who`. Never reused. The session-wide approve-all switches are gone. |
| `command.run` | `via`, `command`, `folder`, `exit` (number or null), `ms`, `who` |
| `process.start` | **Retired, no longer written.** Was `program`, `via`. Never reused. Replaced by `io.exec`. |
| `io.exec` | `why`, `session?`, `call?`, `request?`, `program`, `argv` (each argument clipped), `exit` (number or null), `signal` (string or null), `ms`, `timedOut`, `error?` (an error code such as `ENOENT` if it didn't start). Never the environment, stdout or stderr. |
| `io.fetch` | `why`, `session?`, `call?`, `request?`, `method`, `host`, `path` (no query string), `status?` (missing if the request failed), `ms`, `error?` (an error name). Never headers, a body or a query string. |
| `io.fs` | `why`, `session?`, `call?`, `request?`, `op` (`write`, `append`, `rename`, `remove` or `mkdir`), `path`, `to?` (the new path, for a rename), `bytes?` (for a write or append), `error?` (an error code if it failed). Never the content. |
| `io.fs.batch` | `why`, `path`, `count` (writes in the minute), `bytes` (their total size). One line per path per minute and one when the server exits. No `session`, `call` or `request`, because the writes in it may come from several. A failed batched write is not counted here: it leaves an `io.fs` line with its `error`. |
| `api.request` | `request?` (a short id for this request; the same id is on the `io.*` lines it causes), `method`, `route`, `session?`, `status`, `ms`, `reason?`, `aborted?`, `who` |
| `session.seen` | `session`, `title`, `workingDir`, `parent` (each can be null) |
| `session.deleted` | the same as `session.seen`, plus `family?` (every id removed with it) |
| `audit.pruned` | `files`, `keepDays` |

Rules for anything added later. A change that breaks one of them should not pass
review:

1. A tool is logged by the framework, so it needs nothing for `tool.call`. If it
   touches files, commands or the network it adds an `audit` describer and puts
   facts such as an exit code or `approvedBy` in `noted`. Never a value that could
   be a secret or content.
2. A new way to answer a question, or to change something without a tool, needs
   its own event. Starting a program, making a network request and changing a
   file or folder are not done directly: use the wrappers in `backend/io/`
   (`exec.ts`, `fetch.ts`, `fs.ts`), which write the line. The guard test
   `backend/__tests__/auditCoverage.test.ts` fails on a raw `node:child_process`
   import, a global `fetch` or a file-changing import from `node:fs`. Only the
   files in its allowlist (the audit writer, the log writer and the lock file) are
   exempt, each with a reason, because auditing them would loop.
3. Every wrapper call takes a required `why`: a short constant written in the code
   (`page.fetch`, `git.status`, `rules.save`), the same at every call of one
   purpose, never built from user input or a path.
4. A wrapper line says what happened, never what the call carried: no environment,
   output, header, body, query string or file content. Add a field only if it is a
   plain fact.
5. State that is saved many times a minute uses the batched write in
   `backend/io/fs.ts`, which gives one `io.fs.batch` line a minute. Everything else
   is one line per change.
6. Anything that records a decision carries `approved` (boolean) and
   `approvedBy`, and a question's lines share an `askId`.
7. A line that names a session calls `noteSession(id)` first, so `session.seen`
   comes before it and the session can be traced after deletion.
8. Event names are lower case, `noun.verb` or `noun.noun`, and a name is never
   reused for something else. Fields can be added. A field is never renamed,
   removed or given a new meaning, because people read the files with `grep` and
   `jq`. A required field on an old event counts as a rename.
9. Plain facts only (a name, a size, a path, a status, a time). The "never
   written" list below applies to every event.
10. A line is written once, and writing it never throws or waits.

Known gap: `who.address` is empty on some requests that come through the built
app's front end (seen on page requests; the model's requests show 127.0.0.1).
Those lines can't say which machine sent them. Not yet traced.

### Who approved it

`approvedBy` says which way a change got the go-ahead:

- `user`: someone pressed Allow on a page (an `ask.answered` line).
- `permissions-rule`: nobody was asked; a rule in the project's permissions
  file allowed it (an `ask.auto` line).
- `worktree`: an edit inside one of the session's own worktrees, which never asks
  (in the `noted` part of the `tool.call`).
- `approval`: the edit or worktree was approved through an ask, so look for the
  `ask.*` line with the same session just before it.

### What is never written

A diff, a file's contents, a prompt, a reply, a request body, a header (beyond the
start of the browser's name), a cookie or an API key. Tools give the name and size
of an argument, not its value.

### Tracing a session that is gone

Lines carry the session's id. `session.seen` and `session.deleted` carry the title
and folder, so the id can be traced after the session file is deleted:

    grep '"session.deleted"' ~/.wicho/audit/audit-*.log
    grep '<session id>' ~/.wicho/audit/audit-*.log

### Reading it

    tail -f ~/.wicho/audit/audit-$(date -u +%F).log
    jq -c 'select(.event=="tool.call" and .tool=="run_command")' ~/.wicho/audit/audit-*.log
    jq -c 'select(.event=="ask.auto")' ~/.wicho/audit/audit-*.log
    jq -c 'select(.event=="api.request" and .status>=400)' ~/.wicho/audit/audit-*.log

## Tests and installed programs

Unit tests start no program installed on the machine (git, a shell, Chrome,
or anything else) and never build git repositories. They fake each program
and trust the fake; checks against the real programs are integration tests,
run on their own with longer limits.

- **One way to each program.** Every program starts in `backend/io/`, through
  a replaceable runner tests can swap (`set…Runner` returns the one it
  replaced, `reset…Runner` puts the real one back):
  - **git:** `runGit(cwd, args, opts)` in `backend/io/git.ts`. It starts git
    with `execFile` from `backend/io/exec.ts` (no shell), always sets
    `GIT_TERMINAL_PROMPT=0`, and takes each call's `why`, `quiet`, `timeout`,
    `maxBuffer` and extra `env` (`setGitRunner`, `resetGitRunner`).
    `backend/__tests__/gitWrapperOnly.test.ts` fails if any file outside
    `backend/io/` starts git itself.
  - **A shell:** `backend/io/shell.ts`. `runShell` streams a command (folder,
    environment, time limit, output cap, abort signal) and returns its output
    and how it ended; `startShell` starts one in the background with its
    output going to a file and returns at once, with a way to signal its
    process group and a promise of how it ended; `adoptShell` watches one
    another server started (it checks the process until it is gone, then
    reads its end file) with the same way to signal it; `execShell` runs one to the
    end like `execFile`; `readShellLoginEnv` reads the login shell's
    environment or says why it couldn't (`setShellRunner`,
    `resetShellRunner`). The terminal tool, background jobs
    (`backend/work/jobs.ts`) and the merge check use it. `backend/__tests__/shellWrapperOnly.test.ts` fails if
    any file outside `backend/io/` starts `sh`, `zsh`, `bash`, `$SHELL` or a
    variable named `shell`, or passes node's `shell: true`.
  - **Chrome:** `visitPage` in `backend/io/browser.ts` opens a page with a
    time limit, an optional final-address check and a list of scripts, and
    returns the final address, status, title and one result per script; out
    of time it throws `BrowserTimeout` (`setBrowserRunner`,
    `resetBrowserRunner`). Page inspection uses it.
    `backend/__tests__/browserWrapperOnly.test.ts` fails if any other file
    loads puppeteer.
  - **Any other program** (osascript, whisper, the build) starts through
    `execFile` or `spawn` in `backend/io/exec.ts`, which write the audit
    lines; `backend/__tests__/auditCoverage.test.ts` fails on raw exec
    elsewhere.
- **Unit tests refuse every program by default.** Before every test the unit
  project's setup file (`backend/__tests__/support/noRealPrograms.ts`) makes
  the git, shell and browser runners refuse, and sets a gate in
  `backend/io/exec.ts` (`setProgramGate`, `resetProgramGate`) that refuses any
  other program before it starts. Each refusal names what was started (the
  program and its arguments, or the URL), the folder, the `why`, the test's
  name and the fix: give the test a fake, or move it to the integration
  tests. `backend/__tests__/noRealPrograms.test.ts` and
  `backend/__tests__/noRealGit.test.ts` check each refusal and opt-in.
- **Faking a program.** Each fake records every call in `calls` and returns
  `restore`, which puts back the runner that was there before.
  - `fakeGit(handlers)` (`backend/__tests__/support/fakeGit.ts`) answers from
    the first handler whose `args` (and `cwd`, if given) match, with `stdout`
    or a `fail` shaped like node's execFile error (`code`, `stderr`, `signal`
    for a timeout).
  - `fakeShell(handlers)` (`backend/__tests__/support/fakeShell.ts`) matches a
    command by text, pattern or test (and shell and `cwd`, if given) and
    answers with output, a failure (exit code, timeout or signal), or a run
    that lasts until it is stopped; a `loginEnv` handler answers the login
    environment read.
  - `fakeBrowser(handlers)` (`backend/__tests__/support/fakeBrowser.ts`)
    matches a visit by URL and answers with the final address, status, title
    and script results, or fails with a timeout or an error. It still calls
    the visit's final-address check, so the caller's own rules run.
  - A unit test of the exec wrapper's own audit lines fakes node's starters
    with `vi.mock("node:child_process", ...)` and calls
    `useFakeChildProcess()`, which fails the test if they aren't faked.
- **Integration tests** live in `backend/__tests__/integration/`, call
  `useRealGit()`, `useRealShell()`, `useRealBrowser()` or `useRealPrograms()`
  (all of them, and any program through the gate) at the top of the file,
  and have a 30 s test and hook limit. `npm run test:integration` runs them
  (it sets `WICHO_INTEGRATION=1`, which adds the integration project in
  `vite.config.ts`); a plain `vitest run` never lists them.
  `backend/__tests__/unitTestsNoRealGit.test.ts` fails if a unit test file
  starts git itself, calls a `useReal…` opt-in, or loads node's
  `child_process` (mocking it is allowed). Keep the integration tests few:
  one real check per program behaviour the app relies on.
- **Waits are settings, not real time.** The session file lock's wait, retry
  and "is this process alive" check are swappable (`setLockSettings`,
  `resetLockSettings` in `backend/platform/fileLock.ts`), so its tests use
  short waits and made-up process ids instead of real processes and fake
  timers.
- Both projects share the temporary-home `globalSetup`.

### Running only the affected tests

`npm run test:affected` (`scripts/testAffected.ts`) is the quick run after an
edit. It runs `vitest run --since-last-run`, then always runs the guard tests
listed in `scripts/guardTests.ts`, and fails if either part failed.

- **What `--since-last-run` picks.** Vitest records, per test file, every file
  it loaded (imports, setup files, snapshots). A later run picks a test again
  when one of those files is newer than its last run or was deleted, when it
  failed last time, or when it has no record yet. The first run, or the first
  after `vitest run --clearCache`, runs everything. Records live in Vite's
  cache; a plain `vitest run` neither reads nor updates them. Docs:
  https://vitest.dev/guide/recipes/affected-tests
- **Why the guards always run.** The principle guards (`auditCoverage`,
  `noContextClear`, `harnessBoundary`, …) read source files, docs, personas
  or fixtures as text with fs. Vitest doesn't record those reads, so an edit
  that breaks a guard wouldn't pick it. They only read text and take seconds.
  `backend/__tests__/guardTestsListed.test.ts` fails if a unit test file
  reads the repo with fs and isn't in the list, or if the list names a file
  that doesn't exist.
- **Most server edits run everything.** A change to the config file or
  anything it imports runs every test, and `vite.config.ts` imports the `/api`
  plugin, which reaches most of `backend/`. The unit setup file also loads
  `backend/io/git.ts`, `shell.ts`, `browser.ts` and `exec.ts` (and what they
  import) in every test. So an edit there
  reruns all unit tests (about 20 s); edits to page code, `shared/` and
  server files outside that chain (for example `backend/why/`) pick only
  their own tests.
- **Not the full check.** The records can't see a file no test loaded or a
  file time set in the past (a checkout), and the integration tests aren't
  part of it. Run `npx tsc --noEmit -p . && npx vitest run && npm run
  test:integration` once before finishing or merging.

## Finding out why a chat is in its state

When a chat, plan or card looks wrong (a plan stopped, a button missing or
there), run `npm run why -- <chat id or title words>`, optionally with
`--at 10:48` (local time) to show only log lines within 5 minutes of that time.
It only reads; it exits 0 even when facts are missing. If several chats match
the words, it lists them and stops: run it again with one id.

It prints four sections:

- **Chat**: title, id, the chat it is a thread of (or the threads it started),
  each plan step with its status and note, how the chat was saved as ended
  (and whether it failed), and the queue.
- **Run record**: who owns the run (port, server id, process number), its
  status, and how long before now its last check-in was. "none" means the saved
  chat holds no run.
- **Timeline**: one line per event, oldest first, from the server logs and the
  audit that carry the chat id, plus the start, listening, shutdown and close
  lines of the processes involved. No arguments, prompts or reply text.
  Connection lines (`events.open`, `events.close`, `network.refused`,
  `network.ready`, `page.connection`) carry no chat id: they come from the
  processes involved, or with `--at` from every process in the window, so a
  restart reads in order. Each is one short line (stream, device address, what
  happened, durations; never the agent text), and a `page.connection` report is
  split into one line per moment, placed at the page's own clock.
- **Missing**: what the command looked for and could not find. Read it as the
  limit of the answer: "no run started/ended events in any log" means the logs
  cannot say when the run began or ended, so only the saved record and the
  server close lines can; a missing server id means the owner is known by port
  only. A fact in Missing is not guessed anywhere else in the report.

The command lives in `backend/why/`, one file per source (chat, timeline)
and one that builds the text. It starts no program. It is not recovery code: recovery never
reads the audit, so recovery code must not import it. A new source is added by
adding it to the report's list of sources.

## Servers, ports and protocols: details

Moved from `AGENTS.md` to keep it short. The rules still apply.

- **https is HTTP/2, with HTTP/1.1 as the fallback.** Vite's https server speaks
  HTTP/2 on its own. `backend/api/main.ts` uses `node:http2` `createSecureServer`
  with `allowHTTP1: true`, so a client that can't do HTTP/2 (older browsers, a
  `curl --http1.1`) still gets served. The plain http servers are HTTP/1.1 only.
- **Why both https and http.** Only https gives a page a secure context (the
  microphone needs one, and so do phones at a network address). Plain http on
  the loopback exists so `inspect_page` opens the app without a certificate
  warning. The certificate is self-signed and made at startup (`backend/platform/cert.ts`).
- **Don't assume HTTP/1.1 in server code.** An HTTP/2 request has no `Host`
  header: the address arrives as `:authority`. The cross-site check in
  `backend/api/plugin.ts` (`isCrossSite`) reads `host`, then `:authority`; without
  that fallback it refused the app's own requests over Vite's https with
  "Cross-site requests aren't allowed". HTTP/2 also forbids a `Connection`
  header, so the event stream in `backend/api/events.ts` leaves it out when
  `req.httpVersion` is `2.0`.
- **Per-connection code has to cover HTTP/2 sessions.** `guardNetwork` in
  `backend/platform/lan.ts` also watches the server's `session` event and closes the
  session, since an HTTP/2 connection's socket can be read but not closed
  directly. The timeouts in `limits()` and the shutdown in `trackConnections`
  (`backend/api/main.ts`) exist for the same reason: an HTTP/2 server has neither
  `closeAllConnections` nor its own timeout settings.
- **Ports are strict in dev.** Vite uses `strictPort`, so a busy 5175 is an
  error, not a quiet move to another port. A stuck old Vite on 5175 can accept
  connections and never answer; find it with `lsof -nP -iTCP:5175 -sTCP:LISTEN`.
- **A refused cross-site request is logged** as `api.cross-site-refused` in the
  server log (method, path, host, origin, `Sec-Fetch-Site`, referer; nothing
  else), so a false refusal can be traced.
- **Vite's warnings and errors are logged too**, as `vite.warn` and
  `vite.error` in the server log (colors stripped, first lines only, length
  capped), next to Node's `process.warning`. The terminal output is unchanged.

## The audit log: recovery and searching (from AGENTS.md)

- **The audit is write-only for the app. Recovery must never read it.** Deciding
  whether a run is live, settling a dead one, and the "files changed" list in the
  interrupted note all work from the run record in `session.json` (owner, check-in
  time, changed files) and nothing else. The audit may be pruned, is not written
  while auditing fails, and is not shared state between servers. Recovery code
  (`backend/platform/restart.ts`, `backend/sessions/runRecord.ts`, `settleStale` in `backend/sessions/runHub.ts`)
  must not import `backend/platform/audit.ts` or read `~/.wicho/audit`;
  `backend/__tests__/recoveryNeverReadsAudit.test.ts` fails if it does. If recovery
  needs a fact, put it in the run record, written in its own call apart from the
  audit line.
- **To see everything for a chat, search for its id:**
  `grep <id> ~/.wicho/audit/*.log`. Every line caused by a chat carries it
  (a thread's run id is `<chat>:<n>`, so searching the chat id finds those too).
  Lines with none are on purpose: startup, the certificate, background timers and
  anything else not caused by a chat.

## Other devices and terminal commands: original wording (from AGENTS.md)

The server has no login, and its tools run commands, so a device that isn't this
computer must be paired first (`backend/sessions/pairedSessions.ts`). The first gate is
`backend/platform/lan.ts`, which closes connections from other devices while they aren't allowed
(Settings → Pairing). The second is in
`backend/api/plugin.ts`: every request under `/api` is let in only from this
computer (loopback, no proxy header) or with a paired device's cookie. Open
without a cookie: `POST /api/pair` (a code made on the computer), and the
pending pairing's `POST /api/phone/pairing`, `GET /api/phone/pairing/status`
and `POST /api/phone/pairing/claim` (a code made by the new device itself —
safe to leave open because the scan, `POST /api/phone/pairing/scan`, needs a
paired device's cookie or this computer and only approves; the cookie goes to
the new device on claim, which needs the secret it got when it made the code,
works once, after the scan, within five minutes). A new route is behind the gate automatically; keep routes under
`/api`, and don't add one that skips `isAllowed`. Page code must run over
plain `http` at a network address (a phone's case), so don't use features that
need a secure context without a fallback: `crypto.randomUUID` (use `newId` in
`shared/lib/uuid.ts`) and `navigator.clipboard` (use `copyText` in `frontend/lib/clipboard.ts`).

- A command you hand the user for their terminal must never wait for input,
  since a tab stuck waiting leaves its Run button disabled. Put `--no-pager`
  right after `git` for `show`, `log` and `diff` (the pager holds the tab open
  at `(END)` when the output is taller than the panel), use `-m` on every commit
  (no editor opens), and avoid interactive flags (`-i`, `add -p`). Put it in the
  command itself: don't ask the user to change their git config, which should
  keep behaving as usual when they run git themselves. Commands run through a
  tool, or through wicho's `run_command`, have no terminal and never page.

## Before designing a change: original wording (from AGENTS.md)

- Read the section of `docs/guide.md` for the area first, and search the code
  by the problem ("what already shrinks what is sent?"), not only by the words
  in the request: the code may name the same thing differently (what the UI
  calls compacting, `shared/harness/toolResults.ts` calls clearing and the cut).
- Before writing or planning, name which vendors the change touches and which
  module each piece goes in. If a plan step edits shared code to handle one
  vendor's quirk, stop and fix the plan first (see the vendor principle above).
- Say in your first message what already exists and how the change fits it.
  When a rule of the same kind is there, extend it or reuse its constants
  instead of adding a second one.

## Styling and layout: original wording (from AGENTS.md)

## Styling

- **Container and text sizes are rem, or relative.** Text, icons, spinners,
  widths, heights and spacing alike, so the whole UI scales with the browser's
  font size. Use MUI's text styles (`body1`, `body2`, `caption`) and the
  theme's spacing units (one unit is 0.5rem), or `rem` / `em` / `%` where a
  value has to be written out. The page's text is `body1`; don't set a
  different size for text that sits in the chat or the plan.
- **Borders are px.** Border widths and radii stay in px so a hairline stays
  crisp and corners keep their shape at any font size. No need to ask.
- **Any other px: stop and ask Miguel first.** Say what it is and why rem
  won't do (an SVG attribute, a library prop that takes only a number); don't
  add it quietly.
- **Approved exceptions, already in the code:** the coordinates inside the
  empty-chat drawings (`transformOrigin` in px, the few-pixel wobble offsets,
  text sized inside a viewBox), which are the drawing's own units and scale
  with it; and MUI's breakpoints, which the library takes in px. A new
  drawing follows the same pattern; anything else is new, so ask.
- **Grey text: `color={GREY_TEXT}`, never `color="text.secondary"`.** MUI 9
  removed the system props (its "Upgrade to v9" guide, "System props"), so
  Typography's `color` now matches only its own names (palette names and
  `textPrimary` / `textSecondary` / `textDisabled`). A theme path such as
  `"text.secondary"` is dropped without a warning and the text keeps the
  primary color. The supported ways are Typography's own name, kept once as
  `GREY_TEXT` in the theme module (`frontend/lib/theme.ts`), or `sx={{ color:
  "text.secondary" }}` on other components. Places still written the old way
  render in the primary color until they move. Test: `greyText`.
- **Text roles: the app's text standard, defined once in the theme**
  (`frontend/lib/theme.ts`) as Typography variants. `cardMain` is a card's
  main line (body2's font and size, a `p`); `cardDetail` is its details and
  metadata (caption's size, a `p`, in the scheme's secondary grey, set in the
  theme's Typography overrides so dark mode gets its own grey); `code` is
  commands, paths and ids (a `code` element in `CODE_FONT`, the monospace
  stack, at `0.85em` of the text around it, because monospace looks larger
  and heavier at the same size; color and weight inherit, so it works inside
  either card role). Sizes are rem, `code` is em. Chat and plan text stays
  `body1`. Test: `textRoles`.
- **Draw the roles with their shared components**
  (`frontend/components/shared/TextRoles.tsx`): `CardMainLine`, `CardDetail`,
  `Code` (inside either of the others) and `CodeBlock` (code on its own lines:
  keeps line breaks, wraps long lines instead of scrolling, sized like code in
  a main line). They take content only, no `sx`, variant, color or style, so a
  card can't pick a size, font or grey; layout goes on a wrapper. All wrap
  long words (`overflowWrap: anywhere`); the two card lines take `oneLine` to
  cut with an ellipsis instead; `Code` and `CodeBlock` put a break chance
  after each `/` of a plain-text path, so paths break between folders first.
  Test: `textRoleComponents`.
- **No hand-picked fonts or sizes outside the theme and the role
  components.** A guard fails when a frontend file writes a font family, the
  word monospace in a string, or a font size (an `sx`/style key, or a size
  prop with a literal value). MUI's icon sizes (`small`, `medium`, `large`)
  and `inherit` don't count, nor do comments, reading a size, or passing a
  variable through. Allowed: the theme, the role components, and the
  empty-chat drawings (their SVG coordinates). Places from before the
  standard are on the guard's to-migrate list with their count; a count may
  only go down (lower it as you migrate, remove the file at zero), and a file
  not on the list must have none. Test: `handPickedText`.

### Text roles: which one when

| Text on a card | Draw it with | Looks like |
|---|---|---|
| What the card is about: a title, a name, a one-line summary | `CardMainLine` | body2 size (0.875rem), primary color |
| Everything else: status, times, counts, sizes, a short explanation | `CardDetail` | caption size (0.75rem), the scheme's grey |
| A command, path, branch, id or hash inside either line | `Code` | monospace at 0.85em of its line, its line's color |
| A command, output or path that needs its own lines | `CodeBlock` | monospace sized like `Code` in a main line, keeps line breaks |

- **One main line per card**; if two lines feel equally important, the second
  is a detail. Don't make a detail bold or larger to promote it.
- **Code is always `Code` or `CodeBlock`**, even a short id, so monospace keeps
  one size and one font everywhere. Inside a `CardDetail` it stays grey.
- **Rows that must stay one line tall** (lists, tabs) use `oneLine`; everything
  else wraps.
- **Not for chat or plan text.** Messages, answers and plan steps stay `body1`
  and are drawn by the chat's own components; the markdown display keeps its
  own code style for now (it is on the to-migrate list).
- **No grey on its own.** A grey line is a `CardDetail`; text outside the roles
  that must be grey uses `GREY_TEXT`, never `color="text.secondary"`.

**Migrating a card** (later work, one file at a time): replace its
`Typography variant="body2"` / `"caption"`, hand-set `fontFamily` and
`fontSize` with the role components; move margins and flex to a wrapper; then
lower that file's count on the to-migrate list in
`frontend/__tests__/handPickedText.test.ts` (remove it at zero). Old
`color="text.secondary"` lines draw in the primary color until moved, so a
migrated card may look greyer than before; that is the intended look.
Adding a role is one theme variant, one component and a line in the table
above; a card never gets its own.

## Layout and the phone keyboard

- **A screen with a message box uses the shared chat layout component**
  (`ChatLayout`), not its own boxes.
- **Size from the visible height it gives you** (`useVisibleHeight`), never
  from the full screen: no `vh`, `dvh` or media queries on screen height. The
  full screen doesn't shrink when the phone keyboard opens.
- **Never position anything by a fraction of the chat area's height.** Place
  it from the message box, using the layout's slots.
- **The layout's shared values live in one place**, in the layout component.
  Change them there; don't copy them elsewhere.

## AGENTS.md: full wording of trimmed sections

Moved from `AGENTS.md` to keep it under its size limit, copied exactly as it
was, so nothing is lost. The rules still apply. `AGENTS.md` keeps the short
form and points here by the subsection names below.

### Principles: full wording (from AGENTS.md)

Every principle after the plan-card one stays in `AGENTS.md` with its headline
and core sentence; this is the whole text as it was.

- **A plan never changes while it runs.** While a plan runs (a plan step, or
  messages answered while it runs), the model's `create_plan` call
  changes nothing in the plan. **A plan step is not given the plan tool**: its
  request has neither the `create_plan` definition nor the plan instructions
  text (the server builds a step variant of the tool context, `forSteps`).
  A stray call is refused before it runs, with an "Error:" result
  (`PLAN_RUNNING_REFUSED`) that says a running plan can't be changed, to say why
  and stop or ask the user, and that the user changes the plan in the chat. No
  proposal is saved, and no anchor, context, summary or plan change happens;
  every step keeps its id, text and status. A plan changes only when the user
  talks to the model in the chat (the model writes a new plan, the user presses
  Run), never mid-run and never by a step. A step that can't do its work says
  why and stops, or asks the user (every step's prompt says so; the recovery
  round's `ask_step_question` call makes the step waiting). Reason: one
  reworded step list once made the step matching lose the done steps and reset
  the whole plan, and the user had no idea why the plan changed. Not covered: a
  plan that is not running (a new plan is saved as usual; a change to an
  underway plan becomes a proposal the user decides, with buttons that exist
  only while the server's list has `answerProposal`,
  `backend/sessions/allowedActions.ts`: absent while a run holds the chat, when
  another server owns it, when the owner can't be read, and before the chat has
  loaded), and the user's own edits in the plan card. Enforced by
  `shared/harness/__tests__/planFrozenWhileRunning.test.ts` (the refusal and
  the frozen plan), `backend/__tests__/stepContext.test.ts` and
  `shared/harness/__tests__/runnerReply.test.ts` (a step's request has no
  `create_plan` and no text about it), `shared/harness/__tests__/plan.test.ts`
  (the stuck-step line) and `backend/__tests__/allowedActions.test.ts`.
- **A plan step is never skipped.** In the user's words: "it doesnt matter how
  a step is stopped or paused, we cant skip steps". A step counts as done only
  when it is really finished; however it ends otherwise, it is not done, and
  the run does not move to the next step. That covers a step that is stopped
  (by the user, a restart or an error), paused, blocked, asks the user a
  question, gets stuck, or ends its reply without saying it finished. Such a
  step stays not done (failed or waiting) and the run stops on it and waits;
  the next step never starts on top of it. This holds whether step checks
  (Settings) are on or off: turning the checks off removes the second look at
  a "done", never the need for one. Whether a step finished is decided, like
  every step decision, only through an answer tool's fields, never from words
  in its text. Reason: in chat 938e5d70, with step checks off, a five-step plan
  "finished" with every step marked done although no code changed: step 2
  replied "Step 2 is not done — I stopped to ask", and the run counted it done
  and went on. Enforced by `shared/harness/__tests__/noSkippedSteps.test.ts`.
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
  `frontend/__tests__/noContextClear.test.ts` ("nothing but compaction moves a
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
  `shared/connections/`. Shared code (a wire, `shared/api.ts`, the agent loop, the UI)
  asks the connector a question and uses the answer; it must not check a
  vendor's field itself, or work because another vendor leaves that field out.
  If shared code needs a vendor fact, add the question to the connector
  interface (every vendor answers, even "no") first. Decide this when
  planning. See "Vendors and wires".
- **Safety belongs to the environment, not the tools.** A sandbox, network rules
  and where secrets live stop damage whatever a tool does. A check inside a tool
  is a stand-in; when the environment takes over, the check goes. Today's
  stand-ins:
  - the path checks and access prompts in `backend/tools/disk.ts` and `backend/tools/write.ts`,
    including the `sessions/<id>/worktrees` exception;
  - the block on `settings.json`, `.keys` and the key file (`isSettingsFile`);
  - the home-folder rule in `create_worktree`, and the approval `remove_worktree` asks for;
  - the connection check in `backend/platform/lan.ts`: servers listen on every interface and
    close connections from other devices unless Settings → Pairing allows it;
  - the redirect guard in `inspect_page` (`backend/tools/inspect.ts`): a page on this
    computer that redirects to another site is not followed; the model calls again with
    the new address;
  - the project's permissions rules (`.wicho/permissions.json`; "Dangerous commands: the project's rules decide" in the guide):
    a command an ask rule covers always asks, and a deny refuses outright.
    No rules ship: what no rule covers falls to the app's default effect
    (Settings → Tools, ask unless the user chooses otherwise), and a missing or
    broken file forces ask whatever it is. Plain text
    matching; the real fix is sandboxing the stable servers.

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

### Error banners say how they end

Every error banner says how it ends: transient ones recheck and clear
themselves, others can be dismissed; the kind is set where the error is made.

- **Why.** On a phone, a banner reading just "Load failed" (the browser's raw
  network error) once stayed up until a page reload, with no hint of what had
  failed, no button and no sign that things had recovered.
- **Two kinds** (`frontend/state/chatErrors.ts`). *Transient*: a signal tells
  when things are back to normal; the banner rechecks by itself on that signal,
  removes itself on success, has a Try again button, and its text says what
  couldn't be done. *Dismissible*: not transient; the user closes it with
  Dismiss. Every entry, global or per chat, is made with a kind, and the types
  refuse one without it.
- **The kind is decided where the error is made**, never guessed from the
  message text. A request that gets no answer fails with
  `ServerUnreachableError` (`shared/api.ts`) instead of the browser's raw
  message; `loadFailure` (`frontend/state/loadFailure.ts`) turns it into a
  transient entry that names the load ("Can't reach the wicho server, so the
  chat list didn't load") and any other failure into a dismissible one. A
  transient entry names its recheck by id (`load:sessions` and the like).
- **Signals.** The tab coming back to the foreground (`visibilitychange`) and
  the browser's `online` event rerun the loads while a transient banner shows.
  A successful load removes its own banner; a failed one shows it again.
- **Drawing** (`frontend/components/chat/ErrorBanner.tsx`). The buttons go in
  the banner's actions row. An error copied from the server's run (`fromRun`)
  belongs to the server and is drawn as before, without buttons. A transient
  entry whose recheck the page doesn't know gets Dismiss, so no banner is left
  with nothing to press.
- **Left as they were:** banners derived from live state (an unreachable
  connection, a chat not loaded, a missing model, the folder notice) already
  recover by themselves; server-sent refusals keep their own wording and are
  dismissible.
- **Later:** a slow retry timer while a transient banner shows, and an audit of
  the other banners (restart notice, bundle notice, held-elsewhere line, voice
  error).
- **Guard:** `frontend/__tests__/errorBannersSayHowTheyEnd.test.ts` fails if the
  chat draws its error as a bare `<Alert>{error}</Alert>` again, or if an error
  entry can be written without a kind.

### API keys (full wording)

A saved key lives encrypted in `~/.wicho/.keys` (AES-256-GCM, `backend/platform/secrets.ts`)
and in the headers of requests to its own server, and nowhere else: not in
`settings.json` (`load()` moves older ones out), not in a response to the browser
(only `hasKey`), not in a prompt, tool result, log or `session.json`. The key that
unlocks `.keys` lives outside `~/.wicho`, in `~/.config/wicho/secret.key`
(or `LLAMA_MUI_SECRET_KEY`), so copying `~/.wicho` copies nothing usable.
Wire recordings (Settings → Dev, see "Recording model traffic") keep only
headers on their fixed allow-list (`WIRE_HEADER_ALLOW_LIST`); every other
header is dropped and counted, so a key never lands on disk there.
Code that writes session data must never be handed a key; nothing scrubs for you.

### Session files (full wording)

Two servers (dev and prod) can share `~/.wicho`. Every write of a session goes
through `lockSession` in `backend/sessions/sessionFile.ts`, which holds
`~/.wicho/locks/session-<id>.lock` while it reads and writes
`session.json`. Don't write session files any other way. If you find a lock file
there, another process is updating that session: don't edit its `session.json`
by hand or with a script; wait a few seconds and look again. A lock clears
itself when its process is gone or after 30 seconds, so one still there after
a minute is a stuck process: tell Miguel, and don't delete it yourself.

### Other devices (full wording)

The server has no login and its tools run commands, so another device must be
paired first (`backend/sessions/pairedSessions.ts`). Gate one: `backend/platform/lan.ts` closes
connections from other devices unless Settings → Pairing allows them.
Gate two:
`backend/api/plugin.ts` lets a request under `/api` in only from this computer
(loopback, no proxy header) or with a paired device's cookie. Open without a
cookie: `POST /api/pair` (a code made on the computer) and the pending
pairing's `POST /api/phone/pairing`, `GET /api/phone/pairing/status` and
`POST /api/phone/pairing/claim` (a code made by the new device itself). The
scan, `POST /api/phone/pairing/scan`, is not open — it needs a paired device's
cookie or this computer — and it only approves; it sets no cookie. The new
device then claims its cookie with the secret it got when it made the code
(only its hash is kept): once, after the scan, within five minutes. Keep routes under
`/api` and never skip `isAllowed`.
Page code runs over plain `http` at a network address, so use no secure-context
feature without a fallback: `newId` (`shared/lib/uuid.ts`) not `crypto.randomUUID`,
`copyText` (`frontend/lib/clipboard.ts`) not `navigator.clipboard`.

### Servers, ports and protocols (full wording)

There are two ways to run the app, and each listens twice: https on every
interface, and plain http on this computer only.

| Run with | Server | https (all interfaces) | plain http (this computer only) |
|---|---|---|---|
| `npm run dev` | Vite (`vite.config.ts`, `/api` comes from `backend/api/plugin.ts`) | 5175 (`HTTPS_PORT`) | 5174 (`HTTP_PORT`) |
| `npm run prod` | Node (`backend/api/main.ts`, serves `genfiles/dist`) | 5173 (`HTTPS_PORT`) | 5172 (`HTTP_PORT`) |
| restart manager (`backend/manager/`, started by `npm run prod`) | none | none | 5170 (`MANAGER_PORT`) |

5172 and 5173 are called dev-stable: no auto reload, restarted only by
`POST /restart` on the manager. The manager never proxies traffic.
Never stop or restart the dev-stable servers (5170-5173) to test a change: run
a copy from a worktree on spare ports (for example `MANAGER_PORT=5160
HTTPS_PORT=5167 HTTP_PORT=5166 npm run prod`) and stop it when done.

- **https is HTTP/2, with HTTP/1.1 as the fallback** (`backend/api/main.ts` uses
  `createSecureServer` with `allowHTTP1: true`; Vite does HTTP/2 itself). Plain
  http is HTTP/1.1 only. Only https gives a page a secure context (microphone,
  phones); plain http on the loopback lets `inspect_page` skip the self-signed
  certificate warning (`backend/platform/cert.ts`).
- **Don't assume HTTP/1.1 in server code.** An HTTP/2 request has no `Host`
  header (the address is `:authority`; `isCrossSite` in `backend/api/plugin.ts`
  reads both) and may not carry a `Connection` header (`backend/api/events.ts`
  leaves it out when `req.httpVersion` is `2.0`). Per-connection code must
  cover HTTP/2 sessions too (`guardNetwork`, `limits()`, `trackConnections`):
  an HTTP/2 socket can't be closed directly and the server has no
  `closeAllConnections`.
- **Strict dev ports and what the server log records:** `docs/guide.md`,
  "Servers, ports and protocols: details".
- **Check both protocols after a server change:**
  `curl -sk --http2 https://localhost:<port>/` and `--http1.1`, and plain
  `curl http://127.0.0.1:<port>/`, each should answer 200.

### Styling (full wording)

- **A look that already exists is drawn with the shared component, never
  re-drawn.** A settings option (a name, a description and a control such as a
  switch or a picker) is `SettingsOption` (`frontend/components/shared/SettingsOption.tsx`); a screen
  with a message box is `ChatLayout`; and so on. Re-drawing one — or restyling
  a control to fix how it sits in its row — breaks the app's consistent look
  and feel, so a layout problem is fixed in the shared component or the row,
  never by changing the control itself (its size, border or text style).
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
- **Card text uses the text roles, never a hand-picked font or size.** A
  card's main line, its grey details and code are drawn with the shared role
  components (`frontend/components/shared/TextRoles.tsx`), which take content
  only. Grey outside them is `GREY_TEXT`, never `color="text.secondary"`
  (ignored by MUI 9). New hand-set fonts or sizes fail `handPickedText`; old
  ones sit on its to-migrate list. Which role when, and how to migrate: "Text
  roles: which one when" in the Styling section above.

### Layout and the phone keyboard (full wording)

- **A screen with a message box uses the shared `ChatLayout`**, not its own boxes.
- **Size from the visible height it gives you** (`useVisibleHeight`): no `vh`,
  `dvh` or screen-height media queries (the full screen doesn't shrink when the
  phone keyboard opens).
- **Never position anything by a fraction of the chat area's height**; place it
  from the message box, using the layout's slots.
- **The layout's shared values live in the layout component only.**

### The audit log (full wording)

- **Tools are logged by the framework** (`backend/tools/tools.ts` wraps every tool), so
  don't add a log line to a tool. A new tool that touches files, commands or the
  network should add an `audit` describer (plain facts: a path, a command, a host;
  never a diff, contents, a prompt or a key).
- **`backend/io/` is the only place for raw exec, fetch and file writes.** To start
  a program, make a network request or change a file or folder, use the wrappers
  there (`exec.ts`, `fetch.ts`, `fs.ts`) and give every call a short constant
  `why`. They write the audit line; never log what the call carried. The guard
  test `backend/__tests__/auditCoverage.test.ts` fails on a raw
  `node:child_process` import, a global `fetch` or a file-changing `node:fs`
  import outside `backend/io/` and its short reasoned allowlist (the audit and log
  writers and the lock file). `docs/guide.md`, "The audit log".
- **The audit is write-only for the app. Recovery must never read it.** Deciding
  whether a run is live, settling a dead one, and the "files changed" list in the
  interrupted note all work from the run record in `session.json` (owner, check-in
  time, changed files) and nothing else. The audit may be pruned, is not written
  while auditing fails, and is not shared state between servers. Recovery code
  (`backend/platform/restart.ts`, `backend/sessions/runRecord.ts`, `settleStale` in `backend/sessions/runHub.ts`)
  must not import `backend/platform/audit.ts` or read `~/.wicho/audit`;
  `backend/__tests__/recoveryNeverReadsAudit.test.ts` fails if it does. If recovery
  needs a fact, put it in the run record, written in its own call apart from the
  audit line.
- **To see everything for a chat, search for its id:**
  `grep <id> ~/.wicho/audit/*.log` (a thread's run id is `<chat>:<n>`, so
  it matches too).

### Vendors and wires (full wording)

- **A vendor connector picks a wire.** The modules in `shared/connections/` (one per
  vendor) hold what is vendor-specific: settings, validation, headers, retry
  count, how an error body is read. Each one says which wire to use for an API.
- **A wire builds the request and reads the stream.** The wire modules in
  `shared/connections/wires/` (Messages, Completions) turn a chat into a request
  and the stream into common events: text, thinking, call, usage, error, stop.
  Each wire also has a pure line reader the server log uses, so the page and the
  server read a stream the same way. The log never holds reply text.
- **Deciding what a piece of the stream means is vendor-specific too.** Claude's
  thinking blocks, signatures and progress notes are read by Claude's connector;
  the shared Messages wire collects a block and asks the connector what it is.
  The same goes for the server log's line readers.
- **`shared/api.ts` is the page's shared client**, not a vendor's: calls to the
  server and the shared types. It prepares a chat's request and hands it to the
  connector's wire; it holds no vendor-specific logic.
- **To add a vendor, write one connector module** and register it in the
  connection index; reuse an existing wire if the vendor speaks that protocol.
  Keep this code pure (no React, no I/O beyond the stream).

### Before designing a change (full wording)

- **Asked why a chat, plan or card looks as it does? Run `npm run why -- <chat id or words> [--at HH:MM]` first**, before reading logs by hand; read its Missing section for what it couldn't find (`docs/guide.md`, "Finding out why a chat is in its state").
- Read the section of `docs/guide.md` for the area first, and search the code
  by the problem ("what already shrinks what is sent?"), not only by the words
  in the request: the code may name the same thing differently (what the UI
  calls compacting, `shared/harness/toolResults.ts` calls clearing and the cut).
- Before writing or planning, name which vendors the change touches and which
  module each piece goes in. If a plan step edits shared code to handle one
  vendor's quirk, stop and fix the plan first (see the vendor principle above).
- Say in your first message what already exists and how the change fits it;
  extend a rule of the same kind instead of adding a second one.

### Working here (full wording)

- **Change code in a worktree, not in the main folder.** `main` is stable and
  its folder is what dev-stable builds from (a restart builds whatever files
  are there), so don't edit or commit there. Call `create_worktree` with base
  `main`, work and test in it (on spare ports), and merge into `main` only when
  the checks pass and the user asks.
- **Squash when merging into `main`; never a merge commit.** Put a worktree
  branch into `main` as one squashed commit (`git merge --squash <branch>`,
  then one commit with the branch's work described), so `main`'s history stays
  linear: one commit per change, no merge commits.
- Check with `npx tsc --noEmit -p . && npx vitest run && npm run test:integration`.
- **After each edit, run `npm run test:affected`**: the unit tests whose files
  changed since they last ran, plus the guard tests that read files as text
  (listed in `scripts/guardTests.ts`; `guardTestsListed` fails if one is
  missing). Run the full check above once before finishing or merging
  ("Running only the affected tests").
- **A git hook keeps `main` green.** The repo's tracked hooks (`.githooks/`)
  run `npm run check` (the full check above: type check, unit tests, integration
  tests) before a commit **on `main`** (other branches commit freely) and before
  any push. A failing check refuses the commit or push and prints what failed.
  `npm run hooks:install` points this repo's `core.hooksPath` at `.githooks`; it
  also runs on every `npm install` (`prepare`) and never fails outside a git
  repo. Git's own `--no-verify` is the only way past it, and that is the user's
  call: a model must never use it. Why it exists: a commit landed on `main` with
  failing tests and a failing type check because nothing enforced them.
  Tests: `backend/__tests__/checkScript.test.ts`, `backend/__tests__/gitHooks.test.ts`,
  `backend/__tests__/integration/gitHooks.test.ts`.
- **The open chat's data lives only in the session store** (`frontend/state/sessionStore.ts`):
  draw from its subscription, read `store.get()` in code that runs across waits,
  change it with `store.update`. Don't keep a second copy in a ref
  (`frontend/__tests__/noSessionRefs.test.ts`; `docs/guide.md`, "How the page holds the open chat").
- Tests never touch the real `~/.wicho`: the test runner starts every run in a
  temporary home (`backend/__tests__/support/globalSetup.ts` sets `HOME` and
  `USERPROFILE` to a temp folder, which every worker inherits). Before and after
  the run it compares size, modified time and inode of the real
  `~/.wicho/settings.json`, `~/.wicho/.keys` and `~/.config/wicho/secret.key`
  (stat only, never reading them) and fails the run, naming the file, if one was
  created, changed or deleted. A new test needs no special setup but must not be
  written to bypass it (see `backend/__tests__/integration/worktree.test.ts` for the older
  per-test way, which still works).
- Don't open `~/.wicho/.keys` or `~/.config/wicho/secret.key`; they hold the API keys.
  Leave `settings.json` alone too: older versions kept the keys in it.
- Where data lives: `~/.wicho/settings.json` (and `.keys`), and for each session
  `~/.wicho/sessions/<id>/session.json` with its `worktrees/` beside it. The server's log is `~/.wicho/logs/server-<day>.log`
  (`backend/platform/log.ts`; `docs/guide.md`, "The server's log"): never put a key, header, prompt
  or reply in a line.
- Git commands that write (`commit`, `branch`, `reset`) are the user's to run in
  some setups; give the command as one line.
- A command you hand the user for their terminal must never wait for input:
  `--no-pager` right after `git` for `show`, `log` and `diff`, `-m` on every
  commit, no interactive flags (`-i`, `add -p`), and don't ask them to change
  their git config. Commands run through a tool have no terminal and never page.
