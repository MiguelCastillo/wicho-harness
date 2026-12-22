import { describe, expect, it } from "vitest";
import { connection, kindSwitchOffer, optionsFor, preferenceRowsFor, validateShape, type ChoiceKnob } from "../connections/index";
import { anthropic } from "../connections/anthropic";
import { basalt, isBasaltHealth } from "../connections/basalt";
import { llama, readList } from "../connections/llama";
import { InvalidOptions } from "../connections/types";
import { BASALT_LIST_ENTRY, BASALT_PROPS, LIST_ENTRY, MODELS, PLAIN_PROPS, QWEN_PROPS } from "./capabilityFixtures";
import type { Purpose } from "../types/index";

// basalt's vendor module (shared/connections/basalt.ts): registered as its
// own kind, borrowing the llama.cpp chat handling from the llama module, and
// owning its preference rows (empty for now) and its validate. The gating
// half of the borrowing: a list of basalt-only connectors shows no llama
// rows on Settings, and a llama-only list shows none of basalt's.

describe("basalt's module is registered", () => {
  it("connection('basalt') returns it, and the other kinds keep theirs", () => {
    expect(connection("basalt")).toBe(basalt);
    expect(connection("llama")).toBe(llama);
    expect(connection("anthropic")).toBe(anthropic);
    expect(connection(undefined)).toBe(llama);
  });
});

describe("basalt borrows the llama.cpp chat handling, not copies it", () => {
  it("picks the same wires for the same APIs", () => {
    expect(basalt.wire).toBe(llama.wire);
  });
  it("asks at /props without loading the model, and lists models by exact id", () => {
    expect(basalt.capabilitiesPath("a/b:Q4")).toBe("/props?model=a%2Fb%3AQ4&autoload=false");
    expect(basalt.listsModel([{ id: "m" }], "m")).toBe(true);
    expect(basalt.listsModel([{ id: "m" }], "x")).toBe(false);
  });
  it("reads a llama.cpp-shaped list entry's modalities the same way, but never decides thinking from template text", () => {
    // No reasoning field on the entry: the modality reading is llama.cpp's,
    // so the answer is readList's, and thinking stays unknown.
    expect(basalt.fromList(LIST_ENTRY)).toEqual(readList(LIST_ENTRY));
    // /props is where the borrowed reader went wrong: it read the template
    // text for "enable_thinking". basalt's own reader does not, on any
    // answer: what the list said stands, and silence stays unknown.
    expect(basalt.fromAnswer(QWEN_PROPS)?.thinking).toBeUndefined();
    expect(basalt.fromAnswer(PLAIN_PROPS, { adaptiveThinking: false, efforts: [], images: true, thinking: true })?.thinking).toBe(true);
  });
  it("sends the llama.cpp field shape, with thinking derived from the saved effort", () => {
    // The shape is llama.cpp's (chat_template_kwargs, so the borrowed wires
    // and readers work): a level saved for basalt sends exactly what the
    // same level sent for llama.cpp.
    const caps = basalt.fromList(BASALT_LIST_ENTRY); // the native report: max, high, low, none
    const reply: Purpose = { kind: "reply", round: 0 };
    for (const level of ["max", "high", "low"] as const) {
      expect(basalt.fields({ effort: level }, reply, caps)).toEqual(llama.fields({ thinkingLevel: level }, reply, caps));
    }
    const kw = (options: object | undefined, purpose: Purpose) =>
      (basalt.fields(options as never, purpose, caps) as any).chat_template_kwargs;
    // A level thinks on every round of a reply, but never in the background
    // (llama.cpp's rule, borrowed).
    expect(kw({ effort: "high" }, { kind: "planStep", round: 2 })).toEqual({ enable_thinking: true, reasoning_effort: "high" });
    expect(kw({ effort: "high" }, { kind: "background" })).toEqual({ enable_thinking: false });
    // None (the setting left out) or nothing saved leaves thinking off —
    // the request side's default. An older saved "none" is None too.
    expect(kw({}, reply)).toEqual({ enable_thinking: false });
    expect(kw(undefined, reply)).toEqual({ enable_thinking: false });
    expect(kw({ effort: "none" }, reply)).toEqual({ enable_thinking: false });
    // A level the report doesn't list still thinks, with no level sent.
    expect(kw({ effort: "medium" }, reply)).toEqual({ enable_thinking: true });
  });
});

