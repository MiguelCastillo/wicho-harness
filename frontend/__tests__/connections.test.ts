import { describe, expect, it } from "vitest";
import { LIST_ENTRY, MODELS, PLAIN_PROPS, QWEN_PROPS } from "../../shared/__tests__/capabilityFixtures";
import { badgesOf } from "../models/modelBadges";
import { InvalidOptions, capabilitiesFromList, connection, optionsFor, readCapabilities, readList, readModelOptions, readProps, validateShape } from "../../shared/connections/index";
import type { Purpose } from "../../shared/types/index";

// Each connection kind's module: the settings a model has, whether a settings
// object is valid, and the request fields it turns into, by purpose. The
// capabilities are the Models API's real answers (capabilityFixtures).

const haiku = readCapabilities(MODELS["claude-haiku-4-5-20251001"]);
const sonnet = readCapabilities(MODELS["claude-sonnet-5-5"]);
const opus = readCapabilities(MODELS["claude-opus-5-5"]);
const claude = connection("anthropic");
const llama = connection("llama");

const PURPOSES: Purpose[] = [
  { kind: "reply", round: 0 },
  { kind: "reply", round: 1 },
  { kind: "planStep", round: 0 },
  { kind: "planStep", round: 1 },
  { kind: "stepCheck", round: 0 },
  { kind: "stepCheck", round: 1 },
  { kind: "verification", round: 0 },
  { kind: "verification", round: 1 },
  { kind: "aside", round: 0 },
  { kind: "aside", round: 1 },
  { kind: "background" },
];
const ADAPTIVE = { type: "adaptive", display: "summarized" };
// What Sonnet 5.5 and Opus 5.5 ask for when the progress-notes experiment is on.
const UPDATES = { type: "adaptive", display: "updates" };

describe("reading a model's capabilities", () => {
  it("reads Haiku 4.5: no adaptive thinking, no effort", () => {
    expect(haiku).toMatchObject({ adaptiveThinking: false, efforts: [] });
  });
  it("reads Sonnet 5.5 and Opus 5.5: adaptive thinking, every effort level", () => {
    expect(sonnet).toMatchObject({ adaptiveThinking: true, efforts: ["low", "medium", "high", "xhigh", "max"] });
    expect(opus).toMatchObject({ adaptiveThinking: true, efforts: sonnet.efforts });
  });
  it("reads each level's own flag, and counts anything missing as unsupported", () => {
    const some = { capabilities: { effort: { supported: true, low: { supported: true }, medium: { supported: false }, high: { supported: true } } } };
    expect(readCapabilities(some).efforts).toEqual(["low", "high"]);
    expect(readCapabilities({})).toEqual({ adaptiveThinking: false, efforts: [] });
    expect(readCapabilities(null)).toEqual({ adaptiveThinking: false, efforts: [] });
  });
});

