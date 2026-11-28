// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Button } from "@mui/material";
import { NoticeAlert } from "../components/shared/NoticeAlert";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = undefined;
});

function draw(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

describe("NoticeAlert", () => {
  it("draws its buttons after the message, never in the Alert action slot", () => {
    const el = draw(
      <NoticeAlert severity="warning" actions={<Button>Try again</Button>}>
        Cannot reach the server
      </NoticeAlert>,
    );
    expect(el.querySelector(".MuiAlert-action")).toBeNull();
    const message = el.querySelector(".MuiAlert-message")!;
    const button = el.querySelector("button")!;
    expect(message.contains(button)).toBe(true);
    expect(message.textContent).toContain("Cannot reach the server");
    const text = [...message.childNodes].findIndex((n) => n.textContent?.includes("Cannot reach"));
    const row = [...message.childNodes].findIndex((n) => n.contains(button));
    expect(row).toBeGreaterThan(text);
  });

  it("draws no button row without actions", () => {
    const el = draw(<NoticeAlert severity="info">Just a note</NoticeAlert>);
    expect(el.querySelector("button")).toBeNull();
    expect(el.querySelector(".MuiStack-root")).toBeNull();
  });
});
