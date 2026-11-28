# Reasoning effort levels: what the code reads and what the live model does

> File paths were updated to the current frontend/, backend/ and shared/ folders. Line numbers are from when this was written and may have moved.

> **Note on the word "default".** In the runs here, "default"/"unset" means no effort sent at all, i.e. the model's own default (same prompt as xhigh). Since the app now defaults to medium where listed, the same run without --effort now tests medium. To repeat the old runs, pass --effort xhigh.

Checked on branch llama/effort-levels (from main), model
`ggml-org/Qwen3.8-27B-GGUF:Q4_K_M` on http://192.168.1.76:9931 (router build b12359).

## In the code (shared/connections/llama.ts, types.ts)

- `readProps` reads `chat_template_caps.reasoning_effort_levels` into
  `Capabilities.reasoningEffortLevels` (older field, still used).
- `readTemplate` reads the same list into `Capabilities.template.effortLevels`
  (only strings kept; unknown stays undefined).
- Nothing sends an effort yet. `fields()` returns only
  `{ chat_template_kwargs: { enable_thinking } }`; its 5th argument `prefs`
  feeds `thinks()` (thinkAllSteps). An existing test pins that
  `fields({ think: true, effort: "high" })` sends only `enable_thinking`
  (connections.test.ts), and `validate` drops Claude's `effort`.

## What the live model reports

`GET /props?model=<id>&autoload=false` gives
`reasoning_effort_levels: ["low","medium","xhigh"]` and
`supports_reasoning_effort: true`. (Plain `GET /props` on the router has no
template; the model id is needed.)

## Request field name

The template variable is `reasoning_effort`. Through `POST /apply-template`
(on a router the model goes in the body as `model`; the `?model=` query is
not enough) it is accepted both inside `chat_template_kwargs` and as a
top-level `reasoning_effort`, with the same result. The connector already
sends `chat_template_kwargs`, so the natural place is
`chat_template_kwargs.reasoning_effort`. Not yet checked: that the real chat
endpoint treats the top-level one the same (the render endpoint is not the
chat endpoint), which is another reason to prefer the kwargs form.

## Accepted values

The template accepts only `xhigh` (its default when unset), `medium`, `low`.
Any other value, e.g. `high`, makes the server answer 500 with
"Unexpected reasoning effort high. Supported types are xhigh (default),
medium, and low." So sending a value outside the model's own list breaks the
request, which is why the setting must be sent only when it is in the list.

## Rendered system message (thinking on), start of prompt

| Setting | System message starts with |
|---|---|
| unset | "Reasoning effort is set to xhigh. Please think carefully through the task, validate key assumptions, consider plausible alternatives, and prioritize correctness, consistency, and clarity in the final answer." then a blank line, then the chat's own system text |
| xhigh | same as unset |
| medium | no extra line at all; only the chat's own system text |
| low | "Reasoning effort is set to low. Keep your thinking brief and focused, moving directly to the conclusion without unnecessary elaboration." then the chat's own text |
| high | server error 500 |

Assistant turn ends with `<think>\n` in every thinking-on case.

## Thinking off

With `enable_thinking: false` the effort is ignored: no effort line, and the
turn ends `<think>\n\n</think>\n\n`, whatever `reasoning_effort` says.

## What this means

- Unset behaves as xhigh, so "unset" and "xhigh" are the same prompt.
- `medium` is the only level with no added line, so it is the same start as
  thinking off. Choosing it makes the prompt start identical whether thinking
  is on or off, which is what keeps the cache reusable when thinking is
  switched mid-chat. Worth measuring in the bench (step 3).
- `low` and `xhigh` add different lines, so changing between them mid-chat
  changes the prompt start and loses cache reuse, as thinking on/off does now.
- Numbers on time, tokens and quality are not measured here; that is step 3.

## Caveats

- The python urllib could not reach the server from this machine ("No route
  to host") while curl could; renders above were done with curl.
- Only the first ~380 characters of each rendered prompt were read.