describe("the common facts", () => {
  it("reads Claude's images, PDFs, thinking, context size, most output and lifecycle", () => {
    expect(sonnet).toMatchObject({ images: true, pdf: true, thinking: true, contextSize: 1000000, maxOutput: 128000 });
    expect(sonnet.deprecated).toBeUndefined();
    expect(haiku).toMatchObject({ images: true, thinking: true, deprecated: true, retiresAt: "2027-02-01T00:00:00Z" });
    expect(opus).toMatchObject({ images: false, pdf: false });
  });
  it("leaves what the API doesn't say unknown, not false", () => {
    const bare = readCapabilities({ capabilities: { effort: { supported: false } } });
    expect(bare.images).toBeUndefined();
    expect(bare.pdf).toBeUndefined();
    expect(bare.thinking).toBeUndefined();
    expect(bare.contextSize).toBeUndefined();
    expect(readCapabilities(null)).toEqual({ adaptiveThinking: false, efforts: [] });
  });
  it("reads llama.cpp's list: images from input_modalities, nothing when it says none", () => {
    expect(readList(LIST_ENTRY)).toMatchObject({ images: true });
    expect(readList({ architecture: { input_modalities: ["text"] } })).toMatchObject({ images: false });
    // Video is set only when the list says so, and gets its own badge after images.
    const withVideo = readList({ architecture: { input_modalities: ["text", "image", "video"] } });
    expect(withVideo).toMatchObject({ images: true, video: true });
    expect(readList({ architecture: { input_modalities: ["text", "image"] } })?.video).toBeUndefined();
    expect(badgesOf(withVideo)).toEqual(["images", "video"]);
    expect(readList({ architecture: {} })).toBeUndefined();
    expect(readList({ id: "x" })).toBeUndefined();
    expect(capabilitiesFromList(LIST_ENTRY)?.images).toBe(true);
    expect(capabilitiesFromList(MODELS["claude-sonnet-5-5"])?.contextSize).toBe(1000000);
  });
  it("reads llama.cpp's /props: vision, a thinking template, the template's effort levels", () => {
    expect(readProps(QWEN_PROPS)).toMatchObject({ images: true, thinking: true, reasoningEffortLevels: [] });
    expect(readProps(PLAIN_PROPS)).toMatchObject({ images: false, thinking: false });
  });
  it("lets /props win over the list, and keeps the list's word when /props is silent", () => {
    const fromList = { adaptiveThinking: false, efforts: [], images: true };
    expect(readProps({ modalities: { vision: false } }, fromList).images).toBe(false);
    const silent = readProps({}, fromList);
    expect(silent.images).toBe(true);
    expect(silent.thinking).toBeUndefined();
    expect(silent.reasoningEffortLevels).toBeUndefined();
  });
  it("asks Claude at /v1/models/<id> and llama.cpp at /props, without loading the model", () => {
    expect(claude.capabilitiesPath("claude-sonnet-5-5")).toBe("/v1/models/claude-sonnet-5-5");
    expect(llama.capabilitiesPath("a/b:Q4")).toBe("/props?model=a%2Fb%3AQ4&autoload=false");
  });
});

// A loaded model whose template has the switch and lists levels.
const LEVELS_PROPS = { ...QWEN_PROPS, chat_template_caps: { ...(QWEN_PROPS as any).chat_template_caps, reasoning_effort_levels: ["low", "medium", "xhigh"] } };

describe("llama.cpp's thinking level", () => {
  const knob = (caps: Parameters<typeof llama.knobs>[0]) => llama.knobs(caps);
  it("is offered unless the template is known to have no thinking switch", () => {
    expect(knob(undefined).map((k) => k.key)).toEqual(["thinkingLevel"]);
    expect(knob(readProps(QWEN_PROPS)).map((k) => k.key)).toEqual(["thinkingLevel"]);
    expect(knob(readProps(LEVELS_PROPS)).map((k) => k.key)).toEqual(["thinkingLevel"]);
    expect(knob(readProps(PLAIN_PROPS))).toEqual([]);
  });
  const NONE = { value: "", label: "None", meaning: "off" };
  const DEFAULT = { value: "default", label: "Default", meaning: "default" };
  it("lists only None, disabled and with no line under it, while the capabilities are unknown", () => {
    // Not loaded: nothing at all, the model list's word only, or /props silent on the template.
    for (const caps of [undefined, readList(LIST_ENTRY), readProps({ modalities: { vision: true } })])
      expect(knob(caps)).toEqual([{ key: "thinkingLevel", label: "Thinking", help: expect.any(String), entries: [NONE], disabled: true }]);
  });
  it("lists None and Default for a template with the switch but no levels (Qwen's empty list)", () => {
    expect(knob(readProps(QWEN_PROPS))).toEqual([{ key: "thinkingLevel", label: "Thinking", help: expect.any(String), entries: [NONE, DEFAULT] }]);
  });
  it("lists None, Default, then the template's own levels in its order", () => {
    expect(knob(readProps(LEVELS_PROPS))).toMatchObject([
      {
        key: "thinkingLevel",
        entries: [
          NONE,
          DEFAULT,
          { value: "low", label: "low", meaning: "level" },
          { value: "medium", label: "medium", meaning: "level" },
          { value: "xhigh", label: "xhigh", meaning: "level" },
        ],
      },
    ]);
    expect((knob(readProps(LEVELS_PROPS))[0] as any).helper).toBeUndefined();
    expect((knob(readProps(LEVELS_PROPS))[0] as any).disabled).toBeUndefined();
  });
  it("has None first, as the setting left out, and no other entry with an empty value", () => {
    for (const caps of [undefined, readProps(QWEN_PROPS), readProps(LEVELS_PROPS)]) {
      const k = knob(caps)[0] as any;
      expect(k.entries[0]).toEqual(NONE);
      expect(k.entries.slice(1).map((l: any) => l.value)).not.toContain("none");
      expect(k.entries.slice(1).map((l: any) => l.value)).not.toContain("");
    }
  });
  it("is not basalt's: basalt draws its own effort dropdown instead", () => {
    // Basalt's knobs come from the model's own reasoning report, not from
    // llama's: one effort knob (None + the native levels capitalized, no
    // Default entry), and its settings check keeps the effort and drops
    // llama's level and the old Think. See shared/__tests__/basaltModule.test.ts.
    const basaltKnobs = connection("basalt").knobs(readProps(LEVELS_PROPS));
    expect(basaltKnobs.map((k) => k.key)).toEqual(["effort"]);
    expect((basaltKnobs[0] as any).entries.map((e: any) => e.value)).toEqual(["", "low", "medium", "xhigh"]);
    expect(connection("basalt").validate({ thinkingLevel: "low", think: true, effort: "medium" })).toEqual({ effort: "medium" });
  });
});

