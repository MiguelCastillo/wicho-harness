# Thinking on in every request, with and without sending the thinking back

Model ggml-org/Qwen3.8-27B-GGUF:Q4_K_M, through the spare server. 12 trials per
setting, run in batches of 4 with the settings taking turns, so server drift is
shared. Success is scored by rules, no model judge. Code at commit 837b7c7.

Words used: **think on** = thinking switched on in every request (proof: every
request of every such trial carried thinking-on). **think mixed** = the app's
rule (on for the first request, off after tool results). **send back on/off** =
the model's earlier thinking is / is not put back into the next request.

**How much to trust a gap:** with 12 trials, a difference of up to 3 or 4
trials out of 12 is within luck.

## Checks on the runs themselves

- Every think-on trial has thinking-on in all its requests: 0 violations.
- Every send-back-on trial that made more than one request has earlier thinking
  in its last request, and every send-back-off trial has none: 0 violations.
- Three one-or-two-trial smoke files from before the real runs are left out of
  all numbers below.
- Reruns (trials lost to a dropped connection and run again, each counted
  once): A 5, B 5, C 10, D 9, listed per setting below.

## The four tasks and the results

Averages are per trial. "Reused" is the share of prompt the server did not have
to read again.

**A. Secret animal, no tools.** The model picks one of 24 animals, answers 6
yes/no questions, then names it.
- think on, send back off: 12/12. 2132 tokens written, 7290 chars of
  reasoning, 5020 prompt tokens sent, 94% reused, 53.2 s. Reruns 3.
- think on, send back on: 10/12. 387 tokens, 1404 chars, 6918 sent, 96% reused,
  12.4 s. Reruns 2.

**D. Two secrets (an animal and a number), no tools.** 8 yes/no questions, then
"animal, number".
- think on, send back off: 12/12. 3179 tokens, 10970 chars, 6830 sent, 94%
  reused, 83.1 s. Reruns 5.
- think on, send back on: 8/12. 582 tokens, 2148 chars, 10666 sent, 97% reused,
  18.6 s. Reruns 4.

**B. Five-step lookup chain with a tool and a decoy.**
- mixed, send back off: 12/12. 174 tokens, 156 chars, 2620 sent, 95% reused,
  5.0 s. Reruns 1.
- mixed, send back on: 12/12. 164 tokens, 110 chars, 2761 sent, 90% reused,
  5.0 s. Reruns 1.
- think on, send back off: 12/12. 292 tokens, 465 chars, 2800 sent, 90% reused,
  7.7 s. Reruns 1.
- think on, send back on: 12/12. 275 tokens, 445 chars, 3160 sent, 95% reused,
  7.3 s. Reruns 2.

**C. Binary search with a tool (find a number 1-100 in at most 12 calls).**
Calls used averaged 5.4 to 5.8 in all four settings.
- mixed, send back off: 12/12. 189 tokens, 107 chars, 3269 sent, 95% reused,
  5.6 s. Reruns 3.
- mixed, send back on: 11/12. 177 tokens, 101 chars, 3210 sent, 92% reused,
  5.2 s. Reruns 0.
- think on, send back off: 12/12. 316 tokens, 407 chars, 3275 sent, 91% reused,
  8.3 s. Reruns 4.
- think on, send back on: 11/12. 310 tokens, 390 chars, 3757 sent, 96% reused,
  7.8 s. Reruns 3.

## Answers

**1. With thinking on everywhere, does sending the thinking back change quality?**
- Tool tasks (B, C): no. B is 12/12 in all four settings. C is 11 or 12 out of
  12; the one miss in each send-back-on setting is one wrong number, well within
  luck.
- No-tool tasks: sending back scored lower. A: 10/12 against 12/12 (gap of 2,
  within luck). D: 8/12 against 12/12 (gap of 4, at the edge of luck, so
  suggestive but not proven).
- What the misses look like: in 4 of the 6 send-back-on misses the model gave an
  **empty reply** to one or more questions, so the answer could not be read.
  Another was an answer cut at "dolphin," and one was a name not in the table.
  None of the send-back-off trials had this. I did not find out why empty
  replies happen; the likely place to look is whether the model ends its turn
  inside its thinking when it has seen its own earlier thinking.
