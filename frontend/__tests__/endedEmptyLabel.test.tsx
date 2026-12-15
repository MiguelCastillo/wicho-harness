// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageBubble } from "../components/chat/Chat";
import EndedEmptyNote from "../components/chat/EndedEmptyNote";
import VerificationLine from "../components/chat/VerificationLine";
import { createMessageBox } from "../state/messageBox";
import { isAppWritten, isRetryNote } from "../state/verificationCorrection";
import { lastEditable } from "../state/editLast";
import { pinKeyFor } from "../scroll/pinTarget";
import { projectLineTurnStart } from "../state/projectLineTurn";
import { REASONING_RETRY_NOTE } from "../../shared/harness/index";
import type { ChatMessage } from "../../shared/types/index";

// A round that ended its reasoning with no text and no tool call is left out
// of requests (marked `endedEmpty`), but stays on screen as it streamed: its
// thinking in its steps row, with a short label under the reply. The note the
// loop adds after it (marked `retryNote`) is one status line, like the
// check-in, never the user's message.

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const THOUGHT = "Weighing how to write the solver, then";
const question: ChatMessage = { role: "user", content: "Write the solver." };
const round: ChatMessage = { role: "assistant", content: "", reasoning: THOUGHT, stats: { ms: 4000 }, endedEmpty: true };
const note: ChatMessage = { role: "user", content: REASONING_RETRY_NOTE, retryNote: true };
const answer: ChatMessage = { role: "assistant", content: "Wrote solver.ts." };
const chat = [question, round, note, answer];

const RETRIED = "Ended without a tool call or a reply, so it was asked again";
const STOPPED = "Ended without a tool call or a reply again, so the reply stopped";

describe("the label under a round that ended without a tool call or a reply", () => {
  it("says it was asked again when the note follows it", () => {
    expect(renderToStaticMarkup(<EndedEmptyNote parts={[round]} retried />)).toContain(RETRIED);
  });

  it("says the reply stopped when it was the second such round", () => {
    expect(renderToStaticMarkup(<EndedEmptyNote parts={[{ role: "assistant", content: "Read it." }, round]} />)).toContain(STOPPED);
  });

  it("shows nothing under any other reply", () => {
    expect(renderToStaticMarkup(<EndedEmptyNote parts={[answer]} retried />)).toBe("");
    expect(renderToStaticMarkup(<EndedEmptyNote parts={[{ role: "assistant", content: "Half", cutOff: true }]} />)).toBe("");
  });
});

describe("the round in its reply", () => {
  let host: HTMLDivElement;
  let root: Root;
  const realRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  beforeEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = realRO;
  });
  const render = (showSteps: boolean) =>
    act(() => {
      root.render(
        <MessageBubble
          start={1}
          parts={[round]}
          streaming={false}
          toolResults={new Map()}
          renderMarkdown={false}
          showModelName={false}
          showSteps={showSteps}
          box={createMessageBox("test-session", { load: () => "", save: () => {} })}
          retried
        />,
      );
    });

  it("keeps its thinking in its steps row, with the label under the reply", () => {
    render(true);
    expect(host.textContent).toContain("1 step");
    act(() => host.querySelector<HTMLElement>('[aria-label^="Steps: "]')!.closest(".MuiAccordion-root")!.querySelector<HTMLElement>(".MuiAccordionSummary-root")!.click());
    expect(host.querySelectorAll('[aria-label="Reasoning"]')).toHaveLength(1);
    expect(host.querySelector("[data-ended-empty]")?.textContent).toBe(RETRIED);
  });

  it("still has the label with Show steps off", () => {
    render(false);
    expect(host.querySelector("[data-ended-empty]")?.textContent).toBe(RETRIED);
  });
});

describe("the note after it", () => {
  it("is drawn as one status line, not the instruction sent to the model", () => {
    const out = renderToStaticMarkup(<VerificationLine message={note} />);
    expect(out).toContain("Asked to continue");
    expect(out).not.toContain("Continue from where you stopped");
    expect(out).not.toContain("data-verification");
  });

  it("is the app's message, never the user's", () => {
    expect(isRetryNote(note)).toBe(true);
    expect(isAppWritten(note)).toBe(true);
    // Known by its mark, never by its text.
    expect(isRetryNote({ role: "user", content: REASONING_RETRY_NOTE } as ChatMessage)).toBe(false);
    expect(lastEditable(chat, false, false)?.index).toBe(0);
    expect(pinKeyFor(chat, "next").ordinal).toBe(1);
    expect(projectLineTurnStart([{ start: 2, parts: [note] }], 1)).toBeUndefined();
  });
});