describe("what a message carries for a llama.cpp model's thinking level", () => {
  it("is the saved level for a loaded model that lists it, Default included", () => {
    expect(optionsFor("llama", { thinkingLevel: "low" }, readProps(LEVELS_PROPS))).toEqual({ thinkingLevel: "low" });
    expect(optionsFor("llama", { thinkingLevel: "default" }, readProps(QWEN_PROPS))).toEqual({ thinkingLevel: "default" });
  });
  it("keeps a saved level while the model isn't loaded and the knob can't list it yet", () => {
    expect(optionsFor("llama", { thinkingLevel: "xhigh" }, undefined)).toEqual({ thinkingLevel: "xhigh" });
    expect(optionsFor("llama", { thinkingLevel: "xhigh" }, readList(LIST_ENTRY))).toEqual({ thinkingLevel: "xhigh" });
    expect(optionsFor(undefined, { thinkingLevel: "low" })).toEqual({ thinkingLevel: "low" });
  });
  it("keeps a saved level the loaded template doesn't list: trimming never resets it", () => {
    expect(optionsFor("llama", { thinkingLevel: "low" }, readProps(QWEN_PROPS))).toEqual({ thinkingLevel: "low" });
  });
  it("is nothing (None) when nothing is saved", () => {
    expect(optionsFor("llama", undefined)).toEqual({});
    expect(optionsFor("llama", {}, readProps(LEVELS_PROPS))).toEqual({});
    expect(optionsFor("llama", { thinkingLevel: "" }, readProps(LEVELS_PROPS))).toEqual({});
  });
  it("is nothing for a template with no thinking switch", () => {
    expect(optionsFor("llama", { thinkingLevel: "low" }, readProps(PLAIN_PROPS))).toEqual({});
  });
  it("no longer reads the old Think switch", () => {
    expect(optionsFor("llama", { think: true }, readProps(QWEN_PROPS))).toEqual({});
    expect(optionsFor("llama", { think: true, effort: "low" })).toEqual({});
  });
});

// Request fields read the model's thinking level (the full level-by-level
// rules are in shared/__tests__/reasoningEffort.test.ts).
describe("llama.cpp's thinking level in the request fields", () => {
  it("keeps its rule: every request of a reply, tool rounds included, not background", () => {
    const on = { thinkingLevel: "default" };
    const t = (purpose: Purpose) => (llama.fields(on, purpose, readProps(QWEN_PROPS)) as any).chat_template_kwargs.enable_thinking;
    expect(t({ kind: "reply", round: 0 })).toBe(true);
    expect(t({ kind: "reply", round: 1 })).toBe(true);
    expect(t({ kind: "planStep", round: 2 })).toBe(true);
    expect(t({ kind: "background" })).toBe(false);
  });
  it("thinks on a main-chat reply's first request, even with create_plan offered", () => {
    // A main-chat reply with create_plan offered is an ordinary reply (turnPurpose
    // gives it kind "reply"), so a thinking level sends enable_thinking: true at round 0.
    const fields = llama.fields({ thinkingLevel: "default" }, { kind: "reply", round: 0 }, readProps(QWEN_PROPS)) as any;
    expect(fields.chat_template_kwargs.enable_thinking).toBe(true);
  });
  it("never thinks with None (no level), or for background, whatever the old switch says", () => {
    const t = (options: any, purpose: Purpose) => (llama.fields(options, purpose, readProps(QWEN_PROPS)) as any).chat_template_kwargs.enable_thinking;
    expect(t({}, { kind: "reply", round: 0 })).toBe(false);
    expect(t({ think: true }, { kind: "reply", round: 1 })).toBe(false);
    expect(t(undefined, { kind: "reply", round: 1 })).toBe(false);
    expect(t({ thinkingLevel: "default" }, { kind: "background" })).toBe(false);
  });
});

