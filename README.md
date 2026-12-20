# wicho

A chat app for your own llama.cpp server that does the legwork on code changes.
Describe what you want; wicho reads your code, writes the plan, and works
through it step by step, so you review instead of doing it yourself.

## What you get

- **Chat with your models.** Replies stream in and you can stop them. Markdown
  and code blocks render properly, and a context meter shows how much room is
  left. It works with llama.cpp servers and with Anthropic's API.
- **Manage models from the page.** Load and unload them, delete the ones you
  don't use, and search Hugging Face for GGUF files to download to your server.
- **Give the model hands.** It can browse and search your files, edit them (you
  approve each change as a diff), run commands (you approve each one), and
  look things up on the web.
- **Plan first.** wicho reads your code and writes the plan
  before it touches anything. You review it, adjust any step, and set it
  running. It works through the steps one at a time and checks each, so you step
  in to review and redirect, not to do the work. Rerun any step.
- **Verified answers.** A verification checks each chat reply against your
  question and what was read, and asks the model for one correction when it
  finds a problem (Settings → Agent → Verification loop).
- **Skills.** A skill is a folder with a `SKILL.md`, and the model opens it when a
  task matches. Skills are read from your own folder (`~/.wicho/skills`) and from
  a `.wicho` folder inside the project a chat works in (its skills in
  `.wicho/skills`, the same shape as your own folder), so a chat working in
  that project can use its skills; your own folder wins a duplicate name. The
  guide has the full details.
- **Work on a branch, not your checkout.** Ask for a git worktree and the model
  works on its own copy, so your repo stays as you left it.
- **Sessions that stay put.** Every session is saved, named for you, and
  reopens where you left off.

## Try it

```sh
npm install
npm run prod    # builds the app and serves it: https://localhost:5173
```

The same server also answers plain http on 5172, on this computer only. Use
https (5173) when you want the microphone, which a browser gives only to secure
pages, and a phone needs it too (turn on "Let other devices connect" in Settings
→ Phone; 5172 always stays on this computer). Plain http has no
certificate warning to click through, which is what lets the model open the page
itself with `inspect_page`. `HTTPS_PORT` and `HTTP_PORT` change the ports.
Changing the code? `npm run dev` runs Vite as the same pair: http://localhost:5174
(this computer only) and https://localhost:5175. There are two apps because Vite
restarts the API whenever a server file changes, which cuts off replies that are
streaming; the built app on 5172 and 5173 isn't touched by edits to the source.

Then open Settings (the gear icon) → Connectors and add your server.

## Token usage

Every finished chat turn adds one line (time, chat, provider, model, input,
output and cache tokens) to `~/.wicho/usage.jsonl`. The usage view shows
totals for the chat, today, each provider and each day. Each open chat also
has a usage button showing its token count; click it for details.

### Where the numbers come from

The counts are the ones the model server itself reports at the end of each
reply. Nothing is estimated or counted by the app.

- **llama.cpp servers:** the timing block on the last chunk of the stream.
  Fresh prompt tokens are input, generated tokens are output, and tokens the
  server reused from its cache are cache reads.
- **OpenAI-style servers:** the usage block of the reply. Cached prompt tokens
  are taken out of input and counted as cache reads, so input always means
  fresh tokens.
- **Anthropic-style servers:** the usage fields of the streamed reply: input,
  output, cache read and cache write.

A reply that calls tools makes several requests; their counts are added up into
one line for the turn, and a stopped or failed reply still logs what it used.
The provider is the name of the connector the chat used. A server that reports
no counts adds no line, so its use shows as zero.

