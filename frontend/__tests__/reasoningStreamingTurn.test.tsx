// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { MessageBubble } from "../components/chat/Chat";
import { createMessageBox } from "../state/messageBox";
import type { ChatMessage } from "../../shared/types/index";

// What the chat draws while a round is thinking, and when that round ends.
// While the thinking streams the chat draws nothing for it: no Reasoning bar,
// no steps row, no thinking text. The live line at the bottom is what says the
// model is thinking. Once the round's thinking is done, its closed Reasoning
// bar appears inside the round's steps row, and stays (AGENTS.md, "What's on
// screen stays"). The same holds for every connection: Claude's summary and
// llama's raw thinking are drawn the same way.
//
// This renders a whole turn, so it covers the chat's own choice of what to
// draw; what the Reasoning bar holds once opened is tested in
// reasoningRow.test.tsx.

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no ResizeObserver, and the chat measures text with one.
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const realRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;

// One round's thinking per connection: Claude sends a short summary of its
// thinking, llama its raw thinking. Each is the round while it streams: its
// thinking has arrived, its text and tool calls have not.
const CONNECTIONS: { name: string; thinking: ChatMessage }[] = [
  {
    name: "llama",
    thinking: {
      role: "assistant",
      content: "",
      model: "unsloth/Qwen4-35B-A3B-GGUF:Q4_K_XL",
      reasoning: "Okay, the user wants the smaller one.\n\nWeighing the two approaches, then picking the smaller one.\n".repeat(6),
    },
  },
  {
    name: "Claude",
    thinking: {
      role: "assistant",
      content: "",
      model: "claude-sonnet-4-5",
      reasoning: "**Picking the approach**\n\nWeighing the two approaches, then picking the smaller one.",
    },
  },
];
const STATS = { ms: 12345, tokens: 4242 };
// What a thinking round turns into once its thinking is done.
const ended = (m: ChatMessage): ChatMessage => ({ ...m, stats: STATS });
const withCall = (m: ChatMessage): ChatMessage => ({
  ...ended(m),
  toolCalls: [{ id: "call-1", name: "read_file", arguments: '{"path":"notes.md"}' }],
});
const answered = (m: ChatMessage): ChatMessage => ({ ...ended(m), content: "The smaller one, because it fits." });

let host: HTMLDivElement;
let root: Root;
let box: ReturnType<typeof createMessageBox>;

// A reply's turn: the chat puts a user message and the assistant messages of
// one reply in separate bubbles (see the grouping in Chat.tsx), so a reply's
// turn is its assistant messages alone.
const render = (parts: ChatMessage[], streaming: boolean, showSteps = true) => {
  act(() => {
    root.render(
      <MessageBubble
        start={0}
        parts={parts}
        streaming={streaming}
        toolResults={new Map()}
        renderMarkdown={false}
        showModelName={false}
        showSteps={showSteps}
        box={box}
      />,
    );
  });
};

// A Reasoning bar anywhere in the reply, and the reply's steps rows.
const reasoningBars = () => host.querySelectorAll('[aria-label="Reasoning"]');
const stepsRows = () =>
  [...host.querySelectorAll<HTMLElement>('[aria-label^="Steps: "]')].map((s) => s.closest<HTMLElement>(".MuiAccordion-root")!);
// Opens the reply's (only) steps row, as a click on it would.
const openSteps = () => {
  act(() => {
    stepsRows()[0].querySelector<HTMLElement>(".MuiAccordionSummary-root")!.click();
  });
};

const setUp = () => {
  box = createMessageBox("test-session", { load: () => "", save: () => {} });
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
};
const tearDown = () => {
  act(() => root.unmount());
  host.remove();
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = realRO;
};

for (const { name, thinking } of CONNECTIONS) {
  describe(`a ${name} round while it thinks, and once it is done`, () => {
    beforeEach(setUp);
    afterEach(tearDown);

    it("draws no Reasoning bar and no steps row while the thinking streams", () => {
      render([thinking], true);
      expect(reasoningBars(), "a Reasoning bar is drawn while the round thinks").toHaveLength(0);
      expect(stepsRows(), "a steps row is drawn while the round thinks").toHaveLength(0);
      expect(host.querySelectorAll(".MuiAccordion-root")).toHaveLength(0);
      expect(host.textContent).not.toContain("Reasoning");
      // The thinking is not in the chat as text either.
      expect(host.textContent).not.toContain("Weighing");
    });

    it("puts the closed Reasoning bar in the steps row when the reply ends", () => {
      render([thinking], true);
      render([ended(thinking)], false);

      // One steps row, closed, and nothing else for the thinking.
      expect(stepsRows()).toHaveLength(1);
      expect(host.textContent).toContain("1 step");
      expect(host.textContent).not.toContain("Weighing");

      openSteps();
      const bars = reasoningBars();
      expect(bars, "the opened steps row has no Reasoning bar").toHaveLength(1);
      expect(stepsRows()[0].contains(bars[0]), "the Reasoning bar is outside the steps row").toBe(true);
      // The bar itself is closed until it is opened on purpose.
      expect(host.querySelector('[data-testid="reasoning-text"]'), "the Reasoning bar is open by itself").toBeNull();
      expect(host.textContent).not.toContain("Weighing");
    });

    it("puts the closed Reasoning bar in the steps row when the round's tool calls arrive", () => {
      // The reply is still running, but this round's stream has ended: its
      // thinking is done, so its steps row (with the bar) is drawn now.
      render([thinking], true);
      render([withCall(thinking)], true);

      expect(stepsRows()).toHaveLength(1);
      openSteps();
      const bars = reasoningBars();
      expect(bars).toHaveLength(1);
      expect(stepsRows()[0].contains(bars[0])).toBe(true);
      expect(host.querySelector('[data-testid="reasoning-text"]')).toBeNull();
    });

    it("keeps the steps row when the reply goes on to answer", () => {
      render([ended(thinking)], false);
      expect(stepsRows()).toHaveLength(1);

      render([answered(thinking)], false);
      expect(stepsRows()).toHaveLength(1);
      expect(host.textContent).toContain("The smaller one");
      expect(host.textContent).not.toContain("Weighing");
    });

    it("draws nothing for the thinking when Show steps is off", () => {
      render([thinking], true, false);
      expect(reasoningBars()).toHaveLength(0);
      expect(host.textContent).not.toContain("Weighing");
      expect(host.textContent).not.toContain("Reasoning");
    });
  });
}

// Nothing about the connection reaches the chat to draw thinking differently:
// a finished Claude round and a finished llama round draw the same rows.
describe("a Claude reply and a llama reply", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  // Each reply in a fresh chat, so the first one's opened row isn't reused.
  const drawn = (reply: ChatMessage) => {
    tearDown();
    setUp();
    render([reply], false);
    openSteps();
    return { rows: host.querySelectorAll(".MuiAccordion-root").length, bars: reasoningBars().length, text: host.textContent };
  };

  it("draw the same closed Reasoning bar, never the thinking as text", () => {
    const [llama, claude] = CONNECTIONS.map((c) => drawn(ended(c.thinking)));
    for (const d of [llama, claude]) {
      expect(d.bars).toBe(1);
      expect(d.text).not.toContain("Weighing");
      expect(d.text).not.toContain("Picking the approach");
      expect(d.text).not.toContain("Okay, the user");
    }
    expect(llama.rows).toBe(claude.rows);
    expect(llama.text).toBe(claude.text);
  });
});