describe("the knobs", () => {
  it("give a Claude model Effort: Default, then only the levels it supports, each tagged with its meaning", () => {
    expect(claude.knobs(sonnet).map((k) => k.key)).toEqual(["effort"]);
    const partial = { adaptiveThinking: true, efforts: ["low", "high"] as ("low" | "high")[] };
    expect(claude.knobs(partial)).toMatchObject([
      {
        key: "effort",
        label: "Effort",
        entries: [
          { value: "", label: "Default", meaning: "default" },
          { value: "low", label: "low", meaning: "level" },
          { value: "high", label: "high", meaning: "level" },
        ],
      },
    ]);
    // No off entry: Claude's adaptive thinking can't be turned off here.
    const [knob] = claude.knobs(sonnet);
    expect(knob.key === "effort" && knob.entries.some((e) => e.meaning === "off")).toBe(false);
    expect(knob.key === "effort" && (knob.disabled ?? false)).toBe(false);
    expect(knob.key === "effort" && knob.helper).toBeUndefined();
  });
  it("give Haiku 4.5 no Effort at all, and nothing is shown before capabilities are known", () => {
    expect(claude.knobs(haiku)).toEqual([]);
    expect(claude.knobs(undefined)).toEqual([]);
  });
  it("give a llama.cpp model a thinking level, not Think", () => {
    expect(llama.knobs().map((k) => k.key)).toEqual(["thinkingLevel"]);
  });
});

describe("validation", () => {
  it("accepts a supported effort level for Claude, and drops Think", () => {
    expect(claude.validate({ think: true, effort: "xhigh" }, sonnet)).toEqual({ effort: "xhigh" });
    expect(claude.validate({}, haiku)).toEqual({});
    expect(claude.validate({ effort: null }, haiku)).toEqual({});
  });
  it("rejects an unsupported level, and any effort for a model that takes none", () => {
    const some = { adaptiveThinking: true, efforts: ["low" as const] };
    expect(() => claude.validate({ effort: "max" }, some)).toThrow(InvalidOptions);
    expect(() => claude.validate({ effort: "max" }, some)).toThrow(/takes: low/);
    expect(() => claude.validate({ effort: "low" }, haiku)).toThrow(/no effort setting/);
  });
  it("rejects a value that isn't a level, with or without capabilities", () => {
    expect(() => claude.validate({ effort: "extreme" })).toThrow(/effort must be one of low, medium, high, xhigh, max/);
    expect(() => claude.validate({ effort: 3 }, sonnet)).toThrow(InvalidOptions);
    // Without capabilities, a level is accepted by shape.
    expect(claude.validate({ effort: "max" })).toEqual({ effort: "max" });
  });
  it("checks llama.cpp's thinking level as text, and drops the old Think and an effort", () => {
    expect(llama.validate({ thinkingLevel: "low", think: true, effort: "high" })).toEqual({ thinkingLevel: "low" });
    expect(llama.validate({ thinkingLevel: "default" })).toEqual({ thinkingLevel: "default" });
    // Absent, null or empty is None: the setting left out.
    expect(llama.validate({})).toEqual({});
    expect(llama.validate({ thinkingLevel: null })).toEqual({});
    expect(llama.validate({ thinkingLevel: "" })).toEqual({});
    expect(llama.validate(undefined)).toEqual({});
    // Think is no longer read, so even a bad one is dropped, not refused.
    expect(llama.validate({ think: "yes" })).toEqual({});
    expect(() => llama.validate({ thinkingLevel: 3 })).toThrow(/thinkingLevel must be text/);
    expect(() => llama.validate({ thinkingLevel: true })).toThrow(InvalidOptions);
  });
  it("keeps a level the template doesn't list, with or without capabilities", () => {
    expect(llama.validate({ thinkingLevel: "xhigh" }, readProps(QWEN_PROPS))).toEqual({ thinkingLevel: "xhigh" });
    expect(llama.validate({ thinkingLevel: "xhigh" }, undefined)).toEqual({ thinkingLevel: "xhigh" });
  });
  it("checks by shape alone when the connection isn't known", () => {
    expect(validateShape({ think: true, thinkingLevel: "low", effort: "low", other: 1 })).toEqual({ thinkingLevel: "low", effort: "low" });
    expect(() => validateShape({ effort: "extreme" })).toThrow(InvalidOptions);
    expect(() => validateShape({ thinkingLevel: 1 })).toThrow(InvalidOptions);
  });
});

