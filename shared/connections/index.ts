import type { Kind, Capabilities, ModelOptions } from "../types/index.ts";
import { anthropic } from "./anthropic.ts";
import { basalt } from "./basalt.ts";
import { llama } from "./llama.ts";
import { knobLevels, type Connection, type Experiments, type PreferenceRow } from "./types.ts";

export * from "./types.ts";
export { readCapabilities } from "./anthropic.ts";
export { readList, readProps } from "./llama.ts";

// Every vendor module, in the order the kind-less questions try them (the
// model list entry's shape, capabilitiesFromList) and in the order
// validateShape merges their answers. basalt is tried before llama.cpp: its
// list reader answers exactly what llama.cpp's reader answers for a
// llama.cpp-shaped entry (it borrows the modality reading) and adds the
// reasoning report only basalt servers send, so a basalt entry keeps its
// report instead of stopping at the borrowed reading. Built when asked, never
// at module load: index sits in an import cycle with the vendor modules'
// wires (see basalt.ts), so a module's object may not be evaluated yet when
// index.ts first runs; the references inside the functions below are read at
// call time, when every module has finished.
const vendorModules = (): Connection[] => [anthropic, basalt, llama];

// The module for a connection kind; "llama" when left out, as everywhere.
export const connection = (kind: Kind | undefined): Connection =>
  kind === "anthropic" ? anthropic : kind === "basalt" ? basalt : llama;

// What a server's health answer implies for the kind chosen in the add/edit
// form. basalt identifies itself in GET /health ("service": "basalt", read by
// the basalt module's isBasaltHealth); a plain llama.cpp server does not, so
// a health answer without that field reads as "llama" here. `serverKind` is
// undefined when the health endpoint said nothing (unreachable, a status that
// isn't 2xx, a body that isn't JSON): unknown removes the offer, never adds
// one. The offer is a suggestion the page draws for the user to confirm —
// detection suggests, the user decides, and the app never switches a kind by
// itself.
export function kindSwitchOffer(chosen: Kind, serverKind: Kind | undefined): Kind | undefined {
  if (!serverKind) return undefined;
  if (chosen === "llama" && serverKind === "basalt") return "basalt";
  if (chosen === "basalt" && serverKind === "llama") return "llama";
  return undefined;
}

// A settings object checked for shape only, when the connection isn't known:
// every kind's settings are kept.
export function validateShape(raw: unknown): ModelOptions {
  return vendorModules().reduce((out, m) => ({ ...out, ...m.validate(raw) }), {} as ModelOptions);
}

// The settings a message carries for a model: its saved settings, cut down to
// the knobs the model has now (a level saved for a model that takes no effort,
// or an older one, is left out, not sent).
// A thinking level is the exception: it is kept whenever the model has the
// thinking-level knob at all, even when the knob can't list it (a model not
// loaded lists no levels yet). Cutting it would silently turn thinking off;
// the connection's fields decide what of it is sent.
// `experiments` are the Experimental switches (Settings → Models); the
// connection adds the ones it knows, for this model, and ignores the rest.
export function optionsFor(kind: Kind | undefined, settings: ModelOptions | undefined, caps?: Capabilities, experiments?: Partial<Experiments>): ModelOptions {
  const out: ModelOptions = {};
  for (const knob of connection(kind).knobs(caps)) {
    if (knob.key === "think") out.think = settings?.think === true;
    else if (knob.key === "thinkingLevel") {
      if (typeof settings?.thinkingLevel === "string" && settings.thinkingLevel) out.thinkingLevel = settings.thinkingLevel;
    } else if (settings?.effort && knobLevels(knob).includes(settings.effort)) out.effort = settings.effort;
  }
  return connection(kind).withExperiments(out, experiments, caps);
}

// What a model list entry says about the model, whichever kind sent it: Claude's
// entries carry `capabilities`, llama.cpp's (and basalt's, which reads like
// llama.cpp's) an architecture. Each module reads its own shape; the first
// module that says something wins.
export const capabilitiesFromList = (entry: any): Capabilities | undefined => {
  for (const m of vendorModules()) {
    const caps = m.fromList(entry);
    if (caps) return caps;
  }
  return undefined;
};

// The preference rows of the connection kinds in the list, each key once, in
// the order the kinds first appear. A kind not in the list adds none, so a
// page with no llama connector has no llama rows. Unknown kinds: none.
export function preferenceRowsFor(kinds: readonly Kind[]): PreferenceRow[] {
  const seen = new Set<string>();
  const rows: PreferenceRow[] = [];
  for (const kind of new Set(kinds)) {
    for (const row of connection(kind).preferenceRows ?? []) {
      if (!seen.has(row.key)) rows.push(row);
      seen.add(row.key);
    }
  }
  return rows;
}
