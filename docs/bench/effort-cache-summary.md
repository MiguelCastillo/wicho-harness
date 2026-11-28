# Does medium effort keep the server's cache working?

> **Note on the word "default".** In the runs here, "default"/"unset" means no effort sent at all, i.e. the model's own default (same prompt as xhigh). Since the app now defaults to medium where listed, the same run without --effort now tests medium. To repeat the old runs, pass --effort xhigh.

> **Corrected by `plan-cache-summary.md`.** This test used a tiny system prompt
> and no plan. A realistic prompt size and the app's real request sequence show
> the cost of switching is a one-time extra read of the system prompt (about
> 4.5 s here), not a cache that stops working. The "yes, good default" below
> is stronger than that data supports.

**Short answer: yes.** With medium, switching thinking off after a tool result
costs almost nothing. With unset, low and xhigh, the same switch makes the
server read the whole prompt again.

## What was run

- The scripted chat (6 turns, 2 of them follow a tool result) against the live
  server, model Qwen3.8-27B Q4_K_M, through the app's own connector.
- **The app's rule** (thinking on for the first request after the user's
  message, off after a tool result): effort unset, low, medium, xhigh, 3 repeats
  each, taken in turns (repeat 1 of all four, then repeat 2, ...).
- **Control** (thinking on for every request, so nothing is switched): unset and
  medium, 3 repeats each, same way.
- The server reports, for each request, how many prompt tokens it reused
  ("cached") and how many it had to read again ("fresh"). Those are the numbers
  below. The raw lines are in the bench logs; the result files are
  `bench-results/scripted-off-effort-*.json` (the word "off" in the name is the
  bench's "reasoning is not sent back" mode, not the thinking switch).
- **Some runs broke.** The model server dropped the connection ("socket"
  error) in 4 of the 18 runs: one each for app-rule unset, app-rule xhigh,
  control unset and control medium. Broken runs are left out of every number
  here. What is left: app rule: unset 2 runs, low 3, medium 3, xhigh 2;
  control: unset 2, medium 2.

## The request right after a tool result

This is where the app switches thinking from on to off.

| Setting | Share of prompt reused | Tokens read again (per request) | Time of that request |
|---|---|---|---|
| App rule, unset | 41% (0% and 71% in turn) | about 300 (430, then 177) | about 0.9 s |
| App rule, low | 41% (0% and 70%) | about 300 (430, then 177) | about 1.0 s |
| **App rule, medium** | **87% (84% and 89%)** | **about 68 (69, then 66)** | **about 0.5 s** |
| App rule, xhigh | 41% (0% and 71%) | about 300 (430, then 177) | about 0.9 s |
| Control (thinking always on), unset | 88% | about 66 | about 1.7 s |
| Control (thinking always on), medium | 87% | about 66 | about 1.3 s |

How to read it:

- **Medium with the app's rule reuses as much as the control that never
  switches** (87% against 87–88%; 66–69 tokens read again against 66). The
  switch did not hurt the cache. This matches the earlier text check: at medium,
  the start of the prompt is identical with thinking on or off.
- **Unset, low and xhigh lose the cache at the first tool result**: the first
  one reads the whole prompt again (0% reused, 426–430 tokens), the second one
  reuses about 70% (177 tokens read), probably because most of the earlier
  prompt was by then in the cache in its thinking-off form. The pattern was the
  same in every repeat, so it is not luck.
- The "time of that request" column is **not comparable between the app rule and
  the control**: with thinking off the model writes a short reply (11–16
  tokens), with thinking on a longer one (45–85 tokens), so the control is
  slower for that reason alone. Compare tokens read again instead.

## Whole chat

| Setting | Reused over the whole chat | Total time per run (each repeat) |
|---|---|---|
| App rule, unset | 68% | 15.4 s, 15.9 s |
| App rule, low | 68% | 11.1 s, 11.5 s, 12.1 s |
| App rule, medium | 83% | 10.6 s, 11.0 s, 12.7 s |
| App rule, xhigh | 68% | 14.0 s, 21.1 s |
| Control, unset | 83% | 21.0 s, 23.1 s |
| Control, medium | 83% | 12.6 s, 13.8 s |

- Reuse is the same in every repeat of a setting (to the percent), so the cache
  numbers are stable.
- **Times are noisy** (earlier runs of the same setting differed by 10–20%, and
  here xhigh went from 14 s to 21 s). Medium (10.6–12.7 s) against low
  (11.1–12.1 s) is **within luck**. Medium against unset (15.4–15.9 s) is
  probably real but partly because unset writes a longer thinking passage when
  thinking is on. Do not read time differences smaller than about 20% as real.
- The saving here is small in seconds because the scripted prompts are short
  (about 360–680 tokens). Re-reading 430 tokens costs about half a second. In a
  real chat with several thousand tokens of history, the same miss would cost
  far more, so the effect should be larger there. This was **not measured**.

## What this cannot show

- One model (Qwen3.8-27B Q4_K_M) and one prompt template. Other models, or
  other templates, may put the effort line somewhere else.
- A scripted chat with short prompts and 2 tool results, not a real session
  with long history, many tools or a very large system prompt.
- 2–3 usable repeats per setting; fine for the cache numbers (they did not
  vary), too few for small time differences.
- Answer quality: this only measures cache and speed. The earlier quality
  checks are in `quality-summary.md` and `effort-summary.md`.
- Several runs were lost to the model server dropping the connection; the
  numbers come from the runs that finished.

## Recommendation

**Yes: medium keeps the cache working, and it is a good default for this
model.** It is the only level where the prompt is the same with thinking on or
off, so the app's rule (thinking off after tool results) costs no extra reading.
Unset, xhigh and low each re-read the whole prompt (about 430 tokens here) at
the first tool result. Choose medium as the default unless the quality checks
show medium answering worse than the others on tasks you care about.

What making it the default would involve (not done; the app's default is
unchanged):

- The default would apply **only where the model's list of efforts includes
  medium**. For a model that does not list medium, nothing changes: the
  current behaviour stays, and the page must not invent a level the model does
  not have.
- **People who already saved a choice keep it.** The default only fills in
  where nothing was ever chosen; it must not rewrite a saved setting, and a
  restart or reload must not change one either (the app's rule that the chat's
  environment changes only by an explicit user choice).
- People who never chose will see a change on their next request: the prompt
  start differs from what they used before, so the server reads the first
  request of an existing chat again once, then the cache works as usual.
- It needs a test showing that a saved choice survives, and that a model
  without medium gets no default.
