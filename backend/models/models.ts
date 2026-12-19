// Routes for per-model options (Settings → Models).

import { HttpError, type Route, readJson, sendJson } from "../api/http.ts";
import { type ModelSettings, load, save } from "../sessions/store.ts";
import { checkOptions } from "./modelOptions.ts";

// Nothing is set by default: no effort (the model's own default) and no
// thinking level (None, no thinking).
const DEFAULTS: ModelSettings = {};

// null or "" clears a setting.
const clears = (v: unknown) => v === null || v === "";

// Handles /api/model-settings; returns false for anything else.
export async function modelSettingRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "model-settings" || parts.length !== 1) return false;

  // Only models someone changed are listed; the rest use DEFAULTS.
  if (method === "GET") {
    sendJson(res, 200, { defaults: DEFAULTS, models: (await load()).models });
    return true;
  }

  // The model id goes in the body since it contains "/" and ":".
  if (method === "PATCH") {
    const { model, connectorId, ...changes } = await readJson(req);
    if (typeof model !== "string" || !model) throw new HttpError(400, "model is required");
    // null or "" clears effort (the model's own default applies) or the
    // thinking level (back to None).
    const clearEffort = clears(changes.effort);
    const clearLevel = clears(changes.thinkingLevel);
    // Checked by the connection the model is on (connectorId, when given):
    // its kind says which settings exist, and for Claude the model's own
    // capabilities say which effort levels. Without a connection, by shape.
    const checked = await checkOptions(typeof connectorId === "string" ? connectorId : undefined, model, {
      ...(!clearEffort && { effort: changes.effort }),
      ...(!clearLevel && { thinkingLevel: changes.thinkingLevel }),
    });
    // A setting the kind doesn't have is not saved, but was not an error to send;
    // one that was sent and is wrong threw above. An old `think` already in the
    // file is left as it was: nothing reads it and nothing rewrites it.
    const store = await load();
    const merged: ModelSettings = {
      ...DEFAULTS,
      ...store.models[model],
      ...(checked.effort !== undefined && { effort: checked.effort }),
      ...(checked.thinkingLevel !== undefined && { thinkingLevel: checked.thinkingLevel }),
    };
    if (clearEffort) delete merged.effort;
    if (clearLevel) delete merged.thinkingLevel;
    store.models[model] = merged;
    await save(store);
    sendJson(res, 200, merged);
    return true;
  }

  return false;
}
