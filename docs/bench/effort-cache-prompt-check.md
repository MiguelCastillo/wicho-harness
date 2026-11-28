# Does the start of the prompt stay the same when thinking is switched?

Rendered on the live server (http://192.168.1.76:9931, `POST /apply-template`,
model `ggml-org/Qwen3.8-27B-GGUF:Q4_K_M`). One short conversation: a system
message, a user question, an assistant tool call, a tool result, one tool
defined. Each effort level was rendered with thinking on and thinking off,
sent as `chat_template_kwargs` (`enable_thinking`, and `reasoning_effort`
except for "unset"). Nothing was changed in the app.

| Effort | First 600 characters identical (on vs off)? | Same text before the first difference | What differs |
|---|---|---|---|
| unset | No | 19 characters | thinking on adds the long "Reasoning effort is set to xhigh..." line at the very top |
| low | No | 19 characters | thinking on adds the short "Reasoning effort is set to low..." line at the top |
| medium | **Yes** | the whole thinking-on prompt (1449 of 1449 characters) | only the end: thinking off adds an empty thinking block after the last message |
| xhigh | No | 19 characters | same long line as unset |

## What this means

- At medium, the prompt with thinking on is an exact beginning of the prompt
  with thinking off. The server's cache works on the shared beginning, so
  switching thinking off after a tool result should let it reuse everything
  already read. This predicts the cache survives; it does not prove it. The
  timed runs (later steps) check it.
- At unset, low and xhigh the difference is at the very top (after 19
  characters), so a switch changes almost the whole prompt and the server
  would have to read it again.
- "Unset" and "xhigh" render the same, as found before.

## Limits

- One short conversation and one model; only the prompt text was compared,
  not the server's real cache behaviour.
- The comparison used the whole rendered text for the common-prefix count and
  the first 600 characters for the identical/not-identical column.