describe("basalt reads its own reasoning report", () => {
  // The recorded shapes (capabilityFixtures) are a basalt 0.9.0 server's
  // real answers. The bug they fix: the borrowed llama readers decided
  // "does it think" by looking for "enable_thinking" in the chat template,
  // and basalt's chat_template is a description of a Python file, so
  // thinking came out false and the Think switch and the effort row hid.

  it("the list entry's reasoning says the model thinks, with the native effort levels and the default", () => {
    const caps = basalt.fromList(BASALT_LIST_ENTRY);
    expect(caps?.thinking).toBe(true);
    expect(caps?.template?.effortLevels).toEqual(["max", "high", "low", "none"]);
    expect(caps?.defaultEffort).toBe("high");
    expect(caps?.images).toBe(false); // architecture.input_modalities: ["text"]
  });

  it("an entry with no reasoning field leaves thinking unknown, and one that says nothing reads nothing", () => {
    expect(basalt.fromList({ id: "x", architecture: { input_modalities: ["text"] } })?.thinking).toBeUndefined();
    expect(basalt.fromList({ id: "x" })).toBeUndefined();
  });

  it("reasoning without modalities still reads, and a malformed list leaves thinking unknown", () => {
    expect(basalt.fromList({ reasoning: { supported_efforts: ["low", 3] } })).toMatchObject({
      thinking: true,
      template: { effortLevels: ["low"] },
    });
    expect(basalt.fromList({ reasoning: { supported_efforts: "high" } })?.thinking).toBeUndefined();
  });

  it("the effort dropdown is the only knob on a basalt row, with the model's native levels", () => {
    const caps = basalt.fromList(BASALT_LIST_ENTRY);
    // No Think switch: "None" in the effort dropdown is how thinking is
    // turned off, so the row carries the one knob the shared dropdown draws.
    expect(basalt.knobs(caps).map((k) => k.key)).toEqual(["effort"]);
    // The entries: None first — value "" (the setting left out, tagged
    // "off"), so an unsaved row shows None and picking None leaves the
    // setting out — then the model's native levels in the order the server
    // advertises them, first letter capitalized, tagged "level". The native
    // "none" is not listed again (None is it), and there is no "Default"
    // entry, which is not basalt's.
    const knob = basalt.knobs(caps).find((k) => k.key === "effort") as ChoiceKnob | undefined;
    expect(knob?.entries).toEqual([
      { value: "", label: "None", meaning: "off" },
      { value: "max", label: "Max", meaning: "level" },
      { value: "high", label: "High", meaning: "level" },
      { value: "low", label: "Low", meaning: "level" },
    ]);
    // The help says how thinking turns off.
    expect(knob?.help).toMatch(/None turns thinking off/);
  });

  it("an entry that reported no reasoning gets no knob at all", () => {
    const caps = basalt.fromList({ id: "x", architecture: { input_modalities: ["text"] } });
    // No levels: no effort select, and the Think knob is filtered out.
    expect(basalt.knobs(caps)).toEqual([]);
    // Unknown capabilities offer nothing: no knob at all.
    expect(basalt.knobs(undefined)).toEqual([]);
  });

  it("a model known not to think gets no knob either, levels or not", () => {
    const caps = { ...basalt.fromList(BASALT_LIST_ENTRY)!, thinking: false };
    expect(basalt.knobs(caps)).toEqual([]);
  });

  it("/props keeps what the list reported, and reads its own structured answers", () => {
    const caps = basalt.fromAnswer(BASALT_PROPS, basalt.fromList(BASALT_LIST_ENTRY));
    // The reasoning facts survive: /props holds no reasoning report, and the
    // chat_template is a file description with no "enable_thinking".
    expect(caps?.thinking).toBe(true);
    expect(caps?.template?.effortLevels).toEqual(["max", "high", "low", "none"]);
    expect(caps?.defaultEffort).toBe("high");
    // What /props does say is read: the modalities and the structured caps.
    expect(caps?.images).toBe(false); // modalities.vision
    expect(caps?.template?.keepsThinking).toBe(true); // supports_preserve_reasoning
    expect(caps?.template?.takesTools).toBe(true); // supports_tool_calls
    expect(caps?.template?.parallelToolCalls).toBe(true);
    expect(caps?.template?.systemRole).toBe(true);
  });

  it("/props alone cannot say whether the model thinks, and unknown offers no knob", () => {
    const caps = basalt.fromAnswer(BASALT_PROPS);
    expect(caps?.thinking).toBeUndefined();
    // No levels and no Think knob on basalt rows: unknown leaves the row bare.
    expect(basalt.knobs(caps)).toEqual([]);
  });
});

