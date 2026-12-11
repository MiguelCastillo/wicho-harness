// The write tools refuse a file that changed since the model read it. The
// refusal names the file, the likely cause (a command the model ran) and what
// to do next (read again, edit with the write tools).

import { describe, expect, it } from "vitest";
import { markRead, requireRead } from "../tools/reads.ts";

describe("a file changed since the model read it", () => {
  it("is refused with a message that says why and what to do next", () => {
    markRead("changed-chat", "/repo/a.ts", "one\n");
    expect(() => requireRead("changed-chat", "/repo/a.ts", "one\n")).not.toThrow();
    let message = "";
    try {
      requireRead("changed-chat", "/repo/a.ts", "two\n");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("/repo/a.ts changed since you last read it");
    expect(message).toContain("a command you ran");
    expect(message).toMatch(/edit_file or write_file/);
  });
});