describe("what a message carries for a model", () => {
  it("is the thinking level for llama.cpp, never Claude's effort", () => {
    expect(optionsFor("llama", { thinkingLevel: "low", effort: "low" })).toEqual({ thinkingLevel: "low" });
    expect(optionsFor("llama", undefined)).toEqual({});
  });
  it("is the effort for a Claude model that takes it, and nothing for one that doesn't", () => {
    expect(optionsFor("anthropic", { think: true, effort: "high" }, sonnet)).toEqual({ effort: "high" });
    expect(optionsFor("anthropic", { think: true, effort: "high" }, haiku)).toEqual({});
    expect(optionsFor("anthropic", { think: true, effort: "high" }, undefined)).toEqual({});
    expect(optionsFor("anthropic", { think: true }, sonnet)).toEqual({});
  });
  it("leaves out a saved level the model doesn't take", () => {
    expect(optionsFor("anthropic", { think: false, effort: "max" }, { adaptiveThinking: true, efforts: ["low"] })).toEqual({});
  });
});

describe("Claude's request fields", () => {
  it("ask for adaptive thinking on every purpose, with the effort when set (Sonnet 5.5)", () => {
    for (const purpose of PURPOSES) {
      const fields = claude.fields({ effort: "high" }, purpose, sonnet);
      expect(fields).toEqual({ thinking: ADAPTIVE, output_config: { effort: "high" }, cache_control: { type: "ephemeral" } });
      expect(claude.fields({}, purpose, sonnet)).toEqual({ thinking: ADAPTIVE, cache_control: { type: "ephemeral" } });
    }
  });
  it("ask for neither on Haiku 4.5, even with an effort in the settings", () => {
    for (const purpose of PURPOSES) {
      expect(claude.fields({ effort: "high" }, purpose, haiku)).toEqual({ cache_control: { type: "ephemeral" } });
    }
  });
  it("send no effort for a level the model doesn't take", () => {
    expect(claude.fields({ effort: "max" }, PURPOSES[0], { adaptiveThinking: true, efforts: ["low"] })).not.toHaveProperty("output_config");
  });
  it("send nothing optional without capabilities", () => {
    expect(claude.fields({ effort: "high" }, PURPOSES[0], undefined)).toEqual({ cache_control: { type: "ephemeral" } });
  });
  it("keep thinking, with no effort, for a background call", () => {
    expect(claude.fields(undefined, { kind: "background" }, opus)).toEqual({ thinking: ADAPTIVE, cache_control: { type: "ephemeral" } });
  });
});

