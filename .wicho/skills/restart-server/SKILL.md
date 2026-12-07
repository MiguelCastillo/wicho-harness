---
name: restart-server
description: Use when asked to restart the app or the server, or to make a change take effect (a frontend-only change needs just a rebuild).
---
First decide whether a restart is needed. If the change is only inside `frontend/`, don't restart: run `npm run build:frontend` in the project folder and tell the user to reload their tabs (the app reads the built page on every request, and nothing is interrupted). A change in `backend/`, `shared/` (including `shared/harness/`) or the dependencies needs the restart below. If unsure, restart.

Restart through the restart manager. Never kill the process and never start a second copy: the manager stops the old app and starts a new one itself.

1. Find the manager's port. It listens on this computer only, at 127.0.0.1. The default port is 5170 and the environment variable MANAGER_PORT overrides it; the manager prints the port on its start-up line ("Restart manager listening on http://127.0.0.1:<port>"). Use the port this run actually uses, not a guess.
2. Check it before restarting:

   ```
   curl -s http://127.0.0.1:<port>/status
   ```

   It answers JSON: state (running, stopped, restarting or crashed), pid, startedAt, lastRestart and lastBuild. Note the current pid and startedAt, so the restart can be told apart later.
3. Send the restart:

   ```
   curl -s -i -X POST http://127.0.0.1:<port>/restart
   ```

   - 202 means the restart was accepted; the manager waits about 2 seconds, rebuilds the page, then restarts.
   - 409 means a restart is already going. Do not send another one; wait and go to step 4.
   - 403 means the call did not come from this computer. The manager only answers direct local calls, so it can't be restarted from another machine or through a proxy.
4. Wait, then read /status again and look for a new pid and a newer startedAt (and lastRestart). While it is restarting the state says restarting; after it finishes it should say running. If it says crashed, or lastBuild says the build was not ok, stop and report what the manager said rather than trying again.
5. Confirm the app answers on both protocols, each expecting 200:

   ```
   curl -sk --http2 https://localhost:<https port>/
   curl -sk --http1.1 https://localhost:<https port>/
   curl http://127.0.0.1:<http port>/
   ```

   The https port serves every interface and the plain http port this computer only; the defaults are HTTPS_PORT 5173 and HTTP_PORT 5172. Then tell the user in plain words that the restart finished and what the checks showed.

Under the dev setup (`npm run dev`) there is no restart manager at all: the page reloads on file changes and only the user stops and starts that server. Say which setup is running, and if it is dev, don't look for a manager or try to restart anything — the user stops and starts it themselves.