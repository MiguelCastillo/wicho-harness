// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { MessageBubble } from "../components/chat/Chat";
import { createMessageBox } from "../state/messageBox";
import type { ChatMessage } from "../../shared/types/index";

// A tool that saved a picture (a screenshot, say) carries its refs on the tool
// message: the chat draws the same thumbnails it draws for a picture you sent,
// and clicking one opens the same full-size viewer. The picture stays once
// drawn ("What's on screen stays"): a finished reply shows it whether or not
// Show steps is on.

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no ResizeObserver, and the chat measures text with one.
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const realRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;

const SESSION = "test-session";
const ref = { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", mediaType: "image/png" };
const src = `/api/sessions/${SESSION}/images/${ref.id}`;

// One reply that took a screenshot: the assistant round calls the tool, and
// the tool's result message carries the saved picture's ref.
const shotCall = { id: "call-1", name: "page_screenshot", arguments: '{"url":"http://x/"}' };
const turn = (images?: ChatMessage["images"]): ChatMessage[] => [
  { role: "assistant", content: "", toolCalls: [shotCall], stats: { ms: 100, tokens: 10 } },
  { role: "assistant", content: "Here is the page." },
];
const toolResults = (images?: ChatMessage["images"]) =>
  new Map<string, ChatMessage>([
    ["call-1", { role: "tool", toolCallId: "call-1", content: "Screenshot was saved.", images } as ChatMessage],
  ]);

let host: HTMLDivElement;
let root: Root;
let box: ReturnType<typeof createMessageBox>;

const render = (parts: ChatMessage[], results: Map<string, ChatMessage>, showSteps = true) => {
  act(() => {
    root.render(
      <MessageBubble
        start={0}
        parts={parts}
        streaming={false}
        toolResults={results}
        renderMarkdown={false}
        showModelName={false}
        showSteps={showSteps}
        box={box}
        sessionId={SESSION}
      />,
    );
  });
};

const thumbnails = () => [...host.querySelectorAll("img")].filter((i) => i.getAttribute("src") === src);

const setUp = () => {
  box = createMessageBox(SESSION, { load: () => "", save: () => {} });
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

describe("a tool's saved picture in a finished reply", () => {
  beforeEach(setUp);
  afterEach(tearDown);

  it("draws a thumbnail from the session's image store", () => {
    render(turn(), toolResults([ref]));
    const thumbs = thumbnails();
    expect(thumbs, "the saved picture is drawn as a thumbnail").toHaveLength(1);
    expect(thumbs[0].getAttribute("alt")).toBe("image/png");
  });

  it("stays with Show steps off", () => {
    render(turn(), toolResults([ref]), false);
    expect(thumbnails(), "the thumbnail is drawn with steps hidden").toHaveLength(1);
  });

  it("opens the full-size viewer when clicked", async () => {
    render(turn(), toolResults([ref]));
    act(() => thumbnails()[0].click());
    // MUI's Dialog animates in; give it a moment to land in the document.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    const full = document.querySelector<HTMLImageElement>('img[alt="Full size"]');
    expect(full, "clicking the thumbnail opens the viewer").not.toBeNull();
    expect(full?.getAttribute("src")).toBe(src);
  });

  it("draws nothing when the tool result carries no picture", () => {
    render(turn(), toolResults(undefined));
    expect(thumbnails()).toHaveLength(0);
  });
});