describe("the progress-notes experiment (Claude)", () => {
  const NOTES = { progressNotes: true };
  const BOTH = { "anthropic-beta": "context-management-2025-06-27,thinking-display-updates-2026-08-18" };
  const clearing = { ...sonnet, clearsToolResults: true };

  it("is off by default: summarized display and no updates beta, whatever the model", () => {
    for (const caps of [sonnet, opus]) {
      expect((claude.fields({}, PURPOSES[0], caps) as any).thinking).toEqual(ADAPTIVE);
      expect(claude.headers(caps, {})).toEqual({});
      expect(claude.headers(caps, { progressNotes: false })).toEqual({});
    }
    expect(claude.headers(clearing, {})).toEqual({ "anthropic-beta": "context-management-2025-06-27" });
  });

  it("when on, asks for updates and sends the beta, joined with context editing in one value", () => {
    expect((claude.fields(NOTES, PURPOSES[0], sonnet) as any).thinking).toEqual(UPDATES);
    expect((claude.fields(NOTES, { kind: "background" }, opus) as any).thinking).toEqual(UPDATES);
    expect(claude.headers(sonnet, NOTES)).toEqual({ "anthropic-beta": "thinking-display-updates-2026-08-18" });
    expect(claude.headers(clearing, NOTES)).toEqual(BOTH);
  });

  it("does nothing for a model that doesn't write notes, or that doesn't think adaptively", () => {
    expect((claude.fields(NOTES, PURPOSES[0], haiku) as any).thinking).toBeUndefined();
    expect(claude.headers(haiku, NOTES)).toEqual({});
    const plain = { adaptiveThinking: true, efforts: [] as never[] };
    expect((claude.fields(NOTES, PURPOSES[0], plain) as any).thinking).toEqual(ADAPTIVE);
    expect(claude.headers(plain, NOTES)).toEqual({});
    expect(claude.headers(undefined, NOTES)).toEqual({});
  });

  it("withExperiments adds it only for a model that writes notes, and only when on", () => {
    expect(claude.withExperiments({ effort: "high" }, { progressNotes: true }, sonnet)).toEqual({ effort: "high", progressNotes: true });
    expect(claude.withExperiments({ effort: "high" }, { progressNotes: false }, sonnet)).toEqual({ effort: "high" });
    expect(claude.withExperiments({}, undefined, sonnet)).toEqual({});
    expect(claude.withExperiments({}, { progressNotes: true }, haiku)).toEqual({});
    expect(claude.withExperiments({}, { progressNotes: true }, undefined)).toEqual({});
  });

  it("optionsFor carries it from the experiments to the message", () => {
    expect(optionsFor("anthropic", { effort: "high" }, sonnet, { progressNotes: true })).toEqual({ effort: "high", progressNotes: true });
    expect(optionsFor("anthropic", { effort: "high" }, sonnet, { progressNotes: false })).toEqual({ effort: "high" });
    expect(optionsFor("anthropic", {}, haiku, { progressNotes: true })).toEqual({});
  });

  it("is checked and kept by validate, shape-checked and kept in a saved queue", () => {
    expect(claude.validate({ progressNotes: true }, sonnet)).toEqual({ progressNotes: true });
    expect(claude.validate({ progressNotes: true, effort: "high" }, sonnet)).toEqual({ progressNotes: true, effort: "high" });
    expect(claude.validate({ progressNotes: true }, haiku)).toEqual({});
    expect(claude.validate({ progressNotes: false }, sonnet)).toEqual({});
    expect(claude.validate({ progressNotes: true })).toEqual({ progressNotes: true });
    expect(() => claude.validate({ progressNotes: "yes" }, sonnet)).toThrow(/progressNotes must be true or false/);
    expect(validateShape({ progressNotes: true })).toEqual({ progressNotes: true });
    expect(readModelOptions({ modelOptions: { think: true, progressNotes: true } })).toEqual({ think: true, progressNotes: true });
    // A saved queue keeps a message's thinking level; an empty or odd one is left out.
    expect(readModelOptions({ modelOptions: { thinkingLevel: "low" } })).toEqual({ thinkingLevel: "low" });
    expect(readModelOptions({ modelOptions: { thinkingLevel: "" } })).toEqual({});
    expect(readModelOptions({ modelOptions: { thinkingLevel: 2 } })).toEqual({});
    expect(readModelOptions({ modelOptions: { progressNotes: "yes" } })).toEqual({});
  });
});

describe("llama.cpp and the progress-notes experiment", () => {
  it("ignores it everywhere", () => {
    expect(llama.withExperiments({ think: true }, { progressNotes: true })).toEqual({ think: true });
    expect(optionsFor("llama", { thinkingLevel: "default" }, readProps(QWEN_PROPS), { progressNotes: true })).toEqual({ thinkingLevel: "default" });
    expect(llama.validate({ thinkingLevel: "default", progressNotes: true })).toEqual({ thinkingLevel: "default" });
    expect(llama.headers(undefined, { progressNotes: true })).toEqual({});
    expect(JSON.stringify(llama.fields({ progressNotes: true }, PURPOSES[0]))).not.toContain("updates");
  });
});

