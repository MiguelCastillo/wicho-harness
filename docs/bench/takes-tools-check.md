# takesTools check (read-only look, base main d6ecdd0)

> File paths were updated to the current frontend/, backend/ and shared/ folders. Line numbers are from when this was written and may have moved.

Question: what would it take to withhold tools from a model whose template says it
cannot take them, and does any real model like that exist?

## 1. How takesTools is read

`shared/connections/llama.ts` `readTemplate` (lines 87-103), line 93:

    if (typeof caps.supports_tools === "boolean") out.takesTools = caps.supports_tools;

- Server says true -> `takesTools: true`. Server says false -> `takesTools: false`.
- Field absent, not a boolean, no `chat_template_caps` block, or no /props answer ->
  `takesTools` is left out (undefined). Never false by default.
- `readProps` (line 60-69) puts the result in `Capabilities.template`. Type:
  `shared/connections/types.ts` line 91-92. Nothing in frontend/, shared/ or backend/ reads
  `takesTools` apart from tests (grep: only llama.ts, types.ts, tests, docs/guide.md:2090).
  (Corrected by the change that followed: the connector's `withholdsTools` now reads it; see docs/guide.md, "The template profile and the template bench".)

## 2. Every place tools enter a request

- `shared/agent/agent.ts:328` `tools: toolsOn ? toolDefinitions : undefined` in the
  request handed to `streamChat`, on every round. `toolsOn` comes from the page:
  `frontend/components/chat/Chat.tsx:1989` `toolContext.offered.length > 0` (the server's list of offered
  tools), passed to the agent at `frontend/components/chat/Chat.tsx:2332` and `3534`. Also
  `shared/agent/agent.ts:953-955` (a check run with a reduced tool list).
- `shared/api.ts` `streamChat` (about 1476-1486) passes `req.tools` on and counts the
  buckets with `countRequest` (line 1501-1505): tools bucket = size of `tools`, or the
  previous round's figure when this request has none (`previousTools`). So a request
  with no tools would keep showing the OLD tools figure if `toolsTokens` is passed
  along: step 2 must not pass `toolsTokens` when tools are withheld (or the meter
  would count tools that were never sent).
- Wires: `shared/connections/wires/completions.ts:100`
  `...(tools?.length ? { tools } : {})` (llama.cpp and OpenAI-style) and
  `shared/connections/wires/messages.ts:72` (Anthropic) plus its count plan (lines 31-40,
  `withTools`). The wire already sends no `tools` key when the list is empty.
- Text about tools in the system prompt: built on the SERVER, not in a wire:
  `backend/tools/tools.ts:235` `toolsSystemPrompt(..., withTools, ...)`, called at line 373-381
  with `offered.length > 0`. With `withTools` false it returns only the built-in rules,
  the user's rules and the project instructions; with true it adds "You have tools...",
  each tool group's instructions, the skills list, the home folder and the working
  directory line (lines 247-260). This text counts in the **system** bucket
  (and skills text in **skills**); only the JSON definitions count in **tools**.
  So withholding only at the wire would still leave "You have tools" text in the
  prompt. The server decides `offered` (`backend/tools/tools.ts:339`) without knowing the
  model, and the page sends the chat's model-free context request
  (`/api/tools/context`, api.ts ~780). The smallest honest place is therefore
  the agent's `toolsOn` decision plus (for the prompt text) the page's use of the
  system prompt; step 2 must choose and say which.
- Guard test: `everyRequestPieceHasABucket` is named in docs/guide.md:2579 and 3323
  and in AGENTS.md, but a search of all .ts/.tsx files found no test with that name
  (grep "HasABucket" in code: no hits). Step 2 should not rely on it existing; it needs
  its own bucket assertions.

## 3. How the page shows model notices

One mechanism exists, for images: `frontend/components/chat/Chat.tsx:3499`
`noImages={modelCapabilities?.images === false ? model : undefined}` (strict
`=== false`, so unknown shows nothing, same rule we want). `Composer` (line 3602+)
draws, at lines 3983-3992, a `Typography variant="caption" color="warning.main"
role="status"` line above the message box, only when images are pending or refused;
texts come from `unsentImages` / `refusedImages`. Lifecycle badges for models:
`frontend/components/chat/Chat.tsx:3208-3212` (`ModelBadgeIcons`, `lifecycleNote`) and
`frontend/components/models/ModelsSection.tsx:88-99` (vision icon, "info" colour). `modelCapabilities` is
at `frontend/components/chat/Chat.tsx:2003`. A tools notice can reuse the Composer's caption line the same
way, shown from a connector question on `modelCapabilities`.

## 4. What the live server says

Test server http://192.168.1.76:9931 (router). `GET /models` lists two models, both
`status.value: "loaded"` (none unloaded, server reachable):

- ggml-org/Qwen3.8-27B-GGUF:Q4_K_M
- unsloth/Qwen3.8-27B-GGUF:Q4_K_M

`GET /props?model=<id>&autoload=false` `chat_template_caps` for each (exact):

ggml-org: `{"supports_object_arguments": true, "supports_parallel_tool_calls": true,
"supports_preserve_reasoning": true, "supports_reasoning_effort": true,
"supports_string_content": true, "supports_system_role": true, "supports_tool_calls": true,
"supports_tools": true, "supports_typed_content": true, "reasoning_effort_levels":
["low","medium","xhigh"], "reasoning_effort_rejected": ["minimal","high","max"]}`

unsloth: same, except `"reasoning_effort_rejected": ["minimal","max"]`.

Both: `modalities` = `{"vision": true, "video": true, "audio": false}`.

## Verdict

No real model with `supports_tools: false` exists on this server (2 of 2 true). No
other server was asked. Behaviour for a model with takesTools false can therefore
be checked by fixtures only; it has never been seen against a real model, and it is
not known whether llama.cpp itself rejects, ignores or mishandles a `tools` field for
such a template.
