# Fixtures: the effort-level question, as recorded

Copied byte for byte from the wire recording of chat
`419c3923-bea0-479e-b879-0863f6d224a4` (`~/.wicho/wire/<chat>/<request>/response.bin`,
captured 2026-12-19). Each `<request id>.response.sse` is that request's reply
body: an Anthropic Messages SSE stream on `/v1/messages`.

The conversation asked "check in your session file if you have an effort
level". These are the replies the model gave along the way — two turns looking
for the session file, one turn grepping it through `head` (the truncated
check), and the final turn claiming the effort level is "high" on every reply.
They are the raw material the scoring rules in `scripts/evalScoring.ts` are
tested against. Tests read only these copies, never the real data folder.