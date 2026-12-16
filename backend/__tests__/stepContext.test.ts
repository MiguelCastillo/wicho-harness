import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// A plan step's request is built without the create_plan tool and without the
// text that explains it (a running plan never changes); the main chat's has
// both. The server builds both variants from the same pieces.

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real data folder.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  const dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => dir, default: { ...actual, homedir: () => dir } };
});

// The step framing file can be made to read as missing, the way a deleted or
// broken file does, without touching the shipped one.
const framing = vi.hoisted(() => ({ missing: false }));
vi.mock("../prompt/stepFraming.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../prompt/stepFraming.ts")>();
  return {
    ...actual,
    stepFraming: async (file?: string) =>
      framing.missing ? { text: null, reason: "missing in this test" } : actual.stepFraming(file),
  };
});

const fs = await import("node:fs");
const nodePath = await import("node:path");
const { stepCommandRule, toolRoutes } = await import("../tools/tools.ts");
const { planInstructions } = await import("../tools/plan.ts");
const { stepThreadInstructions, threadInstructions } = await import("../work/threads.ts");
const { stepTodoInstructions, todoInstructions } = await import("../work/todos.ts");
const { replyNoteInstructions, stepReplyNoteInstructions } = await import("../tools/replyNotes.ts");
const { stepFraming } = await import("../prompt/stepFraming.ts");
const { dataDir } = await import("../platform/dataDir.ts");
const { governingRules, stepWorkingRules, workingRules } = await import("../prompt/rules.ts");

const ask = async (extra: Record<string, unknown> = {}, host?: string) => {
  const body = { attachments: [], promptDir: "/work", ...extra };
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  if (host) (req as any).headers = { host };
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await toolRoutes({ req, res, parts: ["tools", "context"], method: "POST", search: "" });
  return JSON.parse(text);
};
const names = (definitions: any[]) => definitions.map((d) => d.function.name);

describe("the tools and prompt of a plan step", () => {
  it("the main chat's request has create_plan and its instructions", async () => {
    const main = await ask({ forSteps: true });
    expect(names(main.definitions)).toContain("create_plan");
    expect(main.systemPrompt).toContain(planInstructions);
  });

  it("a step's request has no create_plan and no plan instructions", async () => {
    const { step } = await ask({ forSteps: true });
    expect(names(step.definitions)).not.toContain("create_plan");
    expect(step.systemPrompt).not.toContain(planInstructions);
    expect(step.systemPrompt).not.toContain("Before calling create_plan");
  });

  it("the other tools are the same, and the threads get the step's own wording", async () => {
    const { definitions, step, systemPrompt } = await ask({ forSteps: true });
    expect(names(step.definitions)).toEqual(names(definitions).filter((n: string) => n !== "create_plan"));
    expect(step.systemPrompt).toContain(stepThreadInstructions);
    expect(step.systemPrompt).not.toContain(threadInstructions);
    expect(systemPrompt).toContain(threadInstructions);
    expect(systemPrompt.length).toBeGreaterThan(step.systemPrompt.length);
  });

  it("only run_command and the start and read job tools have step wording; every other definition is the chat's", async () => {
    const { definitions, step } = await ask({ forSteps: true });
    const chat = new Map(definitions.map((d: any) => [d.function.name, d]));
    const differ = step.definitions.filter((d: any) => JSON.stringify(d) !== JSON.stringify(chat.get(d.function.name)));
    expect(names(differ).sort()).toEqual(["read_job", "run_command", "start_job"]);
  });

  it("the page's own request gets no step variant", async () => {
    expect((await ask()).step).toBeUndefined();
  });

  it("a model that takes no tools has none in a step either", async () => {
    const { step } = await ask({ forSteps: true, withoutTools: true });
    expect(step.definitions).toEqual([]);
  });
});

