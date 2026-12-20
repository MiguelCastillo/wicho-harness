// Routes for the app-wide default permissions effect (Settings → Tools): what
// happens to a command or file change no rule of the project's permissions
// file covers. GET reports the saved effect; PUT saves one of the three. The
// effect only applies to a project whose file is there and parsed cleanly —
// a missing, unreadable or invalid file always asks whatever this is
// (backend/sessions/permissions.ts).

import { HttpError, type Route, readJson, sendJson } from "./http.ts";
import { load, save } from "../sessions/store.ts";
import { RULE_EFFECTS, type RuleEffect } from "../../shared/lib/permissions.ts";

function parseEffect(v: unknown): RuleEffect {
  if (typeof v !== "string" || !RULE_EFFECTS.includes(v as RuleEffect)) {
    throw new HttpError(400, "The default effect must be one of: allow, ask, deny.");
  }
  return v as RuleEffect;
}

// Handles /api/permissions/default; returns false for anything else.
export async function permissionsRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "permissions" || parts.length !== 2 || parts[1] !== "default") return false;

  if (method === "GET") {
    sendJson(res, 200, { effect: (await load()).defaultPermissionsEffect });
    return true;
  }

  if (method === "PUT") {
    const body = await readJson(req);
    const effect = parseEffect(body.effect);
    const store = await load();
    store.defaultPermissionsEffect = effect;
    await save(store);
    sendJson(res, 200, { effect });
    return true;
  }

  return false;
}