- Also seen: in D, 3 of the 4 send-back-on misses had the model choose the
  number 42, so some of that task's difficulty is the model's choice of secret,
  not the sending.

**2. Does it change speed?** Yes, a lot where thinking is long, nothing where
it is short.
- A: about 5 times fewer tokens written (387 against 2132) and 12.4 s against
  53.2 s.
- D: about 5 times fewer tokens (582 against 3179) and 18.6 s against 83.1 s.
- B: no real change (275 against 292 tokens, 7.3 s against 7.7 s).
- C: no real change (310 against 316 tokens, 7.8 s against 8.3 s).
- Why: with send back off the model has no record of its earlier thinking, so it
  works out the same facts again at every question. With it on, it builds on
  what it already thought. The cost is a bigger prompt (A +38%, D +56%, B +13%,
  C +15% tokens sent), and for A and D a bigger prompt is still far cheaper than
  writing 5 times more.

**3. What thinking on in every request costs after tool results, against the
app's mixed rule** (send back off, the app's current behaviour, in brackets
when send back is on).
- B: +118 tokens per trial (+111) and +2.7 s (+2.3 s). Success 12/12 in both.
- C: +127 tokens (+133) and +2.7 s (+2.6 s). Success 12/12 against 12/12
  (11/12 against 11/12).
- So on these two small tool tasks thinking on after tool results costs about
  65-75% more tokens and about 50% more time, about 2.5 seconds per trial, and
  bought **no measurable quality**: they were already at the ceiling.

**4. Combined with the cache finding.**
- Reuse is high in every setting here (90% to 97%). Mixed is not worse than
  think on in these runs (B: 95% and 90% mixed, 90% and 95% think on; C: 95%
  and 92% mixed, 91% and 96% think on). The difference is small and not ordered.
- This does not contradict the earlier cache test, which isolated the problem:
  switching thinking on and off between requests changes the very start of the
  prompt, so the server re-reads most of it after a tool result. In these quality
  runs the cost of that switch did not show in the totals; I did not find out
  why (the tool chains were short, and the per-trial totals mix all requests).
  That earlier test is the number to go by for the switch itself.
- Sending thinking back raised reuse slightly in A and D (96-97% against 94%),
  but the effect is small because most of the prompt was already reused.

**5. Recommendation (a recommendation only, nothing was changed).**
- Template check result: the model's template does render sent thinking in the
  right place (before each answer or tool call), keeps the thinking of all
  earlier turns, and reads the field the app sends. So the app sends it the
  right way. Not sending it makes the model see earlier turns as "thought
  nothing".
- Thinking rule: keep thinking on in every request only if the user wants the
  extra reasoning; on these tasks it cost about 2.5 s and 65-75% more tokens
  per tool trial for no gain. The simplest safe default from this data is the
  app's mixed rule. Choose one rule and keep it constant within a chat, because
  the earlier cache test showed that switching mid-chat is the expensive part.
- Sending thinking back: it is a big speed win when the model thinks a lot and
  there are no tools (5 times faster here), and neutral on tool tasks. But the
  no-tool quality results leaned the wrong way (A 10/12, D 8/12) because of
  empty replies. I would leave it **off by default** until the empty replies are
  understood, and keep it as the Settings option. A repeat of D with more
  trials, and a look at why replies come back empty, are the two things that
  would settle it.

## What these tests cannot show

- One model on one server only.
- Four small tasks, all with a single correct answer; two of them already at
  12/12 in every setting, which leaves no room to see a benefit.
- Rule-based scoring only; it cannot judge answer style or usefulness.
- No coding tasks and no long chats (longest here: 10 requests, about 10,000
  prompt tokens). Effects on very long conversations are unknown.
- N=12 per setting: gaps of 3-4 trials are within luck, so the A and D drop
  with sending back is a hint, not a finding.
- Reruns were needed (A 5, B 5, C 10, D 9 across all settings) because of
  dropped connections; rerun trials are counted once, with the same settings.
