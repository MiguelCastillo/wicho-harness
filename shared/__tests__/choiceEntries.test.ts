import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASALT_LIST_ENTRY, MODELS, PLAIN_PROPS, QWEN_PROPS } from "./capabilityFixtures";
import { connection, optionsFor, readCapabilities, readProps, type ChoiceKnob, type Knob } from "../connections/index";
import { readBasaltList } from "../connections/basalt";
import type { Capabilities, Kind, ModelOptions } from "../types/index";

// Every model-row dropdown entry a connection gives means what its tag says
// (ChoiceMeaning in shared/connections/types.ts). Each entry is run through
// the connection's real optionsFor, fields, thinkingAsked and effortSent:
// - "off" must turn thinking off;
// - "default" must keep thinking on (where the model thinks at all) and send
//   no level beyond the connector's own documented default;
// - "level" must send that level.
// And the words can't contradict the tag: an entry shown as "Default" is a
// real default, one shown as "None" is off. A new connection that tags its
// off entry "default" (or labels it "Default") fails here.

const llamaCaps: (Capabilities | undefined)[] = [
  undefined,
  readProps(QWEN_PROPS),
  readProps(PLAIN_PROPS),
  readProps({ ...QWEN_PROPS, chat_template_caps: { reasoning_effort_levels: ["low", "medium", "high"] } }),
];
// Sample capabilities for every connection kind. A Record over Kind, so a new
// kind doesn't type-check until it has samples here; the module-file check
// below catches a connection module no kind reaches.
// Basalt's samples include its own: the recorded basalt 0.9 native report read
// by basalt's own reader. Its effortLevels list the native "none" too, which
// basalt's dropdown filters out (None is it), so basalt's entries — the None
// entry and the capitalized native levels — are checked through basalt's real
// request fields under basalt's real caps shape, not only a llama-shaped one.
const SAMPLE_CAPS: Record<Kind, (Capabilities | undefined)[]> = {
  anthropic: [undefined, ...Object.values(MODELS).map(readCapabilities), { adaptiveThinking: true, efforts: ["low", "high"] }],
  llama: llamaCaps,
  basalt: [...llamaCaps, readBasaltList(BASALT_LIST_ENTRY)],
};
const SAMPLES = Object.entries(SAMPLE_CAPS) as [Kind, (Capabilities | undefined)[]][];

const isChoice = (k: Knob): k is Knob & ChoiceKnob => "entries" in k;

// The connection modules on disk: every `export const x: Connection =` in
// shared/connections/*.ts.
const CONNECTIONS_DIR = join(__dirname, "..", "connections");
const moduleFiles = readdirSync(CONNECTIONS_DIR)
  .filter((name) => name.endsWith(".ts"))
  .flatMap((name) => {
    const found = /export const (\w+)\s*:\s*Connection\s*=/.exec(readFileSync(join(CONNECTIONS_DIR, name), "utf8"));
    return found ? [{ name, exported: found[1] }] : [];
  });

// Every choice knob each connection gives for each sample model.
const knobs = SAMPLES.flatMap(([kind, capsList]) =>
  capsList.flatMap((caps) =>
    connection(kind)
      .knobs(caps)
      .filter(isChoice)
      .map((knob) => ({ kind, caps, knob })),
  ),
);

// The level a connection says it sends when nothing is chosen, if it has one.
const documentedDefault = (kind: Kind) => connection(kind).defaultLevel;

describe("model-row dropdown entries mean what their tag says", () => {
  it("samples every connection module in shared/connections", async () => {
    expect(moduleFiles.length).toBeGreaterThan(0);
    const reached = new Set(SAMPLES.map(([kind]) => connection(kind)));
    for (const { name, exported } of moduleFiles) {
      const mod = (await import(`../connections/${name.slice(0, -3)}.ts`)) as Record<string, unknown>;
      expect(reached.has(mod[exported] as never), `${name} (${exported}) has no kind in SAMPLE_CAPS`).toBe(true);
    }
  });

  it("has dropdowns to check (Claude's Effort, llama's Thinking, basalt's Effort)", () => {
    expect(knobs.some((k) => k.kind === "anthropic" && k.knob.key === "effort")).toBe(true);
    expect(knobs.some((k) => k.kind === "llama" && k.knob.key === "thinkingLevel" && k.knob.entries.some((e) => e.meaning === "default"))).toBe(true);
    expect(knobs.some((k) => k.kind === "llama" && k.knob.entries.some((e) => e.meaning === "level"))).toBe(true);
    // Basalt's dropdown has no Default entry — its None entry (off) is how
    // thinking turns off — and lists the model's native levels.
    expect(knobs.some((k) => k.kind === "basalt" && k.knob.key === "effort" && k.knob.entries.some((e) => e.meaning === "off"))).toBe(true);
    expect(knobs.some((k) => k.kind === "basalt" && k.knob.entries.some((e) => e.meaning === "level"))).toBe(true);
  });

  it("llama's Default really sends its documented level where the template lists it", () => {
    const caps = readProps({ ...QWEN_PROPS, chat_template_caps: { reasoning_effort_levels: ["low", "medium", "high"] } });
    const sent = connection("llama").fields(optionsFor("llama", { thinkingLevel: "default" }, caps), { kind: "reply", round: 0 }, caps);
    expect(connection("llama").thinkingAsked(sent)).toBe(true);
    expect(connection("llama").effortSent(sent)).toBe("medium");
  });

  it("each dropdown has unique values, at most one off and one default entry, and an entry for the setting left out", () => {
    for (const { knob } of knobs) {
      const values = knob.entries.map((e) => e.value);
      expect(new Set(values).size).toBe(values.length);
      expect(knob.entries.filter((e) => e.meaning === "off").length).toBeLessThanOrEqual(1);
      expect(knob.entries.filter((e) => e.meaning === "default").length).toBeLessThanOrEqual(1);
      expect(values).toContain("");
      for (const e of knob.entries) expect(e.label.trim()).not.toBe("");
    }
  });

  it("never labels an off entry Default, nor a default entry None", () => {
    for (const { knob } of knobs)
      for (const e of knob.entries) {
        if (/^default\b/i.test(e.label)) expect(e.meaning).toBe("default");
        if (/^none\b/i.test(e.label)) expect(e.meaning).toBe("off");
      }
  });

  it("sends what each entry's tag promises, through the connection's real request fields", () => {
    for (const { kind, caps, knob } of knobs) {
      const conn = connection(kind);
      for (const entry of knob.entries) {
        const settings = { [knob.key]: entry.value || undefined } as ModelOptions;
        const sent = conn.fields(optionsFor(kind, settings, caps), { kind: "reply", round: 0 }, caps);
        const where = `${kind} ${knob.key} "${entry.label}"`;
        if (entry.meaning === "off") {
          expect(conn.thinkingAsked(sent), where).toBe(false);
        } else if (entry.meaning === "default") {
          // Thinking stays on wherever the model thinks at all with this knob's other entries.
          const anyThinks = knob.entries.some((other) => {
            const s = { [knob.key]: other.value || undefined } as ModelOptions;
            return conn.thinkingAsked(conn.fields(optionsFor(kind, s, caps), { kind: "reply", round: 0 }, caps));
          });
          if (anyThinks) expect(conn.thinkingAsked(sent), where).toBe(true);
          const level = conn.effortSent(sent);
          if (level !== undefined) expect(level, where).toBe(documentedDefault(kind));
        } else {
          expect(conn.effortSent(sent), where).toBe(entry.value);
        }
      }
    }
  });
});
