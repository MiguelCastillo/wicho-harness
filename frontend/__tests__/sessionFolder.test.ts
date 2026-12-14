import { describe, expect, it } from "vitest";
import { folderChangeUnfreezes, folderForNewChat, folderIsFrozen, folderName } from "../state/sessionFolder";

describe("the folder chip's rules", () => {
  it("unfreezes the prompt's folder and the project instructions on a folder change", () => {
    // Both fields must be present and undefined ("unfixed, read it again"),
    // not left out: a missing key may mean the change never touches them.
    const unfixed = folderChangeUnfreezes();
    expect("promptDir" in unfixed).toBe(true);
    expect(unfixed.promptDir).toBeUndefined();
    expect("projectInstructions" in unfixed).toBe(true);
    expect(unfixed.projectInstructions).toBeUndefined();
  });

  it("unfreezes on setting, changing or clearing the folder mid-chat, and the chip is a picker again", () => {
    // A chat that started: the folder and the instructions are fixed, the
    // persona is fixed. Setting, changing or clearing the folder all go
    // through one change (Chat.tsx changeWorkingDir), each merging the same
    // unfreeze, so one merge over the started state covers all three.
    const started = {
      workingDir: "/old",
      promptDir: "/old",
      projectInstructions: { file: "AGENTS.md", text: "old" },
      persona: "Builder",
      personaText: "Look, don't touch.",
    };
    for (const workingDir of ["/new", null]) {
      const next = { ...started, workingDir, ...folderChangeUnfreezes() };
      expect(next.promptDir).toBeUndefined();
      expect(next.projectInstructions).toBeUndefined();
      // The chip is a picker again until the next reply fixes the folder.
      expect(folderIsFrozen(next.promptDir)).toBe(false);
      // The persona stays fixed: it is not project-specific.
      expect(next.persona).toBe("Builder");
      expect(next.personaText).toBe("Look, don't touch.");
    }
  });

  it("says the chat has started once the first reply fixes the prompt's folder", () => {
    expect(folderIsFrozen(undefined)).toBe(false);
    expect(folderIsFrozen("/work")).toBe(true);
    // A chat that started with no folder is fixed too.
    expect(folderIsFrozen(null)).toBe(true);
  });

  it("is open again after a compaction, until the next reply fixes the folder", () => {
    // A finished compaction resets the saved folder to undefined, so the chip
    // is not frozen while the next reply is still to be sent.
    expect(folderIsFrozen(undefined)).toBe(false);
  });

  it("shows the last part of the path", () => {
    expect(folderName("/Users/me/app")).toBe("app");
    expect(folderName("/Users/me/app/")).toBe("app");
    expect(folderName("/")).toBe("/");
  });

  it("starts a new chat in the folder of the one that was open", () => {
    expect(folderForNewChat("/work")).toBe("/work");
    expect(folderForNewChat(null)).toBeNull();
  });
});
