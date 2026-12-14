# A regular chat, from the inside

This document explains what happens in a **regular chat**: you send a message,
the model replies, maybe thinks and calls tools along the way, and the page
draws it. It covers what is sent, what comes back, and what the screen shows
while the reply runs and after it ends, with diagrams and a real example.

It does not cover plans. A plan step's turns are drawn under the step on the
plan card; see [docs/guide.md, "How plans work"](guide.md#how-plans-work).

**About quotes.** Text in quotes or in a code span below, presented as
something the screen shows, is the exact text the app draws, checked in the
code (or seen in a live run, which is then said). Where a part of it changes
(a number, a file name), that part is written as `<N>` or `<title>` and the
rest is exact.

## Words used here

```
 You                                     the page                     the model server
  │  message                              │                              │
  ├──────────────────────────────────────►│  round 1: request ──────────►│
  │                                       │◄──────── streamed response ──┤
  │                                       │  (tools run here)            │
  │                                       │  round 2: request ──────────►│
  │                                       │◄──────── streamed response ──┤
  │                                       │  ...                         │
  │◄─────────────── one reply ────────────┤  (last round: no tool calls) │
```

### Chat

One conversation: your messages and the model's replies, in order, with its
own connection, model and working folder (see AGENTS.md, "The session
environment"). It is saved on the server; the page draws it.

### Message

What you type and send. It shows as a card on the right. Hovering it shows
small buttons along its top edge: "Copy", the edit button, and "Show raw text"
(or "Show formatted"). A long message folds, with "Show all" (or "Show less")
under it.

### Reply

Everything the model does in answer to one message, drawn as one card on the
left: its texts, its steps blocks, the live line while it runs, the note boxes
and the footer once it ends. A reply is made of one or more **rounds**.

### Round

One request to the model server and the one streamed response to it. In the
captures we have (see the example later in this document), a response holds,
in this order, any of:

```
 ┌──────────── one round's response ─────────────┐
 │ thinking     (may be missing)                  │
 │ text         (may be missing)                  │
 │ tool calls   (may be missing; arrive last)     │
 └────────────────────────────────────────────────┘
```

If the response has tool calls, the app runs them, adds their results to the
chat, and starts the next round. A round with **no tool calls** is the last
one: the reply ends there (unless the answer check asks for a correction, see
below).

The tool calls of a round arrive only when its stream ends. So while text is
streaming, the page cannot yet know whether it is the answer or a short note
before tool calls.

### Thinking

What the model writes for itself before its text. Claude sends a summary of
its thinking; a llama model sends its raw thinking. The page shows both the
same way: while the round streams, only on the live line; once the round's
stream ends, as a closed **Reasoning row**. Thinking is never drawn as chat
text.

### Reasoning row

One round's thinking, folded into one row inside a steps block. Closed, it
shows the word "Reasoning" and, at the right, how long the thinking took
(for example `4.2s`, `12s` or `1m 05s`). Hovering the time shows
"Thought for `<time>`, ≈`<N>` tokens" (the token part only when known).
Opened, the thinking text sits in a box 7.5rem tall that scrolls inside
itself, so opening it never makes the chat taller than that. A reload closes
it again.

### Tool call

The model asking the app to do one thing: read a file, run a command, search.
Each call that is shown is one row in a steps block. Its title is the tool's
name and what it works on, in a monospace font, for example
`read_file README.md` (for a search, the pattern in quotes and where:
`grep "<pattern>" in <path>`; for a command, the command; for a web page, its
URL). In front of the title: a small spinner while the call runs, then a
wrench icon (red if the result starts with "Error:"). At the right, the time it
ran; hovering it shows "Ran in `<time>`; the result added ≈`<N>` tokens to the
context". Opened, the row shows the result, or while it runs
"Running with `<arguments>`…", or, if the reply stopped first,
"Didn't finish: the reply stopped before this call returned. It was called
with `<arguments>`."

The two note tools (an idea, something left for you) are not steps: they show
as boxes under the finished reply, titled "Idea" and "Your action".

### Steps block

One folded line that holds the Reasoning rows and tool-call rows of one or
more rounds. Closed, it reads "`<N>` steps · `<time>`", or "1 step · `<time>`"
for one. `<N>` counts every Reasoning row plus every shown tool call. The time
is what those rounds' thinking and tool runs took added up; with no time
known, the line is just "`<N>` steps". Opened, it lists the rows in order.

Where a block sits:

```
 round has tool calls      its text, then its steps block under it
 round has no tool calls   its steps block (only Reasoning) above its text
```

Only text starts a new block. A round with no text of its own, coming after a
round that called tools, joins the previous round's block instead of drawing
its own, so two blocks never sit one under the other with nothing between
them. A block is drawn only once its round's stream has ended, and then
stays.

Steps blocks are drawn only with **Show steps** on (Settings → Chat, off
until you turn it on, saved per browser).

### Live line (the line at the bottom)

While a reply runs, its last line is a status line: a small spinner, a short
italic text, a down arrow and the time since the reply started (`42s`,
`1m 05s`). It goes away when the reply ends. It says what is happening now,
never something already drawn above it:

| When | The line says |
|---|---|
| a round has started, no thinking yet | "Thinking…" |
| the model is thinking | the latest non-empty line of this round's thinking (`*` and `#` marks at its start and `*` marks at its end removed) |
| the model is writing text | "Model is replying…" |
| a tool call is running, Show steps on | "Running `<title>`" (the call's title, as on its row) |
| a tool call is running, Show steps off | "Working…" |
| the answer check is running | "Verifying response…" |

While text streams, the time is followed by the speed:
"`<time>` · `<N>` tps (client)". Tapping the line opens it to show its whole
text (a long one is cut with "…" when closed) in a box 7.5rem tall that
scrolls; it never shows anything but its own text.

When the reply's start time isn't known yet, three animated dots wait in its
place until the first text arrives (with Show steps on, also until the first
thinking or tool call).

### Answer check

With "Verify chat answers" on (Settings → Agent, "Verification loop"), when a
chat reply ends with text and no tool calls, one more request asks a model to
review that reply. Meanwhile the live line says "Verifying response…". If the
check asks for a fix, the reply stays where it streamed, a quiet line under it
says "Verification: `<what it found>`" (or "Verification asked for a
correction"), and the model writes a corrected reply after it. At most one
correction per reply. A finished reply also has a "Verify" button (shown on
hover) that runs the check by hand; it reads "Verifying" while it runs.

### Footer

Once a reply ends, a small line at its bottom right shows its total time and
speed: "`<time>` · `<N>` tps (client) · `<N>` tps (server)" (each speed only
when known). With "Show model name" on (Settings → Chat), the model's name
comes first: "`<model>` · `<time>` · …". Beside it, a code icon switches the
reply between formatted and raw text. Hovering the reply shows "Copy",
"Reply" and "Verify" along its top edge.

### Where the words come from

For anyone changing the page: each quoted text above lives in one place.

| Text | Where |
|---|---|
| "Thinking…", "Model is replying…", "Working…", "Verifying response…", "Running `<title>`" | `frontend/state/liveLine.ts` |
| live line look, tap to open, 7.5rem box | `frontend/components/chat/LiveLineRow.tsx`, `frontend/lib/fold.ts` |
| live line time and "tps (client)" | `frontend/components/chat/Elapsed.tsx` |
| "Reasoning" | `frontend/components/chat/ReasoningRow.tsx` |
| "`<N>` steps · `<time>`", "Thought for …", tool row texts, footer | `frontend/components/chat/Chat.tsx` |
| step count | `frontend/state/stepSummary.ts` |
| which rounds share a block | `frontend/state/stepGroups.ts` |
| tool call title | `frontend/lib/toolCallTitle.ts` |
| time format (`4.2s`, `12s`, `1m 05s`) | `formatSeconds` in `frontend/lib/stepFormat.ts` |
| "Verification: …" | `frontend/components/chat/VerificationLine.tsx` |
| "Idea", "Your action" | `shared/harness/replyNoteKinds.ts` |
| "Show steps" | `frontend/components/settings/ChatSection.tsx` |

## One reply, round by round

A reply is a loop. Each turn of the loop is one round: the app sends the whole
chat so far, the model streams back one response, and if that response asks
for tools, the app runs them and goes round again.

```
 your message
      │
      ▼
 ┌─ round ───────────────────────────────────────────────────────────┐
 │  request:  system prompt + tools + the chat so far                │
 │            (your message, earlier texts, tool calls and results;  │
 │             earlier thinking is not in it)                        │
 │                                                                   │
 │  response, streamed, in this order:                               │
 │     thinking     ─┐                                               │
 │     text          ├─ any of them may be missing                   │
 │     tool calls   ─┘   (tool calls arrive when the stream ends)    │
 └───────────────────────────────────┬───────────────────────────────┘
                                     │
                 tool calls? ────────┴──────── none
                     │                           │
                     ▼                           ▼
        the app runs them, adds          the reply ends
        each result to the chat          (then the answer check,
                     │                    if it is on)
                     └──► next round
```

What the next request carries: the model's own texts and tool calls from
earlier rounds, and each tool's result. In the capture below, every request
on the llama connection was sent without the earlier rounds' thinking (the
capture tool reports "thinking sent back: no" for each).

### The example: the ports chat

A real capture of a llama chat (model `unsloth/Qwen4-35B-A3B-GGUF:Q4_K_XL`,
thinking on, tools on), working in a small test project. The message was:

> List the files in this project, read the README and the config file, and
> tell me whether the port in the config matches the one the README gives.

The reply took five rounds. Everything in this table is copied from the
captured responses; tool calls are written as the model sent them.

| Round | Thinking | Text | Tool calls | Ends with |
|---|---|---|---|---|
| 1 | (none) | "I'll look at what's here." | `list_directory {}` | tool calls |
| 2 | "The directory listing returned only itself. Let me try find_files or run ls." | "The listing came back empty, so let me check the folder directly." | `run_command {"command":"ls -la", …}` | tool calls |
| 3 | "Let me read README and config, and also list src." | (none) | `read_file {"path":"README.md"}`, `read_file {"path":"config.json"}`, `list_directory {"path":"src"}` | tool calls |
| 4 | "The README says port 8080, config.json says 8081. They don't match. …" (337 characters) | "Files in the project: … **No, the ports don't match.** … Let me check which one the code actually uses, since that decides which side is wrong." (384 characters) | `read_file {"path":"src/server.js"}` | tool calls |
| 5 | "The code reads the port from config.json, so the actual port is 8081, and the README is the one out of date. …" (1296 characters) | "The code settles it: `src/server.js` imports `config.json` and calls `.listen(config.port)`, so the server really does start on **8081**, and it's the README that's out of date. …" (308 characters) | (none) | no tool calls: the reply ends |

What the capture shows, in plain words:

- Round 1 has no thinking at all: the model skipped it.
- Round 3 has thinking and tool calls but no text.
- Rounds 4 and 5 each have thinking, then text; in round 4 the text is
  followed by a tool call, so it is a note on the way, not the answer.
- In every round, the order is the same: thinking first, then text, then
  tool calls. No response had more than one thinking block.
- Round 5's thinking talks about adding an idea note, but the response has
  no tool call, so none was added. Thinking is not what the model does; the
  tool calls are.
- The request right after round 5 is the answer check: a separate request
  with its own short instructions ("You check whether one chat reply really
  answers the user's question. …") and four read-only tools.

How these five rounds look on screen is drawn later in this document.

(The capture lives in a git-ignored folder, `tmp/wire/`, as requests 015,
016, 040, 041 and 042; `npm run wire:show -- <folder>` prints them.)

## While a reply runs

This is a live run, watched in a browser: the same kind of question, sent to
the same llama model (thinking on, tools on, Show steps on) in a small test
project with a README (port 8080), a config file (port 8081) and a server
file. The message was:

> List the files in this project, read the README and the config file, and
> tell me whether the port in the config matches the one the README gives.
> Use only the file tools, no commands.

Every half second the page was read: the live line's text, the steps
blocks' closed lines, and the rows inside them (each block was opened as soon
as it appeared, to see its rows). Below is every change, with the seconds
since the message was sent. All text in quotes is exactly what the screen
showed; long thinking lines are cut with "…" here.

```
  time   live line (bottom)              steps blocks, as drawn         round
 ─────── ─────────────────────────────── ────────────────────────────── ─────
   0.6s  "Thinking…"                                                       1
  14.3s  "Thinking…"                     text "I'll look at the project    1
                                         files first."
                                         block A "1 step"
                                           list_directory .   0.0s
  19.8s  "Model is replying…"                                              2
  20.4s  "Thinking…"                     text "Now let me read both        2
                                         files."
                                         block B "2 steps"
                                           read_file README.md   0.0s
                                           read_file config.json 0.0s
  83.3s  "The README says port 8080,                                       3
         config says 8081. They don't
         match. Also there's a src/
         folder"
  83.8s  "I should just report"                                            3
  84.3s  "Actually, my reply ends after I"                                 3
  84.8s  "Actually, my reply ends after I                                  3
         answer. I can make one more
         tool call. Let me do it for
         completeness."
  85.3s  "Thinking…"                     block B becomes "4 steps · 1.8s"  3
                                           + Reasoning   1.8s
                                           + list_directory src   0.0s
  87.8s  "Let me also read server.js to                                    4
         see which port is actually
         used — …"
  88.8s  "Thinking…"                     block B becomes "6 steps · 2.7s"  4
                                           + Reasoning   0.9s
                                           + read_file src/server.js 0.0s
  94.4s  "The README says"                                                 5
  94.9s  "Answer plainly,"                                                 5
  95.4s  … (the thinking's latest line                                     5
   to    keeps growing and changing,
  97.0s  a new value every sample)
  97.5s  "Model is replying…"            the answer streams in: "They     5
                                         don't match: the README says
                                         8080, the config says 8081. …"
  99.5s  "Verifying response…"                                           check
 ~116s   (gone)                          block C "1 step · 2.7s" appears   5
                                         above the answer; the footer
                                         reads "1m 56s · 64 tps (client)"
```

What this run shows, in plain words:

- **"Thinking…" is the wait before any thinking.** Round 1 had no thinking
  at all (its block has no Reasoning row), yet the line said "Thinking…" for
  its first 14 seconds. In round 3 it said "Thinking…" for about a minute,
  and the thinking that then came took 1.8s (its Reasoning row's time).
- **Thinking shows only on the live line while it streams**, one line at a
  time: the latest line, replaced as the model writes. Nothing for it is
  drawn in the chat until the round's stream ends; then its closed
  "Reasoning" row appears in a steps block.
- **"Model is replying…" can be too quick to see.** Round 1's text arrived
  between two samples; the line went straight from "Thinking…" to the text
  and its block.
- **A text and its block appear together**, when the round's stream ends
  (the tool calls arrive only then). The tool rows show `0.0s` here because
  reading a small file takes under a tenth of a second.
- **Rounds without text join the block above.** Rounds 3 and 4 wrote no
  text, so their Reasoning rows and tool calls were added to block B, whose
  closed line went from "2 steps" to "4 steps · 1.8s" to "6 steps · 2.7s".
  The count is Reasoning rows plus tool calls; the time is the thinking only
  (1.8s + 0.9s), since the tool runs added under a tenth of a second.
- **The last round's block waits for the reply to end.** Round 5 called no
  tools, so its text is the answer. Its Reasoning row was drawn only after
  the answer check finished and the live line went away, as block C, above
  the answer it belongs to. (Its time, 2.7s, matching block B's is a
  coincidence of this run.)
- **Nothing drawn is taken back.** Each text and block stayed where it first
  appeared; blocks only grew.

The run's time between samples is not exact to the tenth: a change is noted
at the first sample that saw it. The 116-second mark comes from the footer's
total, read after the reply ended.

## After the reply: the ports chat on screen

This is the finished ports chat from the capture above, drawn as the page
lays it out with Show steps on, every steps block opened. The texts are the
model's, copied from the capture (the page draws their markdown formatted,
so `**…**` shows as bold and `` `…` `` as code; the marks are left out here).
Times are written `<time>`: the capture holds the stream, not the page's
timings.

How to read it: a line in `[ ]` is a steps block's closed line; the indented
lines under it are its rows, shown once it is opened. The notes after `┊`
are not on screen; they say which round each line came from.

```
                                        ┌───────────────────────────────┐   ┊
                                        │ List the files in this        │   ┊ your message
                                        │ project, read the README and  │   ┊ (card on the right)
                                        │ the config file, and tell me  │   ┊
                                        │ whether the port in the config│   ┊
                                        │ matches the one the README    │   ┊
                                        │ gives.                        │   ┊
                                        └───────────────────────────────┘   ┊
 ┌────────────────────────────────────────────────────────────────────┐   ┊
 │ I'll look at what's here.                                          │   ┊ round 1 text
 │ [1 step · <time>]                                                  │   ┊ block A: round 1
 │     list_directory                                    <time>       │   ┊   round 1 call
 │                                                                    │   ┊
 │ The listing came back empty, so let me check the folder directly.  │   ┊ round 2 text
 │ [6 steps · <time>]                                                 │   ┊ block B: rounds 2 + 3
 │     Reasoning                                         <time>       │   ┊   round 2 thinking
 │     run_command ls -la                                <time>       │   ┊   round 2 call
 │     Reasoning                                         <time>       │   ┊   round 3 thinking
 │     read_file README.md                               <time>       │   ┊   round 3 calls
 │     read_file config.json                             <time>       │   ┊
 │     list_directory src                                <time>       │   ┊
 │                                                                    │   ┊
 │ Files in the project:                                              │   ┊ round 4 text
 │   • README.md                                                      │   ┊
 │   • config.json                                                    │   ┊
 │   • src/ — server.js, orders.js, discount.js                       │   ┊
 │ No, the ports don't match. The README says the service "listens    │   ┊
 │ on port 8080", while config.json has "port": 8081. …               │   ┊
 │ Let me check which one the code actually uses, since that decides  │   ┊
 │ which side is wrong.                                               │   ┊
 │ [2 steps · <time>]                                                 │   ┊ block C: round 4
 │     Reasoning                                         <time>       │   ┊   round 4 thinking
 │     read_file src/server.js                           <time>       │   ┊   round 4 call
 │                                                                    │   ┊
 │ [1 step · <time>]                                                  │   ┊ block D: round 5,
 │     Reasoning                                         <time>       │   ┊   above its text
 │ The code settles it: src/server.js imports config.json and calls   │   ┊ round 5 text:
 │ .listen(config.port), so the server really does start on 8081,     │   ┊   the answer
 │ and it's the README that's out of date. (There's also a TODO in    │   ┊
 │ that file about reading the port from the environment, so neither  │   ┊
 │ file is the final word if that lands.)                             │   ┊
 │                       <time> · <N> tps (client) · <N> tps (server) │   ┊ footer
 └────────────────────────────────────────────────────────────────────┘   ┊
```

Why it is laid out this way:

- **Round 1 has a block but no Reasoning row.** It had no thinking, so its
  block holds only its tool call: "1 step".
- **Round 3 has no block of its own.** It wrote no text, and the round
  before it called tools, so its Reasoning row and three calls joined
  block B. That block counts round 2's Reasoning and call plus round 3's
  Reasoning and three calls: "6 steps".
- **Rounds 4 and 5 each start a block**, because each wrote text. Round 4
  called a tool, so its block sits under its text. Round 5 called none, so
  its block (only its Reasoning row) sits above its text.
- **Each tool row's title** is the tool's name and what it works on:
  `list_directory` alone (round 1 sent no folder), `run_command ls -la`
  (the command, not the other arguments it sent).
- **No "Idea" box.** Round 5's thinking planned one, but the round made no
  tool call, so there is none.
- **The answer check** ran after round 5. It asked for no correction, so it
  left nothing on screen.

Opening a Reasoning row shows that round's thinking as text, in the 7.5rem
box. Opened, round 2's row reads "The directory listing returned only
itself. Let me try find_files or run ls."

### With Show steps off

The same chat with Show steps off draws only the texts and the footer: no
steps blocks, so no Reasoning rows and no tool rows.

```
                                        ┌───────────────────────────────┐
                                        │ List the files in this ...    │
                                        └───────────────────────────────┘
 ┌────────────────────────────────────────────────────────────────────┐
 │ I'll look at what's here.                                          │   ┊ round 1
 │                                                                    │
 │ The listing came back empty, so let me check the folder directly.  │   ┊ round 2
 │                                                                    │
 │ Files in the project: …                                            │   ┊ round 4
 │ Let me check which one the code actually uses, …                   │
 │                                                                    │
 │ The code settles it: …                                             │   ┊ round 5
 │                       <time> · <N> tps (client) · <N> tps (server) │
 └────────────────────────────────────────────────────────────────────┘
```

While a reply runs, the live line still shows, with one difference: a
running tool call reads "Working…" instead of "Running `<title>`". The
thinking still shows on it, one line at a time, as with Show steps on.

A finished reply that has no text at all, only steps (for example one
stopped in the middle of a tool call), would be an empty card, so it says
instead: "No text in this reply, only steps. Turn on Show steps in Settings →
Chat to see them."

### Claude and llama

The display is the same for both: one closed "Reasoning" row per round that
thought, the same live line, the same steps blocks. What differs is the
thinking text, and when the live line gets it:

| | Claude | llama |
|---|---|---|
| what the thinking is | a summary of the model's thinking (the app asks for it "summarized") | the model's raw thinking |
| when the live line gets it | when each thinking block ends: the line says "Thinking…" until then, then the block's last line | as it is written, so the line changes as the model thinks |

On Claude, a thinking block that the connection reads as a note written for
you, not as thinking, is shown as the round's text instead of a Reasoning
row.

### What goes back to the model next round

Each new request carries the chat so far. For each earlier round it carries
its text and its tool calls, and each tool's result. Earlier thinking:

| Connection | Earlier thinking sent back? |
|---|---|
| Claude | yes: each earlier round goes back exactly as Claude sent it, thinking blocks included (Claude checks them) |
| llama, either API style | yes when the model's template keeps thinking (no setting); on a long chat the oldest thinking is left out first, each with a short note the model can use to read it back |
| llama, template that drops thinking | no |

Without its thinking, all the model has of its own earlier rounds is what it
wrote as text, the calls it made and their results. The ports capture was
taken when sending thinking back was an off-by-default setting: round 5's
request held round 4's text and its call to read src/server.js with that
file's contents, but not round 4's thinking.

### Plan runs

A plan's steps run the same rounds, but they are drawn under each step on
the plan card, not as a reply like the one above. See
[docs/guide.md, "How plans work"](guide.md#how-plans-work).
