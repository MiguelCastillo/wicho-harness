// Routes for chat display preferences (Settings → Chat) and the agent's
// validation kind (Settings → Agent).

import { HttpError, type Route, readJson, sendJson } from "./http.ts";
import { type Preferences, load, save } from "../sessions/store.ts";
import { VALIDATION_KINDS, isValidationKind } from "../sessions/validationKinds.ts";
import type { PreferencesAnswer } from "../../shared/api.ts";

// Only known keys of the right type are saved, so a bad request can't put
// junk in settings.json.
const VALIDATORS: Record<keyof Preferences, (v: unknown) => boolean> = {
  showContextMeter: (v) => typeof v === "boolean",
  renderMarkdown: (v) => typeof v === "boolean",
  freshPlanSteps: (v) => typeof v === "boolean",
  showModelName: (v) => typeof v === "boolean",
  sendThinkingBack: (v) => typeof v === "boolean",
  thinkAllSteps: (v) => typeof v === "boolean",
  // One of the server's validation kinds, by id.
  answerValidation: isValidationKind,
  // A level name; "" clears it back to unset.
  reasoningEffort: (v) => typeof v === "string",
};

// The saved preferences with the server's list of validation kinds, which the
// page draws as it is (never saved in settings.json).
const answer = (preferences: Preferences): PreferencesAnswer => ({
  ...preferences,
  validationKinds: VALIDATION_KINDS.map((k) => ({ ...k })),
});

// Handles /api/preferences; returns false for anything else.
export async function preferenceRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "preferences" || parts.length !== 1) return false;

  if (method === "GET") {
    sendJson(res, 200, answer((await load()).preferences));
    return true;
  }

  // Partial update: send just the keys that changed.
  if (method === "PATCH") {
    const body = await readJson(req);
    const store = await load();
    for (const [key, value] of Object.entries(body)) {
      const valid = VALIDATORS[key as keyof Preferences];
      if (!valid?.(value)) throw new HttpError(400, `Invalid preference: ${key}`);
      if (key === "reasoningEffort" && value === "") delete store.preferences.reasoningEffort;
      else (store.preferences as any)[key] = value;
    }
    await save(store);
    sendJson(res, 200, answer(store.preferences));
    return true;
  }

  return false;
}
