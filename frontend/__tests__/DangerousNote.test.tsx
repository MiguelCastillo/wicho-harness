import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DangerousNote from "../components/settings/DangerousNote";
import type { Approval } from "../../shared/types/index";

// The approval prompt for a command: the note follows what the server sent
// (`dangerous`), never the command's own text. The server sets the mark from
// the project's permissions rules — a command matching an ask rule carries the
// rule's label and reason (backend/sessions/runners.ts askUser); there is no
// hardcoded list and no setting for it any more.

describe("the approval prompt for a command", () => {
  const plain: Approval = { type: "command", command: "ls", cwd: "/x" };
  const listed: Approval = {
    type: "command",
    command: "rm -rf build",
    cwd: "/x",
    dangerous: [{ id: "^rm\\b", label: "Deletes", description: "Recursive deletes ask in this project." }],
  };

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