// basalt: a local inference engine that speaks llama.cpp's chat protocol
// (GET /health answers {"service": "basalt", ...}; its model list and /props
// read like llama.cpp's). It borrows the llama.cpp chat handling from the
// llama module — the wires, the model-list and /props reading, the request
// fields — and brings its own preference rows and validate, so its own
// options attach here and the Settings pages can gate rows per kind.
// Basalt specifics live in this module; shared code never checks a
// vendor's field.
//
// The management features (sleep/wake, load/unload, VRAM, cache clear,
// metrics — endpoints confirmed in the server's /openapi.json) are a later
// layer and are not built here. Detection of a basalt server reads its GET
// /health answer: the pure check is `isBasaltHealth` below, the network read
// is the backend's probe (backend/models/connectors.ts), which asks this
// module and uses its answer, never checking the field itself.
//
// Why the borrowed members are getters: this module sits in an import cycle
// (index → basalt → llama → wires → completions → index), so the llama
// module's `llama` object is not evaluated yet when basalt.ts first runs.
// Reading a member here and now would capture undefined; the getters read
// it when it is asked, by which time every module has finished. The
// readList/readProps references are fine as they are: function declarations
// are hoisted, initialized before any module evaluates.

import { llama, readList, readProps, validateLlamaOptions } from "./llama.ts";
import type { Connection } from "./types.ts";
import type { ModelOptions } from "../types/index.ts";

// basalt identifies itself in the answer to GET /health:
// {"service": "basalt", ...}. A plain llama.cpp server's health answer has no
// such field. Pure, like the rest of the module: it reads an answer, does no
// I/O. The server's probe asks this and uses the answer (the repo's rule:
// vendor behaviour lives in the vendor's module).
export const isBasaltHealth = (body: unknown): boolean =>
  typeof body === "object" && body !== null && (body as { service?: unknown }).service === "basalt";

// Its own settings check, for now the same rules llama.cpp's are (it shows
// llama's knobs, so it keeps the thinking level they save): thinkingLevel is
// text; the old Think, Claude's effort and any other key are dropped, not
// refused. A basalt-only option adds its key here (and a row in
// `preferenceRows`).
function validateBasalt(raw: unknown): ModelOptions {
  return validateLlamaOptions(raw);
}

export const basalt: Connection = {
  // The chat handling is llama.cpp's, borrowed member by member (imported,
  // never copied), so the two can't drift: when the Connection interface
  // grows, this literal fails to type-check and basalt decides what it does.
  get wire() {
    return llama.wire;
  },
  get needsCapabilities() {
    return llama.needsCapabilities;
  },
  get capabilitiesPath() {
    return llama.capabilitiesPath;
  },
  get listsModel() {
    return llama.listsModel;
  },
  fromList: readList,
  fromAnswer: readProps,

  // Its own rows, empty for now: the attachment point for basalt-only
  // options (the management layer above). With no rows here, a list of
  // connectors with basalt only shows no llama rows, and vice versa.
  preferenceRows: [],

  get knobs() {
    return llama.knobs;
  },
  // It shows llama's thinking dropdown, so its Default sends what llama's does.
  get defaultLevel() {
    return llama.defaultLevel;
  },
  validate: validateBasalt,
  get fields() {
    return llama.fields;
  },
  get headers() {
    return llama.headers;
  },
  get withExperiments() {
    return llama.withExperiments;
  },
  get clearsToolResultsHere() {
    return llama.clearsToolResultsHere;
  },
  get accountClearing() {
    return llama.accountClearing;
  },
  get countPlan() {
    return llama.countPlan;
  },
  get sentChars() {
    return llama.sentChars;
  },
  get requestText() {
    return llama.requestText;
  },
  get maxRetries() {
    return llama.maxRetries;
  },
  get errorMessage() {
    return llama.errorMessage;
  },
  get classifyThinking() {
    return llama.classifyThinking;
  },
  get thinkingAsked() {
    return llama.thinkingAsked;
  },
  get effortSent() {
    return llama.effortSent;
  },
  get streamsThinking() {
    return llama.streamsThinking;
  },
  get sendsThinkingBack() {
    return llama.sendsThinkingBack;
  },
  get thinkingBack() {
    return llama.thinkingBack;
  },
  get withholdsTools() {
    return llama.withholdsTools;
  },
};