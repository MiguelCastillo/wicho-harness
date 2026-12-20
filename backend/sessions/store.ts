// The app's saved settings: llama servers, which tools are turned off,
// per-model options, and chat display preferences. Lives in
// <data folder>/settings.json, next to the saved sessions, readable only by you;
// only this server code touches it. The servers' API keys are not in that file:
// they are encrypted in <data folder>/.keys (see secrets.ts). A Connector has
// its `apiKey` in memory, filled in by load() and taken out again by save().

import { readFile } from "node:fs/promises";
import { mkdir, rename, writeAtomicBatched } from "../io/fs.ts";
import path from "node:path";
import { dataDir } from "../platform/dataDir.ts";
import { openKeys, sealKeys } from "../platform/secrets.ts";
import type { Experiments } from "../../shared/api.ts";
import { RULE_EFFECTS, type RuleEffect } from "../../shared/lib/permissions.ts";
import type { Effort, Kind } from "../../shared/types/index.ts";
import { DEFAULT_VERIFICATION, resolveVerification } from "./verificationKinds.ts";
import { DEFAULT_STEP_CHECK, resolveStepCheck } from "./stepCheckKinds.ts";

export interface Connector {
  id: string;
  name: string;
  url: string; // Server root, without /v1.
  apiKey: string;
  // What's on the other end, which decides the client, the key's header and
  // what else there is: "llama", a llama.cpp server, with its model manager
  // (backend/models/modelAdmin.ts); "anthropic", Anthropic's API; "basalt", a
  // local engine speaking llama.cpp's chat protocol, kept apart so llama.cpp's
  // settings don't show for it. Missing, from before there was a choice,
  // means "llama".
  kind?: Kind;
  // For a llama server, which API chat speaks to it: Anthropic's Messages
  // (/v1/messages) or OpenAI's Chat Completions (/v1/chat/completions).
  // llama.cpp serves both. Missing means "anthropic"; Anthropic's API is
  // always "anthropic".
  api?: Api;
  // The model chat starts with on this server, chosen on the getting-started
  // page or in Settings → Models. Not a secret. Missing means no choice yet.
  defaultModel?: string;
}

// Kind is defined once, in shared/types/chat.ts, and re-exported here: the
// backend's Connector and the shared one must never disagree on the kinds.
export type { Kind };
export type Api = "anthropic" | "openai";

// Which search provider web_search uses first. "brave", Brave's web-search API,
// with DuckDuckGo as the fallback when Brave fails; "duckduckgo", DuckDuckGo
// only. The key for Brave is not here: it is encrypted in <data folder>/.keys
// under BRAVE_KEY_ID, like the connectors' keys.
export type SearchProvider = "duckduckgo" | "brave";

// The fixed id the Brave key has in the encrypted keys file. It is not a
// connector: it has no name or address, only a key.
export const BRAVE_KEY_ID = "brave-search";

export interface Preferences {
  showContextMeter: boolean;
  // Formatting in messages; off shows the raw text.
  renderMarkdown: boolean;
  // The model's name in the line under a finished reply.
  showModelName: boolean;
  // How the agent verifies its own main-chat replies (Settings → Agent,
  // "Verification loop"): the id of a verification kind in
  // backend/sessions/verificationKinds.ts. "singleCheck" (one verification, at
  // most one verification correction; see
  // shared/harness/verification.ts) by default. An older file's
  // `answerValidation` (this key's earlier name) or boolean `checkChatAnswers`
  // is read once to choose it, then no longer written.
  answerVerification: string;
  // How each plan step is checked once its reply ends (Settings → Agent): the
  // id of a step check kind in backend/sessions/stepCheckKinds.ts. "modelCheck"
  // (a model answers with a report_step_check call) by default; a file without the key, or
  // with an id this version doesn't know, reads as that.
  stepCheck: string;
  // Smart trimming (Settings → Agent), one setting for chat replies and plan
  // steps: on, old tool results and thinking are cut back to notes as a
  // request grows; off, requests cut nothing. Read once when a run starts
  // (backend/sessions/runStart.ts). On by default; only a saved false turns it off.
  smartTrimming: boolean;
  // Record what wicho sends to model servers and what they answer (Settings →
  // Dev; backend/platform/wireRecording.ts). Off by default; a file without
  // it, or with anything but true, reads as off.
  recordWire: boolean;
}


// Features still being tried, each a switch that is off until the user turns
// it on (Settings → Models, "Experimental"). One named key each, so another is
// one more line in Experiments and in EXPERIMENT_DEFAULTS; a key this version doesn't
// know is left out when settings load, and an old file without a key gets its
// default.
// The type is in shared/connections/types.ts, where each connection reads it.
export const EXPERIMENT_DEFAULTS: Experiments = { progressNotes: false, planWorktrees: false };

// Options for one model, keyed by its id (e.g. "unsloth/Qwen3.5-9B-GGUF:Q4_K_M"),
// so they follow the model to any server that has it.
export interface ModelSettings {
  // llama.cpp's old Think switch. No longer read (thinkingLevel replaced it);
  // a value already in settings.json is left as it is.
  think?: boolean;
  // llama.cpp only: the thinking level, "default" or a level from the model's
  // template. Left out means None: no thinking.
  thinkingLevel?: string;
  // Claude only: how much effort it puts into a reply (output_config.effort).
  // Left out, nothing is sent and the model's own default applies.
  effort?: Effort;
}

