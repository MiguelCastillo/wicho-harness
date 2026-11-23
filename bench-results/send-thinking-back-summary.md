# Sending earlier thinking back: bench comparison

Model ggml-org/Qwen3.8-27B-GGUF:Q4_K_M, server build b12359-b1b770d90, context size 100096.

## Correction of the earlier version of this file

The first version of this file said "no measurable change". That was wrong. The runs labelled
`send-thinking-back` (code 56da982) **did not send thinking back**: the bench built its own
request and called the request builder with the option off, so those runs sent the same
request as the baseline. They are **same-request-as-baseline control runs**, and their files
are kept only as that. They show that two runs of the same request differ by a few tokens
(cached 3191-3215), nothing more.

The bench now reads the model's capabilities the way the app does and records in each saved
file whether thinking was sent back. The real measurement is the label `thinking-sent-back`
(code 4743a86, field `sentThinking: true`), after one uncounted `prime` run.

## Per-run table

| label | code | sent | cached (% of sent) | fresh | generated | wall s | tok/s | thinking sent back |
|---|---|---|---|---|---|---|---|---|
| baseline-recorded | 7a658b1 | 3811 | 3308 (87%) | 503 | 579 | 15.6 | 37.1 | no (not recorded) |
| baseline-recorded | 7a658b1 | 3827 | 3200 (84%) | 627 | 407 | 11.8 | 34.6 | no (not recorded) |
| baseline-recorded | 7a658b1 | 3820 | 3188 (83%) | 632 | 866 | 22.7 | 38.2 | no (not recorded) |
| control (`send-thinking-back`) | 56da982 | 3831 | 3202 (84%) | 629 | 608 | 17.5 | 34.8 | no (not recorded) |
| control (`send-thinking-back`) | 56da982 | 3853 | 3215 (83%) | 638 | 432 | 12.5 | 34.6 | no (not recorded) |
| control (`send-thinking-back`) | 56da982 | 3841 | 3191 (83%) | 650 | 447 | 13.3 | 33.7 | no (not recorded) |
| thinking-sent-back | 4743a86 | 7665 | 6010 (78%) | 1655 | 1046 | 27.5 | 38.1 | yes |
| thinking-sent-back | 4743a86 | 7854 | 6018 (77%) | 1836 | 945 | 26.7 | 35.4 | yes |
| thinking-sent-back | 4743a86 | 4776 | 3489 (73%) | 1287 | 397 | 12.2 | 32.5 | yes |

Median and range of 3 runs:

| | baseline-recorded | thinking-sent-back |
|---|---|---|
| Sent | 3820 (3811-3827) | 7665 (4776-7854) |
| Cached | 3200 (3188-3308) | 6010 (3489-6018) |
| Fresh | 627 (503-632) | 1655 (1287-1836) |

## Per request (cached/fresh, in order of the conversation)

Baseline run: reply 1 323/4, reply 2 323/44, after tool 274/120, reply 3 363/101,
reply 4 460/50, reply 5 506/42, after tool 407/165, reply 6 544/101.

Thinking sent back, three runs:
- reply 1: 0/327 in all three (the baseline's 323/4 comes from the previous identical run
  leaving its cache behind; not a result of this change)
- reply 2: 576/26, 747/25, 412/26
- after tool: 274/452, 0/830, 0/490
- reply 3: 728/68, 833/67, 492/69
- reply 4: 983/21, 1038/21, 628/20
- reply 5: 1301/26, 1237/25, 688/26
- after tool: 739/666, 843/472, 503/259
- reply 6: 1409/69, 1320/69, 766/70

## Reading

- **Sent tokens grew.** Yes, as expected when reasoning is included: about twice as many
  prompt tokens over the six turns in two of three runs (7665 and 7854 versus about 3820),
  and about 25% more in the third (4776). This confirms the thinking really goes out.
- **Cached tokens rose in later turns.** Yes. Plain replies in turns 2 to 6 reuse 412-1409
  tokens against 323-544 in the baseline, and their fresh part is smaller (20-26 against
  42-50 for replies 4 and 5). The extra reasoning is reused, not reprocessed.
- **The first request of a turn did not get larger in fresh tokens** (21-26 against 42-50
  in replies 4 and 5), but the requests right after a tool call got much larger:
  259-830 fresh against 120-165, and in two runs the cache was not reused at all (0 cached).
- **Totals:** fresh tokens per run roughly doubled or more (1287-1836 against 503-632), so
  the model had more to process overall, mostly after tool calls. Wall time was 12.2-27.5 s
  against 11.8-22.7 s; with run lengths varying by this much (generated 397-1046) the wall
  times do not separate the two.

**Plain reading: mixed, not a clear help.** The reasoning is sent and the plain replies
reuse it well, but the requests after a tool call re-process a lot (often with no reuse), so
the total fresh work went up, not down. Run-to-run spread is large (cached 3188-3308 on
identical code, and 3489 to 6018 here), and only three runs per label were taken, so the
size of the loss after tool calls is uncertain; its direction was the same in all three
runs. The bench conversation has only two tool calls, so a conversation with many tool calls
could show this more strongly. Whether the cache break after a tool call comes from how the
model's template places earlier thinking is not settled here.
