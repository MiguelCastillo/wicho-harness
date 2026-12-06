import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dataDir } from "../platform/dataDir.ts";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSkills, skillSources } from "../prompt/skills.ts";

// Every test builds its own folder under the system temp folder; the real
// the data folder is never read.
const tmp = () => mkdtemp(path.join(os.tmpdir(), "wicho-skills-"));

async function skill(root: string, folder: string, text: string) {
  await mkdir(path.join(root, folder), { recursive: true });
  await writeFile(path.join(root, folder, "SKILL.md"), text);
}

describe("loadSkills", () => {
  it("reads name, description and instructions, and ignores unknown fields", async () => {
    const root = await tmp();
    await skill(root, "pdf", "---\nname: pdf-forms\ndescription: Fill PDFs\nlicense: MIT\n---\nDo this.\n");
    const { skills, problems } = await loadSkills([{ name: "t", dir: root }]);
    expect(problems).toEqual([]);
    expect(skills).toEqual([
      { name: "pdf-forms", description: "Fill PDFs", instructions: "Do this.", dir: path.join(root, "pdf") },
    ]);
  });

  it("treats a missing folder as no skills", async () => {
    const root = await tmp();
    expect(await loadSkills([{ name: "t", dir: path.join(root, "nope") }])).toEqual({ skills: [], problems: [] });
  });

  it("skips a skill with no header, name or description, with a plain message", async () => {
    const root = await tmp();
    await skill(root, "a", "Just text");
    await skill(root, "b", "---\ndescription: x\n---\nBody");
    await skill(root, "c", "---\nname: c\n---\nBody");
    await mkdir(path.join(root, "empty"));
    const { skills, problems } = await loadSkills([{ name: "t", dir: root }]);
    expect(skills).toEqual([]);
    expect(problems.map((p) => p.file)).toEqual([path.join("a", "SKILL.md"), path.join("b", "SKILL.md"), path.join("c", "SKILL.md")]);
    expect(problems[0].message).toContain("no header");
    expect(problems[1].message).toContain("no name");
    expect(problems[2].message).toContain("no description");
  });

  it("skips a duplicate name, the first source winning", async () => {
    const one = await tmp();
    const two = await tmp();
    await skill(one, "x", "---\nname: Same\ndescription: first\n---\nOne");
    await skill(two, "y", "---\nname: same\ndescription: second\n---\nTwo");
    const { skills, problems } = await loadSkills([
      { name: "one", dir: one },
      { name: "two", dir: two },
    ]);
    expect(skills.map((s) => s.description)).toEqual(["first"]);
    expect(problems).toHaveLength(1);
    expect(problems[0].message).toContain("already has");
  });
});

// A chat's project skills come from the folder its prompt names as its working
// directory, and the user's from the home folder, so a test that wants both
// points those two at folders it made itself: the real ones are only read,
// never written to. The spies are put back after every test, so one can't
// change the next.
const homeBefore = os.homedir();
afterEach(() => {
  vi.restoreAllMocks();
  expect(os.homedir()).toBe(homeBefore);
});

// The home folder, with the user's skills folder under it.
const home = (dir: string) => vi.spyOn(os, "homedir").mockReturnValue(dir);

describe("skillSources", () => {
  it("uses the env var when set, else the user's skills folder", async () => {
    const before = process.env.LLAMA_MUI_SKILLS_DIR;
    try {
      process.env.LLAMA_MUI_SKILLS_DIR = "/tmp/somewhere";
      expect(skillSources().map((s) => s.dir)).toEqual(["/tmp/somewhere"]);
      delete process.env.LLAMA_MUI_SKILLS_DIR;
      expect(skillSources()[0].dir).toBe(path.join(dataDir(os.homedir()), "skills"));
    } finally {
      if (before === undefined) delete process.env.LLAMA_MUI_SKILLS_DIR;
      else process.env.LLAMA_MUI_SKILLS_DIR = before;
    }
  });

  it("adds the chat's working directory's .wicho/skills folder after the user's", async () => {
    const project = await tmp();
    const user = await tmp();
    home(user);
    expect(skillSources(project)).toEqual([
      { name: "user", dir: path.join(dataDir(user), "skills") },
      { name: "project", dir: path.join(project, ".wicho", "skills") },
    ]);
  });

  it("adds the project folder whether or not it exists yet", async () => {
    home(await tmp());
    const project = await tmp();
    const sources = skillSources(project);
    expect(sources).toHaveLength(2);
    expect(sources[1]).toEqual({ name: "project", dir: path.join(project, ".wicho", "skills") });
  });

  it("has no project folder for a working directory that is not a full path", async () => {
    home(await tmp());
    expect(skillSources("relative").some((s) => s.name === "project")).toBe(false);
    // A chat that never named one reads only the user's.
    expect(skillSources(null)).toHaveLength(1);
    expect(skillSources().some((s) => s.name === "project")).toBe(false);
  });

  it("lets the env var replace the whole list, the project folder included", async () => {
    home(await tmp());
    const before = process.env.LLAMA_MUI_SKILLS_DIR;
    try {
      process.env.LLAMA_MUI_SKILLS_DIR = "/tmp/somewhere";
      expect(skillSources("/work/project").map((s) => s.dir)).toEqual(["/tmp/somewhere"]);
    } finally {
      if (before === undefined) delete process.env.LLAMA_MUI_SKILLS_DIR;
      else process.env.LLAMA_MUI_SKILLS_DIR = before;
    }
  });
});

describe("a project's own skills, read with the app's own sources", () => {
  it("reads them alongside the user's", async () => {
    const project = await tmp();
    const user = await tmp();
    await skill(path.join(project, ".wicho", "skills"), "restart-server", "---\nname: restart-server\ndescription: Restart the app\n---\nDo this.\n");
    await skill(path.join(dataDir(user), "skills"), "user-thing", "---\nname: user-thing\ndescription: From the user\n---\nThat.\n");
    home(user);
    const { skills, problems } = await loadSkills(skillSources(project));
    expect(problems).toEqual([]);
    expect(skills.map((s) => s.name)).toEqual(["user-thing", "restart-server"]);
    expect(skills[1].dir).toBe(path.join(project, ".wicho", "skills", "restart-server"));
  });

  it("lets the user's folder win a name a project skill also uses", async () => {
    const project = await tmp();
    const user = await tmp();
    await skill(path.join(project, ".wicho", "skills"), "same", "---\nname: Same\ndescription: from the project\n---\nProject");
    await skill(path.join(dataDir(user), "skills"), "same", "---\nname: same\ndescription: from the user\n---\nUser");
    home(user);
    const { skills, problems } = await loadSkills(skillSources(project));
    expect(skills.map((s) => s.description)).toEqual(["from the user"]);
    expect(problems.map((p) => p.file)).toEqual([path.join("same", "SKILL.md")]);
    expect(problems[0].message).toContain("already has");
  });

  it("yields nothing extra for a working directory with no skills folder", async () => {
    const project = await tmp();
    home(await tmp());
    const { skills, problems } = await loadSkills(skillSources(project));
    expect(problems).toEqual([]);
    expect(skills.filter((s) => s.dir.startsWith(project))).toEqual([]);
  });
});