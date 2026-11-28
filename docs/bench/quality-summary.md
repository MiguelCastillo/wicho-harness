# Does sending reasoning back improve answer quality?

Model ggml-org/Qwen3.8-27B-GGUF:Q4_K_M, through the app's own route. 12 trials per mode per probe, run in batches of 4 alternating off/on. Scoring is by fixed rules, no model judge. The 1-trial smoke files are kept but not counted.

## The two probes

**A, secret choice.** The model is given a table of 24 animals with 6 yes/no attributes, secretly picks one, answers 6 yes/no questions, then names the animal. It succeeds only if all 6 answers parse and all match the animal it names.

**B, lookup chain.** The model follows a 5-link chain with a lookup tool (plus a distractor key) and replies with the final random 3-digit number. It succeeds only if the number is right and the reply was not cut off.

## Results (successes out of 12)

| | reasoning off | reasoning sent back |
|---|---|---|
| A, secret choice | 12 / 12 | 11 / 12 |
| B, lookup chain | 12 / 12 | 12 / 12 |

Probe A's one failure (sent back, trial 3): one of the six replies came back empty, so it could not be parsed. Split of failures: 0 inconsistent with every animal, 0 revealed the wrong animal, 1 unparseable reply. The other five answers matched the revealed animal.

## Cost per trial (averages)

| | generated tokens | prompt tokens sent | wall time |
|---|---|---|---|
| A off | 2046 | 5020 | 52.6 s |
| A on | 320 | 6451 | 10.7 s |
| B off | 170 | 2620 | 5.0 s |
| B on | 167 | 2773 | 4.9 s |

On probe A, sending reasoning back produced about 6 times fewer generated tokens and about 5 times less time, while sending about 28% more prompt tokens. On probe B there is no real difference. The reason for the probe A gap was not tested. A likely explanation is that without the earlier reasoning the model re-works out its secret choice on every question, but that is a guess.

## Reruns

11 trials were rerun because of the connection error (socket 502 in about 2 ms): 1 in A off, 2 in B off, 8 in B on. No cut-off tool-call 500s. No trial ended cut off by the token limit. Reruns bunch up in B on, which means the server was flaky then, not that a mode is worse.

## Verdict

On quality, reasoning sent back is **equal** on this evidence: 12/12 vs 11/12 on A, 12/12 vs 12/12 on B. A one-trial gap is well inside luck (with N=12, a gap of up to 3-4 trials is within luck). The one failure was an empty reply, not a wrong or inconsistent answer. There is no sign of a quality gain, and no sign of a loss. Both modes are near the ceiling, so these probes cannot separate them; a larger N would not help much, since the probes are too easy. Harder probes would be needed to find a quality difference.

## What this test cannot show

- Only two small probes, both easy for this model.
- One model, one quantisation.
- Answers scored by rules, not by a person.
- Coding tasks and long multi-step chains are untested.
- Why probe A was faster with reasoning sent back is not established.

## Recommendation

On quality alone there is no evidence the extra tokens buy anything: both modes are essentially perfect. The token cost is real in prompts (about 6% to 28% more here, larger in earlier benches), but on probe A the saving in generated tokens and time was large and outweighed it. So the earlier speed picture is mixed: no gain in the live bench, a big gain in this probe where the model has to remember a private choice. Sending reasoning back looks worth keeping as an option for tasks that depend on remembering private reasoning, and not worth making the default for quality reasons. Confirming that needs a harder quality probe.

Merging to main and restarting the stable server wait for the user.
