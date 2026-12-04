import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { DATA_NAME } from "../../shared/lib/dataNames.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real the data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { DEFAULT_RULES, MAX_RULES, ruleRoutes, workingRules } = await import("../prompt/rules.ts");
const { appPersonasDir, loadPersonas } = await import("../prompt/personas.ts");
// The chat's default persona is the app's Builder.md.
const builderText = (await loadPersonas(appPersonasDir())).personas.find((p) => p.name === "Builder")!.instructions;
const { toolRoutes } = await import("../tools/tools.ts");
const { RULE_TOOLS } = await import("../prompt/rules.ts");
const { ApprovalNeeded } = await import("../tools/toolkit.ts");
const { autoApproves } = await import("../../shared/state/autoApprove.ts");

const file = () => path.join(dataDir(home.dir), "rules.md");

const invoke = async (method: string, body?: unknown) => {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    headers: {},
  }) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await ruleRoutes({ req, res, parts: ["rules"], method, search: "" });
  return { status: res.statusCode, body: JSON.parse(text) };
};

const prompt = async () => {
  const req = Readable.from([Buffer.from(JSON.stringify({ attachments: [], promptDir: "/work" }))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  await toolRoutes({ req, res, parts: ["tools", "context"], method: "POST", search: "" });
  return JSON.parse(text).systemPrompt as string;
};

describe("the agent's rules file", () => {
  it("copies the old instructions.md to rules.md once when there is no rules.md, and leaves the old file", async () => {
    await invoke("DELETE");
    const legacy = path.join(dataDir(home.dir), "instructions.md");
    await mkdir(path.dirname(legacy), { recursive: true });
    await writeFile(legacy, "Old rule.");
    expect((await invoke("GET")).body).toEqual({ text: "Old rule.", isDefault: false });
    expect(await readFile(file(), "utf8")).toBe("Old rule.");
    expect(await readFile(legacy, "utf8")).toBe("Old rule.");
    // Once rules.md exists it wins, whatever the old file says.
    await writeFile(legacy, "Changed in the old file.");
    expect((await invoke("GET")).body.text).toBe("Old rule.");
    // Reset removes both names, so the old text doesn't come back.
    const reset = await invoke("DELETE");
    expect(reset.body.isDefault).toBe(true);
    await expect(readFile(legacy)).rejects.toThrow(/ENOENT/);
    expect((await invoke("GET")).body.isDefault).toBe(true);
  });

  it("is the default when the file is missing", async () => {
    expect((await invoke("GET")).body).toEqual({ text: DEFAULT_RULES, isDefault: true });
  });

  it("is written by save and read back", async () => {
    const out = await invoke("PUT", { text: "Answer in French." });
    expect(out.body).toEqual({ text: "Answer in French.", isDefault: false });
    expect(await readFile(file(), "utf8")).toBe("Answer in French.");
    expect((await invoke("GET")).body).toEqual({ text: "Answer in French.", isDefault: false });
  });

  it("can be saved empty, which means no extra rules rather than the default", async () => {
    await invoke("PUT", { text: "" });
    expect((await invoke("GET")).body).toEqual({ text: "", isDefault: false });
  });

  it("is removed by reset, so the default applies again", async () => {
    await invoke("PUT", { text: "x" });
    expect((await invoke("DELETE")).body).toEqual({ text: DEFAULT_RULES, isDefault: true });
    await expect(readFile(file())).rejects.toThrow(/ENOENT/);
    // Resetting with nothing to remove is fine.
    expect((await invoke("DELETE")).body.isDefault).toBe(true);
  });

  it("refuses text over the limit with the sizes in the message, and keeps the old file", async () => {
    await invoke("PUT", { text: "keep me" });
    await expect(invoke("PUT", { text: "a".repeat(MAX_RULES + 1) })).rejects.toThrow(/limit is 20000/);
    expect(await readFile(file(), "utf8")).toBe("keep me");
    expect((await invoke("PUT", { text: "a".repeat(MAX_RULES) })).status).toBe(200);
  });

  it("must be a string", async () => {
    await expect(invoke("PUT", { text: 3 })).rejects.toThrow(/string/);
  });
});

describe("the system prompt", () => {
  it("opens with the built-in way of working, then the labelled rules, the tools' help, the home folder, and the working directory last", async () => {
    await invoke("PUT", { text: "Be brief." });
    const parts = (await prompt()).split("\n\n");
    expect(parts[0]).toBe(workingRules(true, builderText));
    expect(parts[1]).toMatch(new RegExp(`^Standing rules from the user\\..*~/${DATA_NAME.replace(".", "\\.")}/rules\\.md.*with or without tools.*built-in`, "s"));
    expect(parts[2]).toBe("Be brief.");
    expect(parts[3]).toMatch(/^You have tools/);
    expect(parts[3]).toContain("never write a tool call as text");
    expect(parts[4]).toMatch(/add_rule/);
    expect(parts.at(-2)).toBe(`The user's home folder is ${home.dir}.`);
    expect(parts.at(-1)).toBe("Working directory: /work");
  });

  it("has no rules block without a file or for an empty one, and keeps the built-in way of working", async () => {
    expect(DEFAULT_RULES).toBe("");
    for (const set of [() => invoke("DELETE"), () => invoke("PUT", { text: "  \n" })]) {
      await set();
      const parts = (await prompt()).split("\n\n");
      expect(parts[0]).toBe(workingRules(true, builderText));
      expect(parts[1]).toMatch(/^You have tools/);
      expect(parts[1]).toContain("never write a tool call as text");
      expect(parts.some((p) => p.startsWith("Standing rules"))).toBe(false);
    }
  });

  it("tells a model with tools to use the note tools, Builder to check docs and show commits, and one without tools to write plain lines", () => {
    expect(workingRules(true)).toMatch(/add_action_item/);
    expect(workingRules(true)).toMatch(/provider's prices, limits or API behaviour on what you have just looked at or read in its own docs/);
    expect(workingRules(true, builderText)).toContain("git --no-pager show --stat --oneline HEAD");
    expect(workingRules(false, builderText)).not.toMatch(/add_action_item|add_idea|tool/);
    expect(workingRules(false)).toMatch(/"Your action: …", in bold/);
  });

  it("puts the look-first and find-the-cause habits in the baseline for any persona, with tools on only", () => {
    for (const persona of ["", "- Be an explainer.", builderText]) {
      const text = workingRules(true, persona);
      expect(text).toContain("look first with the tools you have");
      expect(text).toContain("say what you tried");
      expect(text).toContain("answering includes looking: read, search and run read-only commands freely");
      expect(text).toContain("do it now instead of offering it or listing it as a gap");
      expect(text).not.toContain("the one step that would settle it");
      expect(text).toContain("find the cause before changing anything");
      expect(text).toContain("Don't agree just to agree");
    }
    for (const persona of ["", builderText]) {
      const text = workingRules(false, persona);
      expect(text).not.toContain("look first");
      expect(text).not.toContain("find the cause");
      expect(text).not.toContain("agree just to agree");
    }
  });

  it("tells every persona to treat unfamiliar files as possibly the user's own work, with tools on only", () => {
    const line = "Treat unfamiliar files or changes as possibly the user's own work: look before you overwrite or delete them.";
    for (const persona of ["", "- Be an explainer.", builderText]) {
      expect(workingRules(true, persona)).toContain(line);
      expect(workingRules(false, persona)).not.toContain(line);
      expect(workingRules(false, persona)).not.toMatch(/tool/);
    }
  });

  it("tells every persona, with tools on or off, that a correction or scope limit stays in force until lifted", () => {
    const line = "A correction or scope limit from the user stays in force on later turns until the user lifts it.";
    for (const persona of ["", "- Be an explainer.", builderText]) {
      expect(workingRules(true, persona)).toContain(line);
      expect(workingRules(false, persona)).toContain(line);
      expect(workingRules(false, persona)).not.toMatch(/tool/);
    }
  });

  it("tells the Builder, and only the Builder, to match the surrounding code's style", () => {
    const line = "Match the structure, naming, style and comment density of the surrounding code.";
    expect(builderText).toContain(line);
    expect(workingRules(true, builderText)).toContain(line);
    expect(workingRules(true)).not.toContain(line);
    expect(workingRules(true, "- Be an explainer.")).not.toContain(line);
    expect(workingRules(false, builderText)).not.toContain(line);
    expect(workingRules(false, builderText)).not.toMatch(/tool/);
  });

  it("keeps the Idea and Your action lines and the couldn't-check line with tools off", () => {
    const text = workingRules(false);
    expect(text).toMatch(/starting "Idea: …"/);
    expect(text).toMatch(/"Your action: …", in bold/);
    expect(text.endsWith("- Say what you don't know or couldn't check.")).toBe(true);
    expect(text).not.toMatch(/add_action_item|add_idea|tool|read-only commands|do it now/);
  });

  it("puts the persona after the harness and the baseline, and leaves it out with tools off", () => {
    const text = workingRules(true, "- Be an explainer.");
    expect(text.endsWith("- Be an explainer.")).toBe(true);
    expect(text).not.toContain("git --no-pager show");
    expect(text.indexOf("add_action_item")).toBeLessThan(text.indexOf("If the user's message is a question"));
    expect(text.indexOf("If the user's message is a question")).toBeLessThan(text.indexOf("Be an explainer"));
    expect(workingRules(false, "- Be an explainer.")).not.toContain("Be an explainer");
    expect(workingRules(true)).not.toContain("Finish the work");
  });

  it("is the same for every session except the last line", async () => {
    await invoke("DELETE");
    expect(await prompt()).toBe(await prompt());
  });

  it("still carries the rules, and nothing about tools, when tools are off", async () => {
    await invoke("PUT", { text: "Be brief." });
    const { save } = await import("../sessions/store.ts").then((m) => ({ save: (m as any).save }));
    const store = await (await import("../sessions/store.ts")).load();
    await save({ ...store, toolsEnabled: false });
    try {
      const text = await prompt();
      expect(text.startsWith(workingRules(false))).toBe(true);
      expect(text).toContain("Standing rules from the user.");
      expect(text).toContain("Be brief.");
      expect(text).not.toContain("You have tools");
      expect(text).not.toContain("Working directory");
    } finally {
      await save(store);
    }
  });
});

describe("change_rule", () => {
  const ctx = (approved: string | null = null) => ({ approved }) as any;
  const change = RULE_TOOLS.find((t) => t.name === "change_rule")!;
  const run = (args: unknown, approved: string | null = null) => change.run(ctx(approved), args);
  const asked = async (args: unknown) => {
    try {
      await run(args);
    } catch (e) {
      if (e instanceof ApprovalNeeded) return e.approval;
      throw e;
    }
    throw new Error("expected an approval");
  };
  const approved = async (args: unknown) => run(args, JSON.stringify(await asked(args)));
  const three = "- Be brief.\n- Check git first.\n- Answer in French.\n";

  it("replaces one line in place and leaves the others", async () => {
    await invoke("PUT", { text: three });
    const out = await approved({ old_text: "Check git first.", new_text: "Check git log before naming an author." });
    expect(out).toMatch(/Changed the rule/);
    expect(await readFile(file(), "utf8")).toBe("- Be brief.\n- Check git log before naming an author.\n- Answer in French.\n");
  });

  it("matches after trimming whitespace and a leading '- '", async () => {
    await invoke("PUT", { text: three });
    await approved({ old_text: "  -   Check   git first. ", new_text: "- Check git twice." });
    expect(await readFile(file(), "utf8")).toBe("- Be brief.\n- Check git twice.\n- Answer in French.\n");
  });

  it("deletes only that line when new_text is empty or missing", async () => {
    await invoke("PUT", { text: three });
    expect(await approved({ old_text: "Check git first.", new_text: "" })).toMatch(/Deleted the rule/);
    expect(await readFile(file(), "utf8")).toBe("- Be brief.\n- Answer in French.\n");
    await approved({ old_text: "- Be brief." });
    expect(await readFile(file(), "utf8")).toBe("- Answer in French.\n");
  });

  it("asks first with the exact change as a diff, and writes nothing until approved", async () => {
    await invoke("PUT", { text: three });
    const approval = (await asked({ old_text: "Be brief.", new_text: "Be short.", reason: "You asked me to reword it" })) as any;
    expect(approval).toMatchObject({ type: "change", path: file(), action: "edit", reason: "You asked me to reword it" });
    expect(approval.diff).toContain("-- Be brief.");
    expect(approval.diff).toContain("+- Be short.");
    expect(await readFile(file(), "utf8")).toBe(three);
    // A refused approval leaves the file as it was: no approval, no write.
    await expect(run({ old_text: "Be brief.", new_text: "Be short." }, null)).rejects.toBeInstanceOf(ApprovalNeeded);
    expect(await readFile(file(), "utf8")).toBe(three);
  });

  it("asks again if the file changed after the user saw the diff", async () => {
    await invoke("PUT", { text: three });
    const args = { old_text: "Be brief.", new_text: "Be short." };
    const approval = await asked(args);
    await invoke("PUT", { text: `${three}- Something else.\n` });
    await expect(run(args, JSON.stringify(approval))).rejects.toBeInstanceOf(ApprovalNeeded);
  });

  it("says which rules exist when no line matches, and writes nothing", async () => {
    await invoke("PUT", { text: three });
    const err = await run({ old_text: "Not a rule", new_text: "x" }).catch((e) => e);
    expect(err.message).toMatch(/No line of the rules matches/);
    expect(err.message).toContain('"Be brief."');
    expect(err.message).toContain('"Answer in French."');
    expect(await readFile(file(), "utf8")).toBe(three);
  });

  it("refuses when several lines match", async () => {
    await invoke("PUT", { text: "- Be brief.\n- Other.\n- Be brief.\n" });
    await expect(run({ old_text: "Be brief.", new_text: "Be short." })).rejects.toThrow(/2 lines of the rules match/);
  });

  it("refuses a replacement equal to the old line, an empty old_text, a long one, and a result past the size limit", async () => {
    await invoke("PUT", { text: three });
    await expect(run({ old_text: "Be brief.", new_text: "- Be brief." })).rejects.toThrow(/same as the existing rule/);
    await expect(run({ old_text: "  " })).rejects.toThrow(/old_text is required/);
    await expect(run({ old_text: "Be brief.", new_text: "a".repeat(601) })).rejects.toThrow(/one sentence/);
    await invoke("PUT", { text: `- Be brief.\n${"a".repeat(MAX_RULES - 20)}` });
    await expect(run({ old_text: "Be brief.", new_text: "b".repeat(100) })).rejects.toThrow(/over 20000/);
  });

  it("is never approved by 'approve all changes'", async () => {
    await invoke("PUT", { text: three });
    const approval = (await asked({ old_text: "Be brief.", new_text: "Be short." })) as any;
    expect(autoApproves({ changes: true }, approval)).toBe(false);
  });
});

describe("add_rule", () => {
  const ctx = (approved: string | null = null) => ({ approved }) as any;
  const run = (args: unknown, approved: string | null = null) => RULE_TOOLS[0].run(ctx(approved), args);
  const asked = async (args: unknown) => {
    try {
      await run(args);
    } catch (e) {
      if (e instanceof ApprovalNeeded) return e.approval;
      throw e;
    }
    throw new Error("expected an approval");
  };

  it("asks first with the exact line as a diff, and writes nothing until approved", async () => {
    await invoke("PUT", { text: "Be brief." });
    const approval = await asked({ text: "Check git before saying who wrote a commit.", reason: "You asked me to keep that" });
    expect(approval).toMatchObject({ type: "change", path: file(), action: "edit", reason: "You asked me to keep that" });
    expect((approval as any).diff).toContain("+- Check git before saying who wrote a commit.");
    expect(await readFile(file(), "utf8")).toBe("Be brief.");
  });

  it("appends the line once the user approved exactly that", async () => {
    await invoke("PUT", { text: "Be brief.\n" });
    const args = { text: "- Check git first." };
    const approval = await asked(args);
    const out = await run(args, JSON.stringify(approval));
    expect(out).toMatch(/Added to your standing rules: - Check git first\./);
    expect(await readFile(file(), "utf8")).toBe("Be brief.\n- Check git first.\n");
  });

  it("asks again if the file changed after the user saw the diff", async () => {
    await invoke("PUT", { text: "Be brief." });
    const args = { text: "Check git first." };
    const approval = await asked(args);
    await invoke("PUT", { text: "Be brief.\nSomething else." });
    await expect(run(args, JSON.stringify(approval))).rejects.toBeInstanceOf(ApprovalNeeded);
  });

  it("creates the file from the default when there is none", async () => {
    await invoke("DELETE");
    const approval = await asked({ text: "Check git first." });
    expect((approval as any).action).toBe("create");
    await run({ text: "Check git first." }, JSON.stringify(approval));
    expect(await readFile(file(), "utf8")).toBe("- Check git first.\n");
  });

  it("refuses an empty rule, a repeat, a long one, and one that would pass the size limit", async () => {
    await invoke("PUT", { text: "- Be brief." });
    await expect(run({ text: "  " })).rejects.toThrow(/text is required/);
    await expect(run({ text: "Be brief." })).rejects.toThrow(/already in the rules/);
    await expect(run({ text: "a".repeat(601) })).rejects.toThrow(/one sentence/);
    await invoke("PUT", { text: "a".repeat(MAX_RULES - 5) });
    await expect(run({ text: "Check git first." })).rejects.toThrow(/over 20000/);
  });

  it("is never approved by 'approve all changes'", async () => {
    await invoke("PUT", { text: "Be brief." });
    const approval = (await asked({ text: "Check git first." })) as any;
    expect(autoApproves({ changes: true }, approval)).toBe(false);
    expect(autoApproves({ changes: true }, { ...approval, path: "/x/README.md" })).toBe(true);
  });
});