export interface Store {
  connectors: Connector[];
  // The master switch in Settings → Tools: off, no tool is offered, and each
  // tool's own setting below is kept for when it goes back on.
  toolsEnabled: boolean;
  // Tools are on by default, so new ones show up enabled.
  disabledTools: string[];
  preferences: Preferences;
  experiments: Experiments;
  models: Record<string, ModelSettings>;
  // A command that checks a folder's code (a typecheck, tests), by the
  // folder's path; chat runs it after each plan step. See docs/guide.md,
  // "Running a plan".
  checkCommands: Record<string, string>;
  // The checks a merge must pass before the main branch moves (see
  // backend/work/integration.ts), run in order, each a name and a shell command.
  // Empty or missing means the default: the project's own test and build
  // scripts from package.json. Add more entries to run more checks.
  mergeChecks?: { name: string; command: string }[];
  // The persona a new chat starts with, by name (see backend/prompt/personas.ts). Not a
  // secret. A name that no longer exists falls back to Builder when it's used.
  defaultPersona: string;
  // The most tokens (input + output) to use in a day before the app warns.
  // 0 means no limit. It only warns; nothing is blocked (see backend/api/usageRoutes.ts).
  dailyTokenLimit: number;
  // Whether devices other than this computer may connect (Settings → Phone;
  // see backend/platform/lan.ts). Off until the user turns it on.
  otherDevices: boolean;
  // Which search provider web_search uses first (Settings → Tools, under the
  // web group). "duckduckgo" until the user picks Brave.
  searchProvider: SearchProvider;
  // The default effect for a command or file change no rule of the project's
  // permissions file covers (Settings → Tools): the project's rules sit on top
  // of it and override it for what they match. "ask" ships, so a project
  // always asks until the user chooses otherwise. It applies only to a project
  // whose file is there and parsed cleanly; a missing, unreadable or invalid
  // file always asks whatever this is (backend/sessions/permissions.ts).
  defaultPermissionsEffect: RuleEffect;
  // Brave's subscription key, in memory only: filled in by load() from
  // <data folder>/.keys and sealed back by save(). Never in settings.json.
  braveApiKey: string;
}

// Exported so the file tools can refuse to read it: it holds API keys.
export const SETTINGS_FILE = path.join(dataDir(), "settings.json");

// Where older versions kept settings: the folder the dev server started in.
const OLD_SETTINGS_FILE = path.resolve("settings.json");

// Moves settings from the old place, if there are any. True if it moved them.
async function moveOldSettings(): Promise<boolean> {
  await mkdir(path.dirname(SETTINGS_FILE), { recursive: true, mode: 0o700 }, { why: "settings.migrate" });
  try {
    await rename(OLD_SETTINGS_FILE, SETTINGS_FILE, { why: "settings.migrate" });
    return true;
  } catch (e: any) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
}

// A function, not a constant, so callers never share (and mutate) its arrays.
const empty = (): Store => ({
  connectors: [],
  toolsEnabled: true,
  disabledTools: [],
  preferences: { showContextMeter: true, renderMarkdown: true, showModelName: false, answerVerification: DEFAULT_VERIFICATION, stepCheck: DEFAULT_STEP_CHECK, smartTrimming: true, recordWire: false },
  experiments: { ...EXPERIMENT_DEFAULTS },
  models: {},
  checkCommands: {},
  defaultPersona: "Builder",
  dailyTokenLimit: 0,
  otherDevices: false,
  searchProvider: "duckduckgo",
  defaultPermissionsEffect: "ask",
  braveApiKey: "",
});

// Ids of connectors whose saved key wouldn't open when a store was loaded, by
// store: save() keeps their entries instead of erasing a key that is only
// locked (say, LLAMA_MUI_SECRET_KEY wasn't set this time).
const locked = new WeakMap<Store, string[]>();