describe("basalt's own preference rows are empty for now", () => {
  it("the module owns none, so no row can come from a basalt connector", () => {
    expect(basalt.preferenceRows).toEqual([]);
  });
  // llama owns none either now: the thinking level is set per model.
  it("no list of kinds shows a row", () => {
    expect(preferenceRowsFor(["basalt"])).toEqual([]);
    expect(preferenceRowsFor(["basalt", "anthropic"])).toEqual([]);
    expect(preferenceRowsFor(["llama", "basalt"])).toEqual([]);
    expect(preferenceRowsFor(["basalt", "llama"])).toEqual([]);
  });
});

describe("basalt's own validate", () => {
  it("keeps the effort and drops what is not basalt's, the old Think and level included", () => {
    expect(basalt.validate({ effort: "high", think: true, thinkingLevel: "low", progressNotes: true })).toEqual({ effort: "high" });
    expect(basalt.validate({})).toEqual({});
    expect(basalt.validate(undefined)).toEqual({});
  });
  it("refuses an effort that isn't a level", () => {
    expect(() => basalt.validate({ effort: 3 })).toThrow(/effort must/);
  });
  it("keeps an effort the model's native report lists, including 'none'", () => {
    const caps = basalt.fromList(BASALT_LIST_ENTRY);
    // The old Think is dropped beside the kept effort.
    expect(basalt.validate({ think: true, effort: "high" }, caps)).toEqual({ effort: "high" });
    expect(basalt.validate({ effort: "none" }, caps)).toEqual({ effort: "none" });
  });
  it("accepts every entry the effort dropdown gives", () => {
    const caps = basalt.fromList(BASALT_LIST_ENTRY);
    const knob = basalt.knobs(caps).find((k) => k.key === "effort") as ChoiceKnob;
    // The None entry: the setting left out reads as None, never a refusal —
    // empty is None, the way llama.cpp's validateLlamaOptions reads an empty
    // thinkingLevel (main's reworked thinking handling).
    expect(basalt.validate({ effort: "" }, caps)).toEqual({});
    expect(basalt.validate({ effort: "" })).toEqual({});
    // Every level entry is one the model's own report lists.
    for (const entry of knob.entries.filter((e) => e.meaning === "level")) {
      expect(basalt.validate({ effort: entry.value }, caps)).toEqual({ effort: entry.value });
    }
  });
  it("refuses a level the model doesn't take, saying what it takes", () => {
    const caps = basalt.fromList(BASALT_LIST_ENTRY);
    // The server takes "medium" too, but the report doesn't list it: the saved
    // level is one the model advertises, not one it happens to accept.
    expect(() => basalt.validate({ effort: "medium" }, caps)).toThrow(/doesn't take effort medium/);
    expect(() => basalt.validate({ effort: "medium" }, caps)).toThrow(/takes: max, high, low, none/);
  });
  it("refuses an effort for a model that reported no efforts, keeps one when caps are unknown, and shapes the rest", () => {
    const caps = basalt.fromList({ id: "x", architecture: { input_modalities: ["text"] } });
    expect(() => basalt.validate({ effort: "low" }, caps)).toThrow(/no effort setting/);
    // A failed ask is no reason to refuse: the value is kept as sent, and the
    // request leaves it out (optionsFor offers no effort knob without caps).
    expect(basalt.validate({ effort: "low" })).toEqual({ effort: "low" });
    expect(() => basalt.validate({ effort: 3 })).toThrow(/effort must/);
  });
  it("is shape-checked like every kind's when the connection isn't known", () => {
    expect(validateShape({ thinkingLevel: "default", think: true, effort: "low", other: 1 })).toEqual({ thinkingLevel: "default", effort: "low" });
    expect(() => validateShape({ thinkingLevel: 1 })).toThrow(InvalidOptions);
  });
});

describe("the settings a basalt message carries", () => {
  it("carries the effort when the model's native list has it, and drops it when it doesn't", () => {
    const caps = basalt.fromList(BASALT_LIST_ENTRY);
    // No Think knob on a basalt row, so optionsFor carries no think: the
    // fields wrapper derives it from the effort (see above).
    expect(optionsFor("basalt", { think: true, effort: "high" }, caps)).toEqual({ effort: "high" });
    // None is the setting left out (the "" entry, tagged "off", never saved),
    // so nothing rides along and the fields wrapper sends thinking off.
    expect(optionsFor("basalt", {}, caps)).toEqual({});
    // A level the model doesn't list is left out, not sent and not swapped.
    expect(optionsFor("basalt", { think: true, effort: "medium" }, caps)).toEqual({});
    // Unknown caps offer no effort knob, so a saved effort is left out.
    expect(optionsFor("basalt", { effort: "high" })).toEqual({});
  });
});

describe("each module reads the entries of its own kind", () => {
  it("reads Claude's entries under Claude's kind", () => {
    expect(connection("anthropic").fromList(MODELS["claude-sonnet-5-5"])?.contextSize).toBe(1000000);
  });
  it("reads llama.cpp-shaped entries under llama.cpp's kind", () => {
    expect(connection("llama").fromList(LIST_ENTRY)).toMatchObject({ images: true, video: true });
    expect(connection("llama").fromList({ id: "x" })).toBeUndefined();
  });
  it("reads a basalt entry's own reasoning report under basalt's kind", () => {
    const caps = connection("basalt").fromList(BASALT_LIST_ENTRY);
    expect(caps?.thinking).toBe(true);
    expect(caps?.template?.effortLevels).toEqual(["max", "high", "low", "none"]);
    expect(caps?.defaultEffort).toBe("high");
  });
  it("never lets one kind read another's: a basalt entry under llama.cpp's kind keeps no reasoning report", () => {
    // The collision the old kind-less loop lost to: basalt's entries look
    // like llama.cpp's, so the loop handed them to llama's reader first and
    // the native report was dropped. Reading is by kind now (readModels),
    // and each module's reading of the entry is pinned here.
    expect(connection("llama").fromList(BASALT_LIST_ENTRY)?.thinking).toBeUndefined();
    expect(connection("llama").fromList(BASALT_LIST_ENTRY)).toEqual(llama.fromList(BASALT_LIST_ENTRY));
  });
});

describe("basalt's own management paths", () => {
  // Confirmed in the server's /openapi.json: the list lives at /v1/models,
  // loading and unloading at /v1/load and /v1/unload (ControlRequest, a
  // {model} body). The backend's model-admin routes ask these (never the
  // hardcoded llama.cpp paths) and refuse what is left out.
  it("lists at /v1/models and loads and unloads at /v1/load and /v1/unload", () => {
    expect(basalt.admin).toEqual({ list: "/v1/models", load: "/v1/load", unload: "/v1/unload" });
  });
  it("has no download, no delete and no event stream, so those are left out", () => {
    expect(basalt.admin?.download).toBeUndefined();
    expect(basalt.admin?.remove).toBeUndefined();
    expect(basalt.admin?.progress).toBeUndefined();
  });
  it("llama.cpp keeps its own paths, and Anthropic's API has no model manager", () => {
    expect(llama.admin).toEqual({
      list: "/models",
      load: "/models/load",
      unload: "/models/unload",
      download: "/models",
      remove: "/models",
      progress: "/models/sse",
    });
    expect(anthropic.admin).toBeUndefined();
    expect(connection("basalt").admin).toBe(basalt.admin);
  });
});

describe("detection of a server by its health answer", () => {
  it("isBasaltHealth reads basalt's service field and nothing else", () => {
    expect(isBasaltHealth({ service: "basalt", status: "ok" })).toBe(true);
    expect(isBasaltHealth({})).toBe(false); // a plain llama.cpp server's answer
    expect(isBasaltHealth({ service: "llama.cpp" })).toBe(false);
    expect(isBasaltHealth(undefined)).toBe(false);
    expect(isBasaltHealth(null)).toBe(false);
    expect(isBasaltHealth("basalt")).toBe(false);
  });
  it("the offer suggests the other local kind when the health answer disagrees", () => {
    expect(kindSwitchOffer("llama", "basalt")).toBe("basalt");
    expect(kindSwitchOffer("basalt", "llama")).toBe("llama");
  });
  it("an agreeing kind, Anthropic, or a health that said nothing: no offer", () => {
    expect(kindSwitchOffer("llama", "llama")).toBeUndefined();
    expect(kindSwitchOffer("basalt", "basalt")).toBeUndefined();
    expect(kindSwitchOffer("llama", undefined)).toBeUndefined();
    expect(kindSwitchOffer("basalt", undefined)).toBeUndefined();
    expect(kindSwitchOffer("anthropic", "basalt")).toBeUndefined();
    expect(kindSwitchOffer("anthropic", undefined)).toBeUndefined();
  });
});