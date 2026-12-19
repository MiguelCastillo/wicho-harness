import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MenuItem } from "@mui/material";
import ChoiceDropdown from "../components/shared/ChoiceDropdown";
import ModelKnobs from "../components/models/ModelKnobs";
import { MODELS } from "../../shared/__tests__/capabilityFixtures";
import { readCapabilities, type ChoiceKnob } from "../../shared/connections/index";

// The shared model-row dropdown draws exactly what the connection's knob gives
// and nothing of its own: no entry, no label, no helper line.

const knob: ChoiceKnob = {
  label: "Zing",
  help: "Some help",
  entries: [
    { value: "", label: "Plain", meaning: "off" },
    { value: "a", label: "Alpha", meaning: "level" },
  ],
};
const render = (k: ChoiceKnob, value?: string) =>
  renderToStaticMarkup(<ChoiceDropdown knob={k} value={value} onChange={() => {}} ariaLabel="Zing for m" />);

describe("the shared choice dropdown", () => {
  it("shows the knob's label and the picked entry's label", () => {
    const html = render(knob, "a");
    expect(html).toContain("Zing");
    expect(html).toContain("Alpha");
    expect(html).toContain('aria-label="Zing for m"');
  });

  it("shows a value no entry holds as the entry whose value is empty", () => {
    expect(render(knob, "gone")).toContain("Plain");
    expect(render(knob, undefined)).toContain("Plain");
  });

  it("bakes in no words: no Default, None or helper line unless the knob gives them", () => {
    const html = render(knob);
    expect(html).not.toContain("Default");
    expect(html).not.toContain("None");
    expect(html).not.toContain("MuiFormHelperText");
    expect(html).not.toContain('aria-disabled="true"');
  });

  // The element tree ChoiceDropdown returns (before MUI renders it): every
  // menu entry and every word in it must come from the knob or the caller.
  type Node = { type?: unknown; props?: Record<string, unknown> } | string | number | null | undefined | boolean | Node[];
  const walk = (node: Node, words: string[], items: { value: unknown; label: unknown }[]) => {
    if (Array.isArray(node)) return node.forEach((n) => walk(n, words, items));
    if (typeof node === "string" || typeof node === "number") return void words.push(String(node));
    if (!node || typeof node !== "object" || !node.props) return;
    const p = node.props;
    if (node.type === MenuItem) items.push({ value: p.value, label: p.children });
    for (const key of ["title", "label", "helperText", "placeholder"]) if (typeof p[key] === "string") words.push(p[key] as string);
    const aria = (p.slotProps as any)?.htmlInput?.["aria-label"];
    if (typeof aria === "string") words.push(aria);
    walk(p.children as Node, words, items);
  };
  const tree = (k: ChoiceKnob) => {
    const words: string[] = [];
    const items: { value: unknown; label: unknown }[] = [];
    const el = ChoiceDropdown({ knob: k, value: undefined, onChange: () => {}, ariaLabel: "Zing for m" }) as Node;
    walk(el, words, items);
    return { el, words, items };
  };

  it("draws exactly the knob's entries, in order, and no word the knob or caller didn't give", () => {
    for (const k of [knob, { ...knob, helper: "Load it first.", disabled: true }]) {
      const { words, items } = tree(k);
      expect(items).toEqual(k.entries.map((e) => ({ value: e.value, label: e.label })));
      const given = new Set([k.label, k.help, k.helper, "Zing for m", ...k.entries.map((e) => e.label)].filter(Boolean));
      for (const w of words) expect(given.has(w), `"${w}" is not from the knob`).toBe(true);
    }
  });

  it("honours disabled: off unless the knob says so", () => {
    // The tooltip (wrapping the field) comes first; the helper line follows it.
    const textField = (k: ChoiceKnob) => ((tree(k).el as any).props.children[0].props.children as { props: { disabled: boolean } }).props;
    expect(textField(knob).disabled).toBe(false);
    expect(textField({ ...knob, disabled: false }).disabled).toBe(false);
    expect(textField({ ...knob, disabled: true }).disabled).toBe(true);
  });

  it("draws the knob's helper line and disabled flag", () => {
    const html = render({ ...knob, helper: "Load it first.", disabled: true });
    expect(html).toContain("Load it first.");
    expect(html).toContain('aria-disabled="true"');
  });
});

describe("Claude's Effort on a model row", () => {
  const sonnet = readCapabilities(MODELS["claude-sonnet-5-5"]);
  const row = (effort?: "high") =>
    renderToStaticMarkup(<ModelKnobs kind="anthropic" id="claude-sonnet-5-5" capabilities={sonnet} settings={{ think: false, effort }} change={() => {}} />);

  it("looks as before: Effort, Default when nothing is saved, the saved level otherwise", () => {
    expect(row()).toContain("Effort");
    expect(row()).toContain("Default");
    expect(row()).toContain('aria-label="Effort for claude-sonnet-5-5"');
    expect(row("high")).toMatch(/>high</);
  });
});
