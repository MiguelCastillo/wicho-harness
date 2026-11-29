import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { vi } from "vitest";

// Home folder pointed at a temp one: these tests never touch the real data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { dataDir } = await import("../platform/dataDir.ts");
const { createChat } = await import("./createChat.ts");

const onDisk = async (id: string) =>
  JSON.parse(await readFile(path.join(dataDir(home.dir), "sessions", id, "session.json"), "utf8"));

// A script (such as the eval runner) creates a chat and sends a message without
// the page's full save, so the create step alone must write every field that
// shared/types/session.ts declares as required.
describe("the create step stores a complete chat record", () => {
  it("has every required field when no attachments are sent", async () => {
    await createChat("full-record-a");
    const stored = await onDisk("full-record-a");
    expect(stored.attachments).toEqual([]);
    expect(stored.contextStart).toBe(0);
    expect(stored.usage).toBeNull();
    expect(stored.failed).toBeNull();
    expect(stored.plan).toBeNull();
    expect(stored.messages).toEqual([]);
  });

  it("keeps the attachments that are sent", async () => {
    await createChat("full-record-b", { attachments: [{ path: "/work/b" }] });
    const stored = await onDisk("full-record-b");
    expect(stored.attachments).toEqual([{ path: "/work/b" }]);
    expect(stored.contextStart).toBe(0);
    expect(stored.plan).toBeNull();
  });
});
