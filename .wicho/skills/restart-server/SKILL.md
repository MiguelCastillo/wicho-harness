---
name: restart-server
description: Use when asked to restart the app or the server, or to make a change take effect (a frontend-only change needs just a rebuild).
---
First decide whether a restart is needed. A change only inside `frontend/` needs none: run `npm run build:frontend` in the project folder and tell the user to reload their tabs (the app reads the built page on every request, and nothing is interrupted). A change in `backend/`, `shared/` (including `shared/harness/`) or the dependencies does. If unsure, restart.

Under the dev setup (`npm run dev`) there is no restart manager: the page reloads on file changes, and only the user stops and starts that server. In dev, restart nothing — the user handles it. Say which setup is running.

The restart belongs to the restart manager and the server, never to this chat: they rebuild, stop the old app and start the new one. Never kill the process and never start a second copy. The pages are told the progress by the server's event stream: each restart event carries the state, when the restart was asked for, and how many replies are still in flight.

1. Find the manager's port. It listens on this computer only, at 127.0.0.1. The default is 5170 and the environment variable MANAGER_PORT overrides it; the manager prints the port on its start-up line ("Restart manager listening on http://127.0.0.1:<port>"). Use the port this run actually uses, not a guess.
2. Send the restart:

   ```
   curl -s -i -X POST http://127.0.0.1:<port>/restart
   ```

   - 202 — the restart was accepted.
   - 409 — a restart is already going; the one in progress covers this request, so send nothing else.
   - 403 — the call did not come from this computer. The manager only answers direct local calls, so it can't be restarted from another machine or through a proxy.
3. End your reply as soon as the request returns — the restart waits for this chat's reply to close, so anything done after the request holds the restart up. On 202, the reply is exactly one bold line: `**Restart request accepted**`. On any other answer, print the error and what to do; the list above says what each one means.