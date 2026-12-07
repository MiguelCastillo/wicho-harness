# Cache cost of switching thinking: a chat and a plan, as the app sends them

> **Note on the word "default".** In the runs here, "default"/"unset" means no effort sent at all, i.e. the model's own default (same prompt as xhigh). Since the app now defaults to medium where listed, the same run without --effort now tests medium. To repeat the old runs, pass --effort xhigh.

This replaces the cache numbers in `effort-cache-summary.md` where they differ.
That test used a 20-token system prompt, no plan, and I read its "0% reused"
as a repeating cost. This one uses a realistic prompt size and the app's real
request sequence, and the result is smaller and different in kind.

## What was run

`npm run bench:plan` (new). It builds, with no model-written text, the requests
the app makes and asks the llama connector, request by request, what thinking
and effort to send (so the thinking rule is the app's own, not mine):

- a 6-turn chat with two tool results (system prompt about 24,000 characters,
  about 5,700 tokens, plus 7 tool definitions; the same text for everything);
- a plan: two planning requests (at the time the app never thought while
  planning; it now thinks on a chat reply's first request like any reply), then
  three steps. Each step starts a fresh context (system prompt, tools, the
  step's own messages), thinking on at its first request and off after its tool
  result, then the step's check (its own small conversation, thinking on);
- a chat turn after the plan, which sees everything.

Five settings, 3 repeats each, taken in turns (19 requests per run, 1-token
replies so the numbers are about the prompt): the app's rule ("mixed") with
effort unset and with medium; "keep thinking on" with unset and with medium;
and thinking never on. Every run starts cold (a unique run id on the first line
of the system prompt). The server runs one slot (`--parallel 1`).

## Result

| Setting | Tokens read fresh per run | Prompt time per run |
|---|---|---|
| Thinking never on (the baseline) | 7,127 to 7,130 | 9.2 to 9.3 s |
| Mixed (the app's rule), medium | 7,145 to 7,679 | 9.3 to 9.9 s |
| Keep thinking on, medium | 7,145 to 7,148 | 9.3 s |
| Mixed (the app's rule), effort unset | 13,328 to 13,905 | 14.0 to 14.5 s |
| Keep thinking on, effort unset | 12,897 to 12,899 | 13.4 s |
| Mixed (the app's rule), low | 13,871 to 13,877 | 14.5 to 14.6 s |
| Keep thinking on, low | 12,887 to 12,891 | 13.4 s |
| Mixed (the app's rule), xhigh | 13,322 to 13,899 | 14.0 to 14.5 s |
| Keep thinking on, xhigh | 13,472 to 13,474 | 14.0 s |

(Low and xhigh were run afterwards, in their own batch of 3 repeats each, the
same way. They behave like unset: the same extra read at the same request, with
the app's rule at chat turn 2 after its tool result, and with thinking kept on
at the planning request. Low, xhigh and unset differ by under 600 tokens per
run, which is the step-check noise described below. Only medium avoids it.)

- **Medium costs nothing extra.** With the app's rule it reads the same as never
  thinking at all (the 7,679 is one run where a step check was read again, see
  below).
- **Unset costs about 5,800 extra tokens per run, about 4.5 s.** That is one more
  full read of the system prompt and tools. It happens once, not at every tool
  result.

## Where the extra read happens (fresh tokens, mean of 3 runs)

| Request | Mixed, unset | Mixed, medium | Keep on, unset | Never on |
|---|---|---|---|---|
| chat turn 1 (first request, thinking on) | 5,766 | 5,727 | 5,764 | 5,728 |
| chat turn 2, after the tool (thinking off) | **5,833** | 69 | 67 | 63 |
| chat turn 5, after the tool (thinking off) | 173 | 66 | 64 | 60 |
| planning, first request (thinking off) | 30 | 30 | **5,741** | 30 |
| step 1, after the tool | 138 | 69 | 67 | 63 |
| all other requests | within 1-100 of each other |  |  |  |

- With the app's rule and unset effort, the first request that switches
  thinking off (chat turn 2, after its tool result) reads the whole system
  prompt again, because the start of its prompt differs from the thinking-on
  one (the effort line). From then on it does not: later switches read only what
  is new (chat turn 5: 173 against 66).
- With "keep thinking on" and unset, nothing switches in the chat, but the
  planning request never thought (the rule at the time), so the same one-time
  read moved there.
- The server therefore keeps both versions of a prompt and switches between
  them. This is what the numbers show; I did not look at the server's settings.
  So my earlier reading, "the server re-reads the whole prompt after the first
  tool result", was true only for the first switch in a chat, not each time.

## What stays a per-switch cost

Each switch still reads the content added since the last request of the same
kind (chat turn 5: 173 against 66, about 100 extra tokens: the user message and
the earlier answer). That was small here. It grows with what the user sends
between tool results (a big pasted file would be read twice). Not measured.

## Within luck, and not shown

- Step checks (own prompt, a few hundred tokens) were read fresh in some runs
  and cached in others (417 vs 213 mean, up to 609): the server's saved prompts
  fill with every run, and older ones go. Differences under about 600 tokens
  per run are noise.
- The numbers repeat closely (the prompt time of each setting varies by under
  0.6 s), so the one-time extra read is not luck.
- One model, one prompt size, a scripted chat, 1-token replies. A real chat
  that keeps the same system prompt across chats would keep the thinking-off
  version cached across chats too, and pay the extra read rarely; a chat with a
  different system prompt each time pays it every time. Not measured.
- Low and xhigh were run afterwards (see the table) and match unset.
- Four requests in the first batch and one in the second were dropped by the
  model server and sent again (marked in the result files); the retried
  requests read the same as the others.

## What it means for medium as the default

Medium still removes the one-time extra read of the system prompt (about
4.5 s here, once per chat) and the small per-switch extra. It is a smaller
benefit than I said before: not a cache that stops working, a one-time cost.
Quality and speed of thinking (see `effort-summary.md`) are the bigger
questions for a default.