describe("llama.cpp's request fields, as before", () => {
  const think = (options: object | undefined, purpose: Purpose) => (llama.fields(options, purpose) as any).chat_template_kwargs.enable_thinking;
  const expected: [Purpose, boolean][] = [
    [{ kind: "reply", round: 0 }, true],
    [{ kind: "reply", round: 1 }, true],
    [{ kind: "planStep", round: 0 }, true],
    [{ kind: "planStep", round: 3 }, true],
    [{ kind: "stepCheck", round: 0 }, true],
    [{ kind: "stepCheck", round: 1 }, true],
    [{ kind: "verification", round: 0 }, true],
    [{ kind: "verification", round: 1 }, true],
    [{ kind: "aside", round: 0 }, true],
    [{ kind: "aside", round: 1 }, true],
    [{ kind: "background" }, false],
  ];
  it("think on every request of a reply, step, check or side question, with a thinking level; never in the background", () => {
    for (const level of ["default", "low"])
      for (const [purpose, want] of expected) expect(think({ thinkingLevel: level }, purpose)).toBe(want);
  });
  it("never think with None (no level), whatever the old Think switch says", () => {
    for (const [purpose] of expected) {
      expect(think({ think: true }, purpose)).toBe(false);
      expect(think({ think: false }, purpose)).toBe(false);
      expect(think({}, purpose)).toBe(false);
      expect(think(undefined, purpose)).toBe(false);
    }
  });
  it("send only chat_template_kwargs", () => {
    expect(llama.fields({ thinkingLevel: "default", effort: "high" }, PURPOSES[0])).toEqual({ chat_template_kwargs: { enable_thinking: true } });
  });
});

describe("verification is a check like the step check", () => {
  // No vendor has its own idea of verification: for every setting, model
  // it sends what the step check's same round would.
  const optionSets = [undefined, {}, { think: true }, { think: false }, { think: true, effort: "high" as const }, { thinkingLevel: "default" }, { thinkingLevel: "low" }];
  const capsSets = [undefined, haiku, sonnet, opus];
  it("gets the same request fields from every vendor, round by round", () => {
    for (const conn of [claude, llama])
      for (const round of [0, 1, 5])
        for (const options of optionSets)
          for (const caps of capsSets)
            expect(conn.fields(options, { kind: "verification", round }, caps, 3)).toEqual(
              conn.fields(options, { kind: "stepCheck", round }, caps, 3),
            );
  });
});

describe("reading a settings object that may be older", () => {
  it("prefers modelOptions, and falls back to thinkOn and effort", () => {
    expect(readModelOptions({ modelOptions: { think: true }, thinkOn: false, effort: "low" })).toEqual({ think: true });
    expect(readModelOptions({ thinkOn: true, effort: "low" })).toEqual({ think: true, effort: "low" });
    expect(readModelOptions({ thinkOn: "x", effort: "lots" })).toEqual({});
    expect(readModelOptions(undefined)).toEqual({});
  });
});

describe("old tool results", () => {
  const withClearing = readCapabilities({
    capabilities: {
      thinking: { types: { adaptive: { supported: true } } },
      context_management: { supported: true, clear_tool_uses_20250919: { supported: true } },
    },
  });

  it("Claude: read from the model's capabilities, and unknown when the API doesn't say", () => {
    expect(withClearing.clearsToolResults).toBe(true);
    expect(readCapabilities({ capabilities: {} }).clearsToolResults).toBeUndefined();
  });

  it("Claude: asks Anthropic to clear old results, keeping the count it's given, with the beta header, only when the model can and the chat is long", () => {
    expect(claude.fields({}, PURPOSES[0], withClearing)).not.toHaveProperty("context_management");
    const fields = claude.fields({}, PURPOSES[0], withClearing, 5) as any;
    expect(fields.context_management).toEqual({
      edits: [
        {
          type: "clear_tool_uses_20250919",
          trigger: { type: "input_tokens", value: 1024 },
          keep: { type: "tool_uses", value: 5 },
        },
      ],
    });
    expect(fields.context_management.edits[0]).not.toHaveProperty("clear_at_least");
    expect(fields.context_management.edits[0]).not.toHaveProperty("exclude_tools");
    // Given how many to keep (toolResultsToKeep), it sends that, even none.
    const keep = (n: number) => (claude.fields({}, PURPOSES[0], withClearing, n) as any).context_management.edits[0].keep.value;
    expect([0, 3, 12].map(keep)).toEqual([0, 3, 12]);
    expect(claude.headers(withClearing)).toEqual({ "anthropic-beta": "context-management-2025-06-27" });
    expect(claude.fields({}, PURPOSES[0], { adaptiveThinking: true, efforts: [] }, 5)).not.toHaveProperty("context_management");
    expect(claude.headers(undefined)).toEqual({});
    expect(claude.clearsToolResultsHere).toBe(false);
  });

  it("llama.cpp: no field or header; the app leaves them out itself", () => {
    expect(llama.headers()).toEqual({});
    expect(llama.clearsToolResultsHere).toBe(true);
  });
});
