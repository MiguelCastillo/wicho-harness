import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// Two consecutive replies in one chat, with the user changing nothing, must
// send the same system prompt and the same tool definitions. Claude's
// preserved thinking checks the request's start (system, tools, earlier
// messages) and a 400 follows when a later reply's differs, so anything that
// drifts on its own (a date, a todo, a worktree status) breaks thinking.
//
// The system prompt's parts, and why each is stable: the built-in rules and
// the home folder are constants; the working directory and the project's
// instructions are fixed with the chat's first reply; the persona's text is
// fixed the same way; the session's own line names the chat and its port.
// The tool definitions are a fixed list, offered or not by Settings. The
// things that do change (the user's rules file, skills, attachments,
// Settings) are a change, not drift. A skill list can change either because
// the user's skills folder changed or because the chat's working directory
// changed, since a project can carry its own skills folder; the second is the
// chat's own environment changing, not the user's files. The chat update (a
// changed folder, thread endings) goes in the user message, never the system
// prompt.
//
// Home folder pointed at a temp one, so the real settings, rules and skills
// are untouched.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { toolRoutes } = await import("../tools/tools.ts");
const { load, save } = await import("../sessions/store.ts");

const ID = "2e940260-9cb3-45c2-be3d-4dc0e2f25c5f";

// A working directory that exists, so the answer keeps it: the chat's
// environment is unchanged between the two replies.
const work = path.join(home.dir, "work");
await mkdir(work, { recursive: true });

const rulesFile = () => path.join(dataDir(home.dir), "rules.md");
const setRules = async (text: string | null) => {
  if (text === null) return rm(rulesFile(), { force: true });
  await mkdir(path.dirname(rulesFile()), { recursive: true });
  await writeFile(rulesFile(), text);
};

// One ask of the context route, as a run's buildEnv makes it: the session's
// stored environment, with the persona's text and project instructions
// already fixed at the first reply.
const ask = async (host = "localhost:5173") => {
  const req = Readable.from([Buffer.from(JSON.stringify({
    attachments: [],
    workingDir: work,
    promptDir: work,
    chatId: ID,
    personaText: "Finish the work the user asked for.",
    projectInstructions: null,
  }))]) as unknown as IncomingMessage;
  (req as any).headers = { host };
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await toolRoutes({ req, res, parts: ["tools", "context"], method: "POST", search: "" });
  return JSON.parse(text);
};

describe("the system prompt and tools between two replies", () => {
  it("are identical when nothing the user controls changed", async () => {
    await setRules("Be brief.");
    const first = await ask();
    const second = await ask();
    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second.definitions).toEqual(first.definitions);
    expect(second.offered).toEqual(first.offered);
    // The chat update is stable too: it goes in the user message, and a
    // change in it would ride along with the next reply.
    expect(second.update).toBe(first.update);
  });

  it("hold across a settings reload, with skills and rules in place", async () => {
    const skillsDir = path.join(dataDir(home.dir), "skills", "pdf-forms");
    await mkdir(skillsDir, { recursive: true });
    await writeFile(path.join(skillsDir, "SKILL.md"), "---\nname: pdf-forms\ndescription: Fill in and check PDF forms\n---\nInstructions.\n");
    const store = await load();
    await save(store);
    const first = await ask();
    // A second reply after the settings were read and saved again: same
    // files on disk, so the answer must be the same.
    await save(await load());
    const second = await ask();
    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second.definitions).toEqual(first.definitions);
    expect(first.systemPrompt).toContain("pdf-forms");
  });

  it("keep the session's line the same whatever port the request came to", async () => {
    await setRules(null);
    const first = await ask("localhost:5173");
    const second = await ask("localhost:5173");
    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(first.systemPrompt).toContain(`This session's id is ${ID}.`);
  });
});