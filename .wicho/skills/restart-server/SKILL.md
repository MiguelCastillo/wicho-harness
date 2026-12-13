---
name: restart-server
description: Use when asked to restart the app or the server, or to make a change take effect (a frontend-only change needs just a rebuild).
---
First decide whether a restart is needed. A change only inside `frontend/` needs none: run `npm run build:frontend` in the project folder and tell the user to reload their tabs (the app reads the built page on every request, and nothing is interrupted). A change in `backend/`, `shared/` (including `shared/harness/`) or the dependencies does. If unsure, restart.

Under the dev setup (`npm run dev`) there is no restart manager: the page reloads on file changes, and only the user stops and starts that server. In dev, restart nothing — the user handles it. Say which setup is running.

The restart belongs to the restart manager and the server, never to this chat: they rebuild, stop the old app and start the new one. Never kill the process, never start a second copy, and never call the manager yourself (curl or otherwise): it refuses any restart that doesn't come from the restart tool. The pages are told the progress by the server's event stream, so there is nothing to poll or wait for.

1. Say in one line what you were doing and why a restart is needed — after the call there is no more reply.
2. Call the `restart_wicho` tool with a `reason`. The user approves it first. Call it once, as the last thing in the reply, with no other tool calls after it.
3. When the restart is accepted the tool ends the reply by itself. Don't sleep, poll or check the server afterward: the restart waits for running replies to end, so anything more only holds it up.

If the tool answers with an `Error:`, tell the user plainly what it said and end the reply; don't retry and don't fall back to curl:

- **Restart already under way** — another restart is pending and covers this one. Ask for nothing else.
- **A restart belongs to the chat, not a plan step** — plan steps can't restart. Finish the step and say in its reply that wicho needs a restart.
- **Not started by the restart manager** — this wicho runs without `npm run prod` (for example under `npm run dev`), so it can't be restarted from here. Tell the user a restart is needed and that they do it.
- **The manager didn't answer** — the manager may not be running. Tell the user a restart is needed and that they do it.
- **The manager refused the secret** — the manager was probably started again since this server started. Tell the user a restart is needed and that they do it.
- **Any other status** — print the status and message the tool gave and tell the user a restart is needed.

If the user declines the approval, nothing is restarted; say so and stop.