// A plan step gets no next message, so a command whose result it needs runs
// with run_command (5 minutes in a step), and a background job is for
// something that keeps running while it works, stopped before it finishes.
// The chat's definitions keep their own wording.
describe("a plan step's command and job tools", () => {
  const def = (defs: any[], name: string) => defs.find((d) => d.function.name === name).function;

  it("run_command says 5 minutes in a step, and 2 and start_job for longer in a chat", async () => {
    const { definitions, step } = await ask({ forSteps: true });
    const chat = def(definitions, "run_command");
    const inStep = def(step.definitions, "run_command");
    expect(chat.description).toContain("is stopped after 2 minutes");
    expect(chat.description).toContain("use start_job instead of repeated sleep-and-check commands");
    expect(inStep.description).toContain("is stopped after 5 minutes");
    expect(inStep.description).toContain("If you need a command's result, a test suite included, use this, not start_job");
    expect(inStep.description).not.toContain("2 minutes");
    expect(inStep.parameters).toEqual(chat.parameters);
  });

  it("start_job in a step has no when_done and is for something that keeps running, stopped before the step ends", async () => {
    const { definitions, step } = await ask({ forSteps: true });
    const chat = def(definitions, "start_job");
    const inStep = def(step.definitions, "start_job");
    expect(Object.keys(inStep.parameters.properties)).toEqual(["command", "cwd", "reason"]);
    expect(inStep.parameters.required).toEqual(["command"]);
    expect(inStep.description).not.toContain("when_done");
    expect(inStep.description).toContain("for something that must keep running while you go on working, like a web server");
    expect(inStep.description).toContain("If you need a command's result, use run_command instead (up to 5 minutes)");
    expect(inStep.description).toContain("Stop every job you started with stop_job before you finish the step");
    // The chat's keeps when_done and its wording.
    expect(Object.keys(chat.parameters.properties)).toEqual(["command", "cwd", "reason", "when_done"]);
    expect(chat.description).toContain("pass when_done");
    expect(chat.description).toContain("anything that may take over 2 minutes");
    for (const k of ["command", "cwd", "reason"]) expect(inStep.parameters.properties[k]).toEqual(chat.parameters.properties[k]);
  });

  it("read_job in a step points to the wait, without the chat's advice to end the reply", async () => {
    const { definitions, step } = await ask({ forSteps: true });
    const chat = def(definitions, "read_job");
    const inStep = def(step.definitions, "read_job");
    expect(inStep.description).toContain("To wait for a job to end, pass wait instead of calling it over and over");
    expect(inStep.description).toContain("at most 300 seconds");
    expect(inStep.description).not.toContain("end your reply");
    expect(inStep.description).not.toContain("the user's next message");
    expect(chat.description).toContain("end your reply and let the chat update on the user's next message report the end");
    expect(chat.description).toContain("pass wait instead");
    expect(inStep.parameters).toEqual(chat.parameters);
  });

  it("the step prompt carries the user's rule for commands and jobs; the chat prompt doesn't", async () => {
    const { step, systemPrompt } = await ask({ forSteps: true });
    const rule =
      "Commands in a plan step. If you need a command's result, use run_command (up to 5 minutes). " +
      "If you need something to keep running while you go on working, like a web server, start a " +
      "background job. Stop every job you started before you finish the step.";
    expect(stepCommandRule).toBe(rule);
    expect(step.systemPrompt).toContain(rule);
    expect(systemPrompt).not.toContain("Commands in a plan step");
    // Nothing in the step prompt sends long commands to a job, asks it to
    // read a job before finishing, or mentions when_done.
    for (const s of ["when_done", "read_job", "read its result", "take over", "longer", "next message"]) {
      expect(step.systemPrompt, s).not.toContain(s);
    }
  });

  it("the chat's definitions are the same whether or not a step variant is asked for", async () => {
    const withStep = await ask({ forSteps: true });
    const page = await ask();
    expect(JSON.stringify(withStep.definitions)).toBe(JSON.stringify(page.definitions));
    expect(JSON.stringify(page.definitions)).not.toContain("Stop every job you started");
  });
});

