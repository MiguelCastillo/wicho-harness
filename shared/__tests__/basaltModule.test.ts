import { describe, expect, it } from "vitest";
import { capabilitiesFromList, connection, kindSwitchOffer, preferenceRowsFor, validateShape } from "../connections/index";
import { anthropic } from "../connections/anthropic";
import { basalt, isBasaltHealth } from "../connections/basalt";
import { llama, readList, readProps } from "../connections/llama";
import { InvalidOptions } from "../connections/types";
import { LIST_ENTRY, MODELS, PLAIN_PROPS, QWEN_PROPS } from "./capabilityFixtures";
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
  it("reads a llama.cpp-shaped list entry and /props answer the same way", () => {
    expect(basalt.fromList(LIST_ENTRY)).toEqual(readList(LIST_ENTRY));
    expect(basalt.fromAnswer(QWEN_PROPS)).toEqual(readProps(QWEN_PROPS));
    const fromList = { adaptiveThinking: false, efforts: [], images: true };
    expect(basalt.fromAnswer(PLAIN_PROPS, fromList)).toEqual(readProps(PLAIN_PROPS, fromList));
  });
  it("sends the same request fields as llama.cpp for the same settings, purposes and capabilities", () => {
    const purposes: Purpose[] = [
      { kind: "reply", round: 0 },
      { kind: "reply", round: 1 },
      { kind: "planStep", round: 0 },
      { kind: "background" },
    ];
    const settings = [undefined, {}, { thinkingLevel: "default" }, { thinkingLevel: "low" }, { thinkingLevel: "high" }];
    const capsSets = [undefined, readProps(QWEN_PROPS), readProps(PLAIN_PROPS)];
    for (const purpose of purposes)
      for (const options of settings)
        for (const caps of capsSets)
          expect(basalt.fields(options, purpose, caps)).toEqual(llama.fields(options, purpose, caps));
    // And the borrowed thinking rule really is in force: with a level, every
    // round of a reply; never in the background; never with None.
    const sent = (options: object | undefined, purpose: Purpose) =>
      (basalt.fields(options, purpose, readProps(QWEN_PROPS)) as any).chat_template_kwargs.enable_thinking;
    expect(sent({ thinkingLevel: "default" }, { kind: "reply", round: 0 })).toBe(true);
    expect(sent({ thinkingLevel: "default" }, { kind: "planStep", round: 2 })).toBe(true);
    expect(sent({ thinkingLevel: "default" }, { kind: "background" })).toBe(false);
    expect(sent({}, { kind: "reply", round: 0 })).toBe(false);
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
  it("keeps the thinking level as text and drops what is not basalt's, the old Think included", () => {
    expect(basalt.validate({ thinkingLevel: "low", think: true, effort: "high", progressNotes: true })).toEqual({ thinkingLevel: "low" });
    expect(basalt.validate({ think: true })).toEqual({});
    expect(basalt.validate({})).toEqual({});
    expect(basalt.validate(undefined)).toEqual({});
  });
  it("refuses a thinking level that isn't text", () => {
    expect(() => basalt.validate({ thinkingLevel: 1 })).toThrow(/thinkingLevel must be text/);
  });
  it("is shape-checked like every kind's when the connection isn't known", () => {
    expect(validateShape({ thinkingLevel: "default", think: true, effort: "low", other: 1 })).toEqual({ thinkingLevel: "default", effort: "low" });
    expect(() => validateShape({ thinkingLevel: 1 })).toThrow(InvalidOptions);
  });
});

describe("capabilitiesFromList routes every registered module", () => {
  it("reads Claude's entries and llama.cpp-shaped (so basalt's) ones", () => {
    expect(capabilitiesFromList(MODELS["claude-sonnet-5-5"])?.contextSize).toBe(1000000);
    expect(capabilitiesFromList(LIST_ENTRY)).toMatchObject({ images: true, video: true });
    expect(capabilitiesFromList({ id: "x" })).toBeUndefined();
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