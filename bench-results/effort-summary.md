# Does the reasoning effort setting change speed or quality?

> **Note on the word "default".** In the runs here, "default"/"unset" means no effort sent at all, i.e. the model's own default (same prompt as xhigh). Since the app now defaults to medium where listed, the same run without --effort now tests medium. To repeat the old runs, pass --effort xhigh.

Model ggml-org/Qwen3.8-27B-GGUF:Q4_K_M, through the app's own route, thinking on (the app's normal rule), reasoning not sent back. The effort is given to the llama connector as the user's preference; the connector sends it only because the model's template lists it. The model lists three levels: low, medium, xhigh (see effort-levels-check.md). "default" means no effort setting at all. Scoring is by fixed rules, no model judge.

Order of the run: three rounds; in each round every probe ran at the four settings back to back (default, low, medium, xhigh), so a slow stretch of the server hits all settings alike. Per setting: probe E 12 trials, probes A, B, C, D 6 trials each. 60 result files `quality-<probe>-app-off-effort-<level>-<date>.json` (dated 2026-11-24, 09:45 to 10:57 UTC). No trial was lost to a connection error.

## The probes

A secret animal (6 questions), B lookup chain with a tool, C binary search with a tool, D two secrets (animal and number, 8 questions): all four existed before. **E is new and is the harder one**: eight steps of arithmetic on big numbers (multiply by a 3-digit number, add, subtract, remainder by a 5-digit number), no tool, one wrong digit anywhere gives a wrong final number. It was made harder after a first version (2-digit multipliers) was answered right 4 of 4 in about 500 tokens.

## Results (successes / trials, average per trial)

| Probe | Setting | Right | Generated tokens | Time | Prompt tokens sent | Cache reused |
|---|---|---|---|---|---|---|
| E (hard) | default | 12/12 | 1157 | 25.0 s | 198 | n/a (one request) |
| E | low | 11/12 | 1012 | 20.9 s | 186 | n/a |
| E | medium | 12/12 | 1129 | 23.1 s | 156 | n/a |
| E | xhigh | 12/12 | 1305 | 28.3 s | 198 | n/a |
| D | default | 5/6 | 4256 | 111.9 s | 6829 | 91% |
| D | low | 6/6 | 2631 | 60.8 s | 6710 | 91% |
| D | medium | 6/6 | 2825 | 65.1 s | 6412 | 90% |
| D | xhigh | 6/6 | 3509 | 91.5 s | 6830 | 91% |
| A | default | 6/6 | 1886 | 48.8 s | 5020 | 93% |
| A | low | 6/6 | 1199 | 29.2 s | 4924 | 89% |
| A | medium | 6/6 | 1782 | 41.7 s | 4684 | 89% |
| A | xhigh | 6/6 | 1622 | 42.5 s | 5020 | 91% |
| C | default | 5/6 | 162 | 5.3 s | 2820 | 82% |
| C | low | 6/6 | 185 | 5.5 s | 3149 | 90% |
| C | medium | 6/6 | 171 | 5.3 s | 3338 | 94% |
| C | xhigh | 5/6 | 202 | 5.9 s | 3478 | 96% |
| B | default | 6/6 | 167 | 5.1 s | 2620 | 87% |
| B | low | 6/6 | 163 | 4.9 s | 2608 | 90% |
| B | medium | 6/6 | 154 | 4.6 s | 2582 | 93% |
| B | xhigh | 6/6 | 168 | 5.0 s | 2620 | 96% |

Totals over all five probes (36 trials per setting): default 34, low 35, medium 36, xhigh 35.

Failures: D default, one reply that could not be read as yes/no; C default and C xhigh, one wrong number each; E low, one wrong number. No trial was cut off.

"Cache reused" is the share of prompt tokens the server took from its cache within one run (the setting is the same all through the run). For E it is meaningless: each trial is a single new request. The prompt sizes show what the template does: default and xhigh send the identical prompt (198 for E), low is a little shorter (186), medium shortest (156) because it has no effort line at all.

## Plain conclusions

1. **Quality: no difference we can see.** 34, 35, 36 and 35 right out of 36. The gaps are one or two trials, and the failures are spread over four different probes and settings with no pattern. Even the hard probe E gave 11 or 12 of 12 at every setting. These probes cannot tell the settings apart on quality; a harder or a different kind of task would be needed.
2. **Time and tokens: low and medium think less, on the tasks where the model thinks a lot.** On D, low used 38% fewer tokens than default (2631 vs 4256) and medium 34% fewer; on A, low 36% fewer, medium 6% fewer; on E, low 13% fewer, medium 2% fewer. On the tool tasks B and C (short answers, about 160 tokens) nothing changes.
3. **xhigh is the same as default**, as expected: the template treats an unset effort as xhigh and sends the same prompt. The gaps between those two rows (D 112 s vs 92 s, A 49 s vs 43 s, E 25 s vs 28 s) are therefore the size of plain run-to-run noise: roughly 10 to 20%, and up to 20% on D.
4. **Cache reuse inside a run is the same** at every setting (89 to 96%; the 82% for C default is one noisy batch). This bench keeps the setting constant, so it does not measure what happens when the setting is switched in the middle of a chat. The template check shows that low, medium and unset put different text (or none) at the very start of the system message, so switching mid-chat would make the server re-read the whole prompt once. That is expected from the prompt, not measured here.

## What is within luck

- Every success-count gap (all of them are 1 trial out of 6 or 12).
- Any time gap smaller than about 20%, including everything between default and xhigh, and medium against default on E and A.
- The ordering of low, medium and xhigh on C and B.

What is probably real: low is faster than default on D (about 46% less time) and A (about 40%), because it also uses clearly fewer tokens there and low is lower on all three thinking-heavy probes (E, D, A). With only 6 to 12 trials per cell and 20% noise the size of the gain is rough: "low saves roughly a third of the thinking on long tasks" is as far as this goes.

## What this test cannot show

- Quality on tasks harder than these (the harder probe E was still answered right almost every time), or on non-puzzle work such as writing or code.
- The cost of switching the effort during a chat (not run).
- Anything about other models: the levels and the prompt text belong to this model's template.
