// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { CountedContext } from "../../shared/api";
import ContextBreakdown from "../components/chat/ContextBreakdown";
import { breakdownRows } from "../../shared/state/contextBuckets";

const buckets = { system: 100, tools: 200, skills: 300, conversation: 400 };

describe("context breakdown in the popover", () => {
  it("draws a bar and a row per bucket, plus the leftover", () => {
    const html = renderToStaticMarkup(<ContextBreakdown total={1500} buckets={buckets} />);
    for (const key of ["system", "tools", "skills", "conversation", "leftover"]) {
      expect(html).toContain(`data-row="${key}"`);
      expect(html).toContain(`data-segment="${key}"`);
    }
    for (const label of ["System", "Tools", "Skills", "Conversation", "Not accounted for"]) expect(html).toContain(label);
    expect(html).toContain("500"); // leftover: 1500 - 1000
    expect(html).not.toContain("skills context");
  });

  it("draws nothing without a stored breakdown", () => {
    expect(renderToStaticMarkup(<ContextBreakdown total={1500} />)).toBe("");
  });

  it("the four estimates plus the leftover equal the server's total", () => {
    const rows = breakdownRows(1500, buckets);
    expect(rows.reduce((n, r) => n + r.tokens, 0)).toBe(1500);
    expect(rows.reduce((n, r) => n + r.percent, 0)).toBeCloseTo(100);
  });

  it("a total below the estimates gives a leftover of zero, not a negative", () => {
    const rows = breakdownRows(800, buckets);
    expect(rows[4].tokens).toBe(0);
  });
});

// Renders in a real DOM so the effect that asks the server runs.
async function show(props: Partial<React.ComponentProps<typeof ContextBreakdown>>, answer: Promise<CountedContext>) {
  const host = document.createElement("div");
  const root = createRoot(host);
  const calls: string[] = [];
  const count = (id: string) => (calls.push(id), answer);
  const draw = (p: typeof props) =>
    act(async () => {
      root.render(<ContextBreakdown total={1500} buckets={buckets} sessionId="a" count={count} {...p} />);
    });
  await draw(props);
  return { host, calls, draw, settle: () => act(async () => { await answer.catch(() => {}); }) };
}
const row = (host: HTMLElement, key: string) => host.querySelector(`[data-row="${key}"]`)?.textContent ?? "";
const counted: CountedContext = { source: "counted", system: 10, tools: 20, skills: 30, conversation: 40 };

describe("context breakdown asks the server", () => {
  it("draws the stored rows at once, labelled approximate with the factor", async () => {
    const { host, calls } = await show({ scale: 1.83 }, new Promise(() => {}));
    expect(row(host, "system")).toContain("100");
    expect(host.textContent).toContain("Approximate: estimates scaled x1.8");
    expect(calls).toEqual(["a"]);
  });

  it("shows no factor when none is stored (old chats)", async () => {
    const { host } = await show({}, new Promise(() => {}));
    expect(host.textContent).toContain("Approximate.");
    expect(host.textContent).not.toContain("scaled");
  });

  it("swaps in the counted rows when the server answers counted", async () => {
    const { host, settle } = await show({ scale: 1.5 }, Promise.resolve(counted));
    await settle();
    expect(row(host, "system")).toContain("10");
    expect(row(host, "conversation")).toContain("40");
    expect(host.textContent).toContain("Counted by the model server");
    expect(host.textContent).not.toContain("Approximate");
  });

  it("keeps the approximate rows when counting is unavailable or fails", async () => {
    for (const make of [() => Promise.resolve<CountedContext>({ source: "unavailable" }), () => Promise.reject(new Error("x"))]) {
      const answer = make();
      answer.catch(() => {});
      const { host, settle } = await show({}, answer);
      await settle();
      expect(row(host, "system")).toContain("100");
      expect(host.textContent).toContain("Approximate");
    }
  });

  it("shows nothing and asks nothing without a breakdown", async () => {
    const { host, calls } = await show({ buckets: undefined }, new Promise(() => {}));
    expect(host.textContent).toBe("");
    expect(calls).toEqual([]);
  });

  it("ignores an answer that arrives after the chat changed", async () => {
    const resolvers: Record<string, (a: CountedContext) => void> = {};
    const count = (id: string) => new Promise<CountedContext>((r) => (resolvers[id] = r));
    const host = document.createElement("div");
    const root = createRoot(host);
    const draw = (id: string) =>
      act(async () => {
        root.render(<ContextBreakdown total={1500} buckets={buckets} sessionId={id} count={count} />);
      });
    await draw("a");
    await draw("b");
    await act(async () => resolvers.a(counted)); // the old chat's answer, late
    expect(row(host, "system")).toContain("100");
    expect(host.textContent).toContain("Approximate");
    await act(async () => resolvers.b(counted)); // the open chat's answer
    expect(row(host, "system")).toContain("10");
  });
});
