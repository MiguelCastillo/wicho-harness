// The restart manager's secret, held in memory for the restart tool. The
// manager makes it at its own start and hands it only to the app it starts,
// in WICHO_RESTART_SECRET (manager/main.ts); a restart call without it is
// refused (manager/http.ts). The app takes it once, at start (api/main.ts),
// and removes the variable: left in place, every command the server starts
// (a shell tool, git, the git hook's check) would inherit it, and a model
// could then restart the app with a bare call to the manager.
// The manager's port comes the same way, in WICHO_RESTART_PORT, and is taken
// away with it.
// With no manager (`npm run dev`, or the variable missing) there is no
// secret, and the restart tool has nothing to send.

import { RESTART_PORT_ENV, RESTART_SECRET_ENV, readManagerPort } from "../manager/main.ts";

let secret: string | undefined;
let port: number | undefined;

// Reads the secret and the manager's port from `env` into memory and deletes
// them there. Called once, at app start; an empty secret counts as none, and a
// missing or bad port as the manager's default.
export function takeRestartSecret(env: NodeJS.ProcessEnv = process.env): void {
  const value = env[RESTART_SECRET_ENV];
  const givenPort = env[RESTART_PORT_ENV];
  delete env[RESTART_SECRET_ENV];
  delete env[RESTART_PORT_ENV];
  secret = value ? value : undefined;
  port = secret ? readManagerPort({ MANAGER_PORT: givenPort }) : undefined;
}

// The secret taken at start, or undefined when no manager gave one.
export function restartSecret(): string | undefined {
  return secret;
}

// The port of the manager that gave the secret, or undefined with no secret.
export function restartManagerPort(): number | undefined {
  return port;
}
