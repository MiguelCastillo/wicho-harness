# Does the model's template keep thinking that is sent back?

> File paths were updated to the current frontend/, backend/ and shared/ folders. Line numbers are from when this was written and may have moved.

Checked with the server's own "render this chat as a prompt" route (read-only,
nothing was generated), on ggml-org/Qwen3.8-27B-GGUF:Q4_K_M. The test chat had
two user turns and three kinds of assistant message: a plain answer with
thinking, a tool call with thinking, and a final answer after a tool result with
thinking. It was rendered three ways: thinking sent back with thinking on,
thinking removed with thinking on, and thinking sent back with thinking off.

## Result: the template does the right thing, so the tests can go on

1. **Sent thinking is rendered, in the right place.** Every earlier assistant
   turn gets a think block directly before its answer or its tool call
   (`<think>` ... `</think>`, then the answer or `<tool_call>`). That is the
   order the model writes them in.
2. **All earlier turns are kept**, not only the ones after the last user
   message. The thinking from the first user turn is still there.
3. **Size.** In this toy chat the three short thoughts added 78 characters
   (1916 vs 1838). Real size depends on how much the model thought; the earlier
   quality runs showed about 1,200 to 1,700 extra prompt tokens per trial.
4. **The field name is the one the template reads.** With the thinking field
   removed, every earlier turn is rendered with an empty think block
   (`<think>` blank line `</think>`) instead. So the field name is right, and
   not sending it means the model sees its earlier turns as "thought nothing".
5. **End of the prompt.**
   - Thinking on: ends with `<|im_start|>assistant` and `<think>`, so the model
     starts writing its thinking.
   - Thinking off: ends with `<think>`, a blank line, `</think>`, a blank line,
     so the model goes straight to the answer.

## One more thing the check showed

With thinking on, the template adds a line at the very top of the system
message ("Reasoning effort is set to xhigh. Please think carefully ...").
With thinking off that line is absent. So switching thinking on or off between
two requests changes the **start** of the prompt, and the server then cannot
reuse any of it. This is consistent with the earlier cache test, where mixing
on and off made the server re-read most of the prompt after tool results.

## What the code sends (quoted)

- `shared/connections/wires/completions.ts`, line 16: an assistant message with
  reasoning gets the field when sending back is on:
  `const thinking = sendThinking && m.role === "assistant" && m.reasoning ? { reasoning_content: m.reasoning } : {};`
- `shared/connections/llama.ts`, line 114: every request carries the switch:
  `fields: (options, purpose) => ({ chat_template_kwargs: { enable_thinking: thinks(options, purpose) } }),`
- `scripts/benchMessages.ts`: `buildWireMessages(messages, sendThinking)` maps
  each message through that same `toWire` with the sending-back flag.

The check request used the same two fields (`reasoning_content` on assistant
messages, `chat_template_kwargs.enable_thinking`).

## Excerpts of the rendered prompts (system part left out)

Thinking sent back, thinking on:

```
<|im_start|>assistant
<think>
THINK_A I pick 7 secretly.
</think>

Ready<|im_end|>
...
<|im_start|>assistant
<think>
THINK_B I should call lookup.
</think>

<tool_call> ... </tool_call><|im_end|>
...
<|im_start|>assistant
<think>
THINK_C result says 42.
</think>

The value is 42.<|im_end|>
<|im_start|>user
Is your number odd?<|im_end|>
<|im_start|>assistant
<think>
```

Thinking not sent, thinking on (every earlier turn):

```
<|im_start|>assistant
<think>

</think>

Ready<|im_end|>
```

Ends: thinking on `...<|im_start|>assistant\n<think>\n`; thinking off
`...<|im_start|>assistant\n<think>\n\n</think>\n\n`.

## What this does not show

One model and one template. The check shows what is put in the prompt, not
whether the model answers better because of it.