A line also says what leaving old tool results out did (see "Tool result
trimming" in the guide): `clearedResults` and `clearedTokens`, summed over the
turn's requests, and `rereads`, the tool calls that asked again for a result
that had been left out. `thinkingReads` counts the calls that read back
thinking the same cut left out. On Anthropic the cleared counts are its own; on
llama.cpp `clearedTokens` is estimated from the results' length, the one
number here the app works out itself. The context percentage under
the message box is separate: it shows the size of the latest request, not a
running total.

To get a warning, set a daily token limit (0 or unset means off). There is no
settings field for it yet; send it to the running server:

```
curl -X PUT localhost:5173/api/usage/limit \
  -H 'content-type: application/json' -d '{"dailyTokenLimit": 500000}'
```

A warning shows at 80% of the limit and a stronger notice at 100%. Sending is
never blocked.

## How a plan runs, and the words for its parts

The guide's words ("Words used here" in [the guide](docs/guide.md)) nest like
this:

```
PLAN ⊃ STEP ⊃ TURN(s) ⊃ REPLY ⊃ ROUND(s) ⊃ TOOL CALL(s)
            + check command, check (both after a turn)
```

- **Tool call**: one action, such as reading a file, running a command or
  editing a file.
- **Round**: one trip to the model. It answers, or asks for tool calls and
  gets their results.
- **Reply**: the model's side of a turn, from its first round to its final
  answer.
- **Turn**: a message, the tool runs and the reply. A chat turn starts with
  your message; a step's turn starts with the plan runner's message.
- **Step**: one or more turns. It passes in one turn when the check agrees;
  a fix after the check command, a retry and each recovery are more turns of
  the same step.

A plan from start to finish:

```
PLAN  (a card in the chat: a list of steps, plus an optional context)
 │
 │  you press Run
 ▼
THREAD  (a nested session: same working folder and model; it gets the request
 │       that led to the plan, the plan context and the plan, not the rest of
 │       the chat)
 │
 ├── STEP 1 ✓
 ├── STEP 2  ◄── running now, zoomed in below
 ├── STEP 3  pending
 └── STEP 4  pending


STEP 2, from start to finish
═══════════════════════════════════════════════════════════════════════════

┌─ TURN (the step's turn) ──────────────────────────────────────────────┐
│                                                                       │
│  MESSAGE from the plan runner: "Do step 2 of 4: …"                    │
│  fresh context: the step, the plan, the request, files earlier steps  │
│  changed (not earlier steps' turns)                                   │
│                                                                       │
│  ┌─ REPLY (model's side of the turn) ─────────────────────────────┐   │
│  │                                                                │   │
│  │  ROUND 1  (one trip to the model)                              │   │
│  │    model writes some text, asks for tools                      │   │
│  │      ├─ TOOL CALL  read_file  → result                         │   │
│  │      └─ TOOL CALL  grep       → result                         │   │
│  │                                                                │   │
│  │  ROUND 2                                                       │   │
│  │      └─ TOOL CALL  edit_file  → result (you approved the diff) │   │
│  │                                                                │   │
│  │  ROUND 3                                                       │   │
│  │      └─ TOOL CALL  run_command → result                        │   │
│  │                                                                │   │
│  │  ROUND 4                                                       │   │
│  │    model answers with no tool calls → the reply ends           │   │
│  │                                                                │   │
│  │  (watching every round: the same failure again, nothing new,   │   │
│  │   re-reads, same call → a note, then a check-in; never a stop) │   │
│  └────────────────────────────────────────────────────────────────┘   │
└───────────────────────────────────────────────────────────────────────┘
                                │
                                ▼
┌─ CHECK COMMAND (only if the plan changed files and the folder has one) ┐
│  e.g. npx tsc --noEmit -p .   runs without asking; a fact               │
│   fails → one more TURN to fix it from the output → runs again          │
│           still fails → step ✗, plan stops                              │
│   passes → on                                                           │
└───────────────────────────────┬────────────────────────────────────────┘
                                ▼
┌─ CHECK (a separate conversation with the model, read-only tools) ──────┐
│  sees: the step, the diffs, the reply, every file the plan wrote,      │
│        what the step's tool calls printed (shortened)                  │
│  up to 8 rounds of reads, then calls report_step_check (alone);        │
│  no call after one reminder counts as not done                         │
└──────────────┬─────────────────────────────────┬───────────────────────┘
               │ done                            │ not done
               ▼                                 ▼
          STEP 2 ✓              ┌─ RETRY: another TURN ─────────────────┐
          on to step 3          │ message: "The check says step 2…"     │
                                │ model reads, quotes lines, then calls │
                                │ report_step_verdict (alone)           │
                                └──┬───────────────┬───────────────┬────┘
                                   │               │               │
                    check right /  │  check wrong, │  check wrong, │
                    no verdict     │  quotes found │  no evidence  │
                                   ▼  in its reads ▼               ▼
                   it fixes; check    step  ?          step ✗
                   command + check    plan stops       plan stops
                   run again          for you (mark
                        │             done or rerun)
                        │ still not done
                        ▼
                ┌─ RECOVERY: up to 2 more TURNS ────────────────────┐
                │ message gives the check's note + last ~3,000      │
                │ chars of output; check command + check after each │
                └──┬───────────────┬──────────────────┬─────────────┘
                   │ fixed         │ asks (tool call) │ used up
                   ▼               ▼                  ▼
              step ✓          ask_step_question   step ✗, its note:
                              → step waiting      what's missing +
                              (you answer →       the check's reason;
                               step reruns)       plan stops

Overrule: on any ✗ or ?, you can press "The check is wrong: mark it done".
```

A chat turn is only the inner TURN box: your message and one reply, with its
rounds and tool calls. Nothing runs after it.

Two places where older wording overlaps: the guide's "recovery rounds" are
extra turns of the step, not rounds; and the check's "8 rounds of reads" are
rounds of the check's own conversation, not of the step's reply.

## More

- [The full guide](docs/guide.md): every feature, how plans work, and what the
  model is told.
- [A regular chat, from the inside](docs/chat.md): rounds, thinking, tool
  calls, steps and the live line, with diagrams and a real example.
- [The verification loop](docs/verification-loop.md): how each chat reply is
  verified and corrected, what it costs, and exactly what reaches the model's
  context.
- [Project permissions](docs/permissions.md): the `.wicho/permissions.json`
  file — allow, ask and deny rules for a project's commands and files, the app
  default for what no rule covers, and samples.
- Changing the code? Read [AGENTS.md](AGENTS.md) first.

MIT licensed.
