import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DangerousNote, { offersSessionWide } from "../components/settings/DangerousNote";
import type { Approval } from "../../shared/types/index";

// The approval prompt for a command: the note and the session-wide option follow
// what the server sent (`dangerous`), never the command's own text. The server
// sets the mark from the project's permissions rules — a command matching an
// ask rule carries the rule's label and reason (backend/sessions/runners.ts
// askUser); there is no hardcoded list and no setting for it any more.

describe("the approval prompt for a command", () => {
  const plain: Approval = { type: "command", command: "ls", cwd: "/x" };
  const listed: Approval = {
    type: "command",
    command: "rm -rf build",
    cwd: "/x",
    dangerous: [{ id: "^rm\\b", label: "Deletes", description: "Recursive deletes ask in this project." }],
  };

  it("offers the session-wide option for an ordinary command", () => {
    expect(offersSessionWide(plain)).toBe(true);
  });

  it("does not offer it when the server says the command matches an ask rule", () => {
    expect(offersSessionWide(listed)).toBe(false);
  });

  it("does not decide from the command's text: a command that looks dangerous but has no server mark still follows the server", () => {
    expect(offersSessionWide({ ...plain, command: "rm -rf /" })).toBe(true);
  });

  it("an empty list from the server is not a match", () => {
    expect(offersSessionWide({ ...plain, dangerous: [] })).toBe(true);
  });

  it("shows the server's plain reason", () => {
    const html = renderToStaticMarkup(<DangerousNote approval={listed} />);
    expect(html).toContain("Deletes");
    expect(html).toContain("Recursive deletes ask in this project.");
    expect(html).toContain("every time");
  });

  it("draws nothing for an ordinary command or another kind of approval", () => {
    expect(renderToStaticMarkup(<DangerousNote approval={plain} />)).toBe("");
    expect(renderToStaticMarkup(<DangerousNote approval={{ type: "worktree", action: "remove", repo: "/r", branch: "b", path: "/w" }} />)).toBe("");
  });
});