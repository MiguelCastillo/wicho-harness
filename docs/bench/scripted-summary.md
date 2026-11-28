# Scripted bench: does sending reasoning back raise cache reuse?

Model: ggml-org/Qwen3.8-27B-GGUF:Q4_K_M, context 100096. Three runs per mode, alternating off, on, off, on, off, on.

## What the test is

A pre-written conversation of 6 turns (two tool calls: weather in Lisbon and Oslo). Every assistant text, reasoning and tool call is a fixed string, so the model never wrote any of the text it is asked to continue. Each request asks for one token only, so the model's cache holds just the prompt, nothing the model generated. One request is sent wherever the app would ask the model: after each user message (round 0) and after each tool result (later rounds, which turn thinking off, as the app does). Every run puts a new run id in the first line of the system prompt, so it starts cold and its first request is always fully fresh.

Why: the earlier live bench mixed two things (the model's own text and the prompt text). Here only the prompt text is left.

"off" means reasoning is not sent back; "on" means it is.

## Totals per run (tokens)

Off: sent 4096 / cached 2798 / fresh 1298; sent 4088 / cached 2843 / fresh 1245; sent 4040 / cached 2807 / fresh 1233.
On: sent 6001 / cached 3839 / fresh 2162; sent 5977 / cached 3872 / fresh 2105; sent 5985 / cached 3878 / fresh 2107.

The runs agree closely, so one run each is shown below.

## Per request (cached / fresh), first run of each mode

Off:
1. after user 1: 0 / 363
2. after user 2: 359 / 44
3. after tool 1: 0 / 430
4. after user 3: 399 / 100
5. after user 4: 495 / 49
6. after user 5: 540 / 39
7. after tool 2: 430 / 173
8. after user 6: 575 / 100

On:
1. after user 1: 0 / 363
2. after user 2: 363 / 114
3. after tool 1: 0 / 567
4. after user 3: 477 / 223
5. after user 4: 700 / 116
6. after user 5: 816 / 104
7. after tool 2: 563 / 448
8. after user 6: 920 / 227

In the other runs the request after the first tool result reused 51 tokens (the start of the system prompt) instead of 0. Everything else was within a few tokens.

## Answers

- Sending reasoning back does not raise reuse here. With identical text, "on" reused a similar share (about 64%) as "off" (about 69%), but it sent about 1.5 times as many tokens, so it did more fresh work (about 2100 against about 1250 tokens).
- Yes, the loss is still there, and only in the requests right after a tool result. The first one reused 0 to 51 tokens of a prompt of 430 to 567, although the request before it was nearly the same text. The second one reused 430 (off) or 563 (on) tokens, which is exactly the size of the first after-tool request's prompt. Requests after a user message reused almost all of what came before, with only the newest turn fresh.
- So the cause is not the model's own generated text: the model wrote nothing here, and the loss still appears. It also is not the template text (the earlier template check showed each prompt is an exact prefix of the next). What matches the numbers is that a request after a tool result only reuses the state left by the previous after-tool request, as if it were treated as a separate line of conversation from the requests after a user message. The one difference we know between the two kinds is the thinking setting the app sends (on after a user message, off after a tool result). That link is unproven.
- Next step: rerun the scripted test with the same thinking setting on every request (and a second variant with it off on every request). If the loss after tool results disappears, the cause is the setting change and the app should keep it constant within a reply; if not, look at how this model type saves cache points.

## What the test cannot show

The model never wrote its own text here, so it says nothing about whether text the model generated itself is reused differently from the same text sent back later. It also used one model and one server, and the last-digit differences between runs (a few tokens) come from the run id's length.
