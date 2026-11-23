# Cache reuse after a tool result: is it the thinking setting?

Model ggml-org/Qwen3.8-27B-GGUF:Q4_K_M, scripted bench (6 turns, one-token replies,
cold start per run, 8 requests per run), through the spare copy on port 5156.
Six combinations x 9 runs each (3 rounds of 3). No run was lost in the saved set.
Result files: `scripted-<mode>-*.json` with `label` `cache-<mode>-<think>` and a
`think` field.

Words: "reasoning on/off" = whether the model's earlier thinking is sent back.
"think app" = today's app rule (thinking true on the first request after a user
message, false on requests after a tool result). "think on" / "think off" = the
same setting on every request.

## Answer

The thinking setting is the cause. With the same setting on every request, the
requests after a tool result reuse almost their whole prompt, like the others.
This holds with thinking on and with thinking off, and in both reasoning modes.

## After-tool requests (3rd and 7th request), cached tokens out of prompt size

Ranges over 9 runs each.

Reasoning off:
- think app: 3rd request 0 of 424-431; 7th request 424-431 of 597-604
- think on: 3rd 393-400 of 460-467; 7th 569-576 of 633-640
- think off: 3rd 360-366 of 423-429; 7th 536-542 of 596-602

Reasoning on:
- think app: 3rd request 0-50 of 562-567; 7th 558-563 of 1006-1011
- think on: 3rd 472-478 of 598-604; 7th 915-921 of 1042-1048
- think off: 3rd 435-440 of 565-570; 7th 878-883 of 1009-1014

With "app", an after-tool request reuses only what the previous after-tool request
held (the 3rd request nothing at all). Requests after a user message reuse up to the
previous round-0 request. So the app's two settings act like two separate caches.

## Whole run

Fresh (re-read) prompt tokens per run, and share of prompt tokens reused:
- reasoning off, app: 1286-1300 fresh, 68% reused
- reasoning off, think on: 697-704 fresh, 83%
- reasoning off, think off: 632-638 fresh, 83.5%
- reasoning on, app: 2106-2160 fresh, 64-65%
- reasoning on, think on: 1142-1148 fresh, 81%
- reasoning on, think off: 1137-1142 fresh, 80%

So the app rule roughly doubles the re-read in this short conversation, in both
reasoning modes. Reasoning on is hit harder (about 1000 extra fresh tokens per run
against about 600), because the thinking text sent back makes prompts longer.

## Price of leaving it as is, per tool call (from these runs)

- Fresh tokens on the two after-tool requests together: 597-604 (reasoning off) and
  963-1014 (reasoning on), against 123-131 and 253-261 with constant thinking.
  That is roughly 300 and 500 fresh tokens per tool request, against 60 and 125.
- Time of an after-tool request (one-token reply): 437-833 ms (off, app) and
  727-1025 ms (on, app), against 226-248 ms (off, think off) and 268-798 ms (on, think
  on). Constant-setting runs also had slow outliers, so treat time as rough.
- The first after-tool request of a turn re-reads everything since the previous
  after-tool request, so the cost grows with the length of the chat, not with the
  size of the tool result. Here the chat is under 1200 tokens; in a long chat on a
  27B model it would be a long pause once per turn that uses a tool. This test does
  not measure that.

## Options (the app is not changed)

(a) Keep thinking on after tool results. Cache works (about 81-83% reused). Cost: the
model may think after every tool result, more generated tokens and, for small Qwen
models, possibly minutes. Not measured here (replies are one token).

(b) Keep thinking off on the first request too. Cache works. Cost: no thinking
for the first request of a turn, which is where the thinking helps most.

(c) Leave as is. Cost: the numbers above, a full re-read once per tool-using turn,
growing with the chat.

Recommendation: (c) for now, and measure on a real long chat before changing it. If
the pause after the first tool result turns out long, try (b) first for small models,
because it keeps the cost bounded; (a) risks the long thinking that the rule was made
to avoid. This is a recommendation only; the choice is the user's.

## Does this explain "no difference with reasoning on/off in the plan"?

Partly. In this bench the two reasoning modes do differ (more fresh tokens with
reasoning on), but the cache miss after tool results applies to both and adds a large
re-read that can bury a smaller difference. It does not show anything about answer
quality.

## What the test cannot show

- Why the settings differ in the cache. The first tokens of the 3rd request were not
  reused at all, so the change is early in the prompt, not only at its end. The earlier
  check on the template compared prompts with one setting; it did not compare the two
  settings against each other. Unknown.
- Real thinking length with thinking on after a tool (replies were one token).
- Real tool results, long chats, and several slots on the server.
- Times are of one-token replies on one machine and are noisy.

## Cheap follow-ups (need the user's approval)

- Render the same messages through the server's template with thinking true and false
  and compare where the texts first differ.
- Send the same after-tool request twice with a different setting in between, to see
  that the miss really comes from the setting and not from the server dropping its state.