// Settings from the file, before the keys are put back (and with any key an
// older version left in the file, which load() moves out).
async function readSettings(): Promise<any> {
  try {
    return JSON.parse(await readFile(SETTINGS_FILE, "utf8"));
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
  // Nothing in the data folder yet: bring over the old file, if there is one.
  return (await moveOldSettings()) ? readSettings() : null;
}

async function writeSettings(store: Store): Promise<void> {
  // The keys stay out of the file: the connectors' and Brave's.
  const bare = {
    ...store,
    connectors: store.connectors.map(({ apiKey: _key, ...c }) => c),
    braveApiKey: "",
  };
  await writeAtomicBatched(SETTINGS_FILE, JSON.stringify(bare, null, 2) + "\n", { mode: 0o600, dirMode: 0o700 }, { why: "settings.save" });
}

// Loads and saves run one at a time. Two requests at once would otherwise both
// move an old file's keys, or write the same temporary file.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

export const load = (): Promise<Store> => exclusive(loadNow);

async function loadNow(): Promise<Store> {
  const raw = await readSettings();
  if (!raw) return empty();
  const base = empty();
  // The recent working directories were briefly kept here; they have their own file now.
  delete raw.recentFolders;
  // Older versions kept an "active" connection here; each chat picks its own now.
  delete raw.activeId;
  // The dangerous-commands setting is gone: what a project wants asked or
  // refused lives in its own permissions rules file. A saved one is dropped on
  // load and never written again.
  delete raw.dangerousCommands;
  const connectors: any[] = Array.isArray(raw.connectors) ? raw.connectors : [];
  // Merge preferences key by key so ones added later get their defaults, and
  // keep only the keys this version knows (the defaults' keys). A preference
  // that was removed (showSteps, freshPlanSteps, stepContext, an old
  // verification key, the connector-wide reasoning effort) is so dropped on
  // load and never written again, with no per-key code to keep.
  const preferences = Object.fromEntries(
    Object.entries({ ...base.preferences, ...raw.preferences }).filter(([key]) => key in base.preferences),
  ) as unknown as Preferences;
  // The verification kind: a saved id (under its earlier name answerValidation
  // in an older file), or chosen from an even older file's checkChatAnswers
  // switch, read from the file as it was.
  preferences.answerVerification = resolveVerification(raw.preferences);
  // A step check id this version doesn't know reads as the model check.
  preferences.stepCheck = resolveStepCheck(raw.preferences);
  // Smart trimming is on unless the file says false.
  preferences.smartTrimming = preferences.smartTrimming !== false;
  // Recording is on only when the file says true; anything else reads as off.
  preferences.recordWire = preferences.recordWire === true;
  // Known experiments only, each a boolean; anything else in the file is dropped.
  const experiments = { ...EXPERIMENT_DEFAULTS };
  for (const key of Object.keys(EXPERIMENT_DEFAULTS) as (keyof Experiments)[]) {
    if (typeof raw.experiments?.[key] === "boolean") experiments[key] = raw.experiments[key];
  }
  const { keys, locked: lockedIds } = await openKeys();
  // Keys an older version left in the file: moved into .keys, read back to
  // check, and only then taken out of the file. They win over what .keys holds,
  // since only a version that didn't know about .keys could have written them.
  const legacy = connectors.filter((c) => typeof c.apiKey === "string" && c.apiKey);
  if (legacy.length > 0) {
    const merged = { ...keys, ...Object.fromEntries(legacy.map((c) => [c.id, c.apiKey])) };
    await sealKeys(merged, lockedIds);
    const back = (await openKeys()).keys;
    if (legacy.some((c) => back[c.id] !== c.apiKey)) throw new Error("Couldn't check the API keys after encrypting them; settings.json was left as it was.");
    Object.assign(keys, merged);
    await writeSettings({ ...base, ...raw, connectors, preferences, experiments });
  }
  // The search provider is a plain setting; anything but the known values
  // reads as the default.
  const searchProvider: SearchProvider = raw.searchProvider === "brave" ? "brave" : "duckduckgo";
  // The default permissions effect is one of the three effects; anything else
  // in the file reads as the default, ask.
  const defaultPermissionsEffect: RuleEffect = RULE_EFFECTS.includes(raw.defaultPermissionsEffect)
    ? raw.defaultPermissionsEffect
    : "ask";
  // A key an older version left in the file: sealed into .keys, read back to
  // check, and only then taken out of the file (writeSettings blanks it).
  const legacyBrave = typeof raw.braveApiKey === "string" && raw.braveApiKey;
  if (legacyBrave) {
    const merged = { ...keys, [BRAVE_KEY_ID]: legacyBrave };
    await sealKeys(merged, lockedIds);
    const back = (await openKeys()).keys;
    if (back[BRAVE_KEY_ID] !== legacyBrave) throw new Error("Couldn't check the Brave key after encrypting it; settings.json was left as it was.");
    keys[BRAVE_KEY_ID] = legacyBrave;
    await writeSettings({ ...base, ...raw, connectors, preferences, experiments });
  }
  const store: Store = {
    ...base,
    ...raw,
    connectors: connectors.map((c) => ({ ...c, apiKey: keys[c.id] ?? "" })),
    preferences,
    experiments,
    searchProvider,
    defaultPermissionsEffect,
    braveApiKey: keys[BRAVE_KEY_ID] ?? "",
  };
  locked.set(store, lockedIds);
  return store;
}

// Write-then-rename so a crash mid-write can't leave a truncated file. The keys
// are sealed first: a failure there leaves settings.json as it was.
export const save = (store: Store): Promise<void> => exclusive(() => saveNow(store));

async function saveNow(store: Store): Promise<void> {
  const keys = Object.fromEntries(store.connectors.filter((c) => c.apiKey).map((c) => [c.id, c.apiKey]));
  const ids = new Set(store.connectors.map((c) => c.id));
  if (store.braveApiKey) keys[BRAVE_KEY_ID] = store.braveApiKey;
  await sealKeys(keys, (locked.get(store) ?? []).filter((id) => ids.has(id) || id === BRAVE_KEY_ID));
  await writeSettings(store);
}