// A step works on its own, so its prompt opens with the step's working rules
// and the step framing; the persona and the user's rules file are for chats
// only. The main chat's prompt is exactly what it was.
describe("a plan step's framing, persona and rules", () => {
  const RULES = "Always answer in haiku, this is a test rule.";
  const rulesFile = () => nodePath.join(dataDir(), "rules.md");
  const withRules = async <T,>(fn: () => Promise<T>): Promise<T> => {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(rulesFile(), RULES);
    try {
      return await fn();
    } finally {
      fs.rmSync(rulesFile(), { force: true });
    }
  };

  it("the step prompt opens with the step working rules and the shipped framing", async () => {
    const text = (await stepFraming()).text;
    expect(text).toBeTruthy();
    const { step } = await ask({ forSteps: true });
    expect(step.systemPrompt).toContain(text);
    expect(step.systemPrompt.startsWith(`${stepWorkingRules(text)}\n\n`)).toBe(true);
  });

  it("the step prompt has no persona text and no rules block, even with a rules file", async () => {
    const { step, personaText } = await withRules(() => ask({ forSteps: true }));
    expect(personaText.trim()).toBeTruthy();
    expect(step.systemPrompt).not.toContain(personaText.trim());
    expect(step.systemPrompt).not.toContain("Standing rules from the user");
    expect(step.systemPrompt).not.toContain(RULES);
  });

  it("the step prompt keeps the project instructions, home folder, working directory and session lines", async () => {
    const chatId = "a51e11e4-7133-4ea5-a9f2-2e2dab22f259";
    const { step, systemPrompt } = await ask(
      { forSteps: true, chatId, projectInstructions: { file: "AGENTS.md", text: "Project rule for this test." } },
      "localhost:5172",
    );
    expect(step.systemPrompt).toContain("Project instructions from AGENTS.md in the working directory.");
    expect(step.systemPrompt).toContain("Project rule for this test.");
    expect(step.systemPrompt).toContain("The user's home folder is ");
    expect(step.systemPrompt).toContain("Working directory: /work");
    expect(step.systemPrompt).toContain(`This session's id is ${chatId}.`);
    // The same closing lines as the main chat's, in the same order.
    const tail = (p: string) => p.slice(p.indexOf("The user's home folder is "));
    expect(tail(step.systemPrompt)).toBe(tail(systemPrompt));
  });

  it("the main prompt still has the persona and the rules, built exactly as before", async () => {
    const main = await withRules(() => ask({ forSteps: true }));
    const page = await withRules(() => ask());
    // The opening the old code built: working rules with the persona, then the
    // user's rules; the rest of the prompt follows unchanged.
    const opening = `${workingRules(true, main.personaText)}\n\n${governingRules(RULES)}\n\n`;
    expect(main.systemPrompt.startsWith(opening)).toBe(true);
    expect(main.systemPrompt.slice(opening.length).startsWith("You have tools.")).toBe(true);
    expect(main.systemPrompt).toContain(RULES);
    expect(main.systemPrompt).toContain(main.personaText.trim());
    expect(main.systemPrompt).not.toContain((await stepFraming()).text);
    // Asking for a step variant doesn't change the main prompt.
    expect(main.systemPrompt).toBe(page.systemPrompt);
  });

  // The tool groups' chat sentences that are wrong for a step: each is in the
  // chat's prompt and replaced in the step's. Approvals still pause a step
  // (the same prompt as in chat), but a note doesn't end its reply, nobody
  // asks it things mid-step, it has no create_plan, and it leaves its
  // worktree for the steps after it.
  const CHAT_ONLY = [
    "this chat stays on the main train of thought with the user",
    "make a plan when files must change",
    "When the user asks you to add, note or park something for later",
    "those are create_plan",
    "and your reply ends after the call",
    "because your reply ends after it",
    "If the user asks about other files or folders on this computer",
    "if they don't, ask what they'd like instead",
    "Remove it with remove_worktree when done",
    "unless the user asked for it",
    "in terms of what the user asked for",
  ];

  it("the step prompt has none of the groups' chat-only sentences, and the chat prompt keeps them all", async () => {
    const { step, systemPrompt } = await ask({ forSteps: true });
    for (const s of CHAT_ONLY) {
      expect(systemPrompt, s).toContain(s);
      expect(step.systemPrompt, s).not.toContain(s);
    }
    for (const [chat, stepText] of [
      [todoInstructions, stepTodoInstructions],
      [replyNoteInstructions, stepReplyNoteInstructions],
    ]) {
      expect(systemPrompt).toContain(chat);
      expect(systemPrompt).not.toContain(stepText);
      expect(step.systemPrompt).toContain(stepText);
    }
  });

  it("the step prompt says how approvals and notes really behave in a step", async () => {
    const { step } = await ask({ forSteps: true });
    expect(step.systemPrompt).toContain("In a plan step a note doesn't end your reply");
    expect(step.systemPrompt).toContain("the step waits for the answer");
    expect(step.systemPrompt).toContain("Leave it in place when this step ends");
    // Groups whose chat wording fits a step are left as they are.
    expect(step.systemPrompt).toContain("You can search the web with web_search");
    expect(step.systemPrompt).toContain("read_image sends a picture the chat already saved");
  });

  it("a missing framing file still gives a working step prompt", async () => {
    framing.missing = true;
    try {
      const { step } = await ask({ forSteps: true });
      expect(step.systemPrompt.startsWith(`${stepWorkingRules(null)}\n\n`)).toBe(true);
      expect(step.systemPrompt).toContain("Working directory: /work");
      expect(names(step.definitions)).not.toContain("create_plan");
      expect(step.definitions.length).toBeGreaterThan(0);
    } finally {
      framing.missing = false;
    }
  });
});
