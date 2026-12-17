# The verification loop

A chat reply gets a verification before the turn ends. A separate run reads
the question, the reply and what the reply's tool calls printed, opens files
itself if it needs to, and says either that the reply holds up or what is
wrong with it. If something is wrong, the model gets one chance to correct
the reply in the same turn.

The point is to catch a wrong claim, a claim nothing backs up, or a part of
the question left unanswered before the user has to catch it by asking
again. Most of the time (and money) goes into conversations, and each
follow-up question sends the whole chat again.

The full reference, with every field, is in the guide:
[The verification loop](guide.md#the-verification-loop). This page is the
short explanation, and the one place that says exactly what reaches the
model and what doesn't.

## How one turn goes

```
you ask ─▶ model replies (rounds, tool calls) ─▶ reply ends
                                                   │
                                                   ▼
                        VERIFICATION: a separate conversation, read-only tools
                                                   │
                         ┌─────────────────────────┼───────────────────────┐
                         ▼                         ▼                       ▼
                        OK                      unclear                   FIX
                  turn ends as is           turn ends as is      "Verification of your
                                                                  reply found this: …"
                                                                          │
                                                                          ▼
                                                              model writes the corrected
                                                              reply; turn ends (it is not
                                                              verified again)
```

- **What gets verified.** Main-chat replies only, with tools and planning on. Not plan
  steps (they have their own step check), messages answered while a plan runs,
  compaction, or a reply that was stopped.
- **What a verification is.** The same connection and model as the chat, in a
  conversation of its own, with only the read-only tools (read a file,
  search, find files, list a folder) inside the chat's folders, for at most
  8 rounds.
- **What counts as answered.** Checked first: every part of the question
  (each question and request in the user's message) gets a direct answer,
  answer first. A part left out, or answered only indirectly (talking about
  something else, or only describing corrections), is the FIX, and the FIX
  names that part; it wins over any fact fix, since the verdict holds one
  sentence. Then: claims rest on what was looked at; the only unknowns left
  are ones a read-only look couldn't settle; an earlier wrong claim in the
  chat is corrected. Style and length aren't judged.
- **Verdicts.** `OK`; `FIX: <short sentence>`; or anything else, which is
  "unclear" and starts no correction, so a confused verification never changes a
  reply. A verification that fails to run also leaves the reply as it is.
- **At most one verification correction per turn.** The corrected reply is not
  verified again.
- **While it runs** the status line at the bottom says "Verifying response…".

## What goes into the context window

This is the part to be precise about, because everything sent again on later
turns costs tokens on every turn.

| Piece | Sent to the model on later turns? |
|---|---|
| The verification's own conversation (its instructions, file reads, rounds, verdict text) | **No.** It is its own conversation and is thrown away when it ends. |
| The verification result saved on the reply (`answerCheck`: verdict, fix text, rounds, time, kind, tokens) | **No.** Data for the app only. |
| The "verifying" mark (`answerChecking`) | **No.** It is removed when the verification ends and never saved on a finished reply. |
| An OK or unclear verdict | **Nothing is added to the chat.** |
| On FIX: the verification correction ("Verification of your reply found this: … The user's question was: "…" Read what you need, then answer that question fully first, and after that say plainly what changed.", with the question cut to about 300 characters) | **Yes.** It is a user message in the chat, counted in the conversation bucket, and is sent with every later turn. Repeating the question keeps the corrected reply on the question instead of only listing what changed. On screen it is drawn as a short "Verification: …" line, not as a message from you. |
| On FIX: the original reply | **Yes.** It stays where it streamed, as every reply does. |
| On FIX: the corrected reply | **Yes.** It is a normal reply. |

So an OK verification costs its tokens once and adds nothing to the chat. A
FIX adds one short message and the corrected reply, about what the user would
have added by asking again.

**How this was confirmed.** The two places that turn the chat into a request
build each message from named fields only, and neither names the verification
result or the "verifying" mark:

- the OpenAI-style request (llama.cpp): `toWire` in
  `shared/connections/wires/completions.ts` takes a message's text, its
  `update` and `note` lines, tool calls, images, and its thinking when that
  setting is on;
- Anthropic's request: `toMessages` in `shared/api.ts` takes the same text
  and note lines for user messages, tool results, and for the model's
  messages either its kept blocks or its text and tool calls.

The test "the verification correction is conversation, and nothing else" in `shared/__tests__/everyRequestPieceHasABucket.test.ts` holds the
verification correction to the conversation bucket. The test in
`shared/__tests__/checkResultNeverSent.test.ts` builds both kinds of request
from a chat whose replies carry a verification result and the "verifying" mark,
and fails if either, or any of their values, shows up in what is sent; it
also checks that the reply text and the verification correction still go out. A
change that starts sending `answerCheck` or `answerChecking` to the model
will fail that test first, and must then update this page too.

## What it costs, and where that shows

A verification is paid for like the reply it verifies. Its tokens are added into the
turn's usage, so the chat's usage, the daily totals and the daily limit
include them, and they are also kept apart so they can be told from the
reply's own. Settings → Usage shows one line: how many verifications ran, how many
asked for a correction, and their tokens (fresh input, output, read from
cache, written to cache). Those tokens are already inside the totals above
that line.

These are tokens used once per verification. Only a FIX adds anything that is paid
for again on later turns (see the table above).

Known gap: a verification that is stopped or fails partway adds no tokens, although
the rounds it ran did use some.

## The setting

Settings → Agent → **Verification loop**. The setting stores a verification
kind, picked from a list the server keeps
(`backend/sessions/verificationKinds.ts`). Today the list is `off` and
`singleCheck` ("Single check": one verification and at most one verification
correction, as described here). While the list has one kind besides off, the
page draws a switch, **Verify chat answers**; with more it draws a picker. Each
saved verification result records which kind ran, so kinds can be compared
later in Settings → Usage and in the eval.

## Where the code is

- The verification: `shared/harness/verification.ts` (instructions, verdict
  reading, the verification correction).
- Where a turn calls it: the reply loop in `shared/harness/agent.ts`, through
  a callback built in `shared/harness/runnerReply.ts` with the chat's stored
  connection and model; that callback is where a different verifying model
  would attach.
- Which kind runs: `backend/sessions/verificationKinds.ts` turns the setting
  into the run's `verifyAnswers` and kind id.
- Token counting: `shared/harness/runnerReply.ts`; the report:
  `backend/platform/usageSizes.ts` and `backend/api/usageRoutes.ts`.
