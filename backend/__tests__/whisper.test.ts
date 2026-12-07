import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// whisper-cli is started through io/exec.ts's spawn, faked here: it prints one
// line, whatever it is given, and exits.
const spawn = vi.hoisted(() => vi.fn());
vi.mock("../io/exec.ts", async (importOriginal) => ({ ...(await importOriginal<object>()), spawn }));
beforeEach(() => {
  spawn.mockReset();
  spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    child.stdout.once("end", () => child.emit("close", 0, null));
    setImmediate(() => child.stdout.end("[00:00.000] hello there\n"));
    return child;
  });
});

// The module reads the home folder when it runs, so it's pointed at a temp one
// first: these tests must never look at the real home folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { whisperPaths, whisperRoutes } = await import("../models/whisper.ts");
const { HttpError } = await import("../api/http.ts");

const CLI_VAR = "LLAMA_MUI_WHISPER_CLI";
const MODEL_VAR = "LLAMA_MUI_WHISPER_MODEL";
const defaultCli = path.join(home.dir, "whisper.cpp", "build", "bin", "whisper-cli");
const defaultModel = path.join(home.dir, "ggml-base.bin");

const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const name of [CLI_VAR, MODEL_VAR]) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
});
afterEach(async () => {
  for (const name of [CLI_VAR, MODEL_VAR]) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  await rm(path.join(home.dir, "whisper.cpp"), { recursive: true, force: true });
  await rm(defaultModel, { force: true });
  await rm(path.join(home.dir, "elsewhere"), { recursive: true, force: true });
});

// Puts a file where whisper-cli is looked for, so the install check passes;
// running it is the faked spawn above.
async function writeFakeCli(file: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "not a program\n");
}

// Posts a small audio body to a whisper route and records what the server did
// with the response.
async function post(stream: boolean) {
  const req = Readable.from([Buffer.from("RIFF-not-really-audio")]) as unknown as IncomingMessage;
  const headers: Record<string, string> = {};
  const writes: string[] = [];
  let ended = false;
  let ended_text = "";
  const res = {
    statusCode: 200,
    setHeader: (k: string, v: string) => void (headers[k] = v),
    write: (t: string) => void writes.push(t),
    end: (t?: string) => {
      ended = true;
      ended_text = t ?? "";
    },
  } as unknown as ServerResponse;
  let error: unknown;
  try {
    await whisperRoutes({ req, res, parts: stream ? ["whisper", "stream"] : ["whisper"], method: "POST", search: "" });
  } catch (e) {
    error = e;
  }
  return { error, headers, writes, ended, ended_text, status: res.statusCode };
}

describe("whisper paths", () => {
  it("default to the home folder, read when asked", () => {
    expect(whisperPaths()).toEqual({ cli: defaultCli, model: defaultModel });
    expect(defaultCli.startsWith(home.dir)).toBe(true);
    expect(defaultModel.startsWith(home.dir)).toBe(true);
  });

  it("use the program override when it is set", () => {
    process.env[CLI_VAR] = "/opt/whisper/whisper-cli";
    expect(whisperPaths()).toEqual({ cli: "/opt/whisper/whisper-cli", model: defaultModel });
  });

  it("use the model override when it is set", () => {
    process.env[MODEL_VAR] = "/opt/models/ggml-small.bin";
    expect(whisperPaths()).toEqual({ cli: defaultCli, model: "/opt/models/ggml-small.bin" });
  });

  it("fall back to the default when an override is empty", () => {
    process.env[CLI_VAR] = "";
    process.env[MODEL_VAR] = "";
    expect(whisperPaths()).toEqual({ cli: defaultCli, model: defaultModel });
  });
});

describe("whisper when it is not installed", () => {
  for (const stream of [true, false]) {
    const route = stream ? "streaming route" : "single-shot route";

    it(`${route}: a missing program gives a plain error and starts no event stream`, async () => {
      await writeFile(defaultModel, "model");
      const out = await post(stream);
      expect(out.error).toBeInstanceOf(HttpError);
      const err = out.error as InstanceType<typeof HttpError>;
      expect(err.status).toBe(503);
      expect(err.message).toContain(defaultCli);
      expect(err.message).toContain("Install whisper.cpp");
      expect(err.message).toContain(CLI_VAR);
      expect(out.headers["Content-Type"]).toBeUndefined();
      expect(out.writes).toEqual([]);
      expect(out.ended).toBe(false);
    });

    it(`${route}: a missing model gives a plain error and starts no event stream`, async () => {
      await writeFakeCli(defaultCli);
      const out = await post(stream);
      expect(out.error).toBeInstanceOf(HttpError);
      const err = out.error as InstanceType<typeof HttpError>;
      expect(err.status).toBe(503);
      expect(err.message).toContain(defaultModel);
      expect(err.message).toContain("Download");
      expect(err.message).toContain(MODEL_VAR);
      expect(out.headers["Content-Type"]).toBeUndefined();
      expect(out.writes).toEqual([]);
      expect(out.ended).toBe(false);
    });
  }

  it("names the override path, not the default, when an override points at nothing", async () => {
    await writeFile(defaultModel, "model");
    await writeFakeCli(defaultCli);
    process.env[CLI_VAR] = path.join(home.dir, "elsewhere", "whisper-cli");
    const out = await post(true);
    const err = out.error as InstanceType<typeof HttpError>;
    expect(err.message).toContain(path.join(home.dir, "elsewhere", "whisper-cli"));
  });
});

describe("whisper when it is installed", () => {
  it("runs the program from the override path on both routes", async () => {
    const cli = path.join(home.dir, "elsewhere", "whisper-cli");
    await writeFakeCli(cli);
    await mkdir(path.dirname(defaultModel), { recursive: true });
    await writeFile(defaultModel, "model");
    process.env[CLI_VAR] = cli;

    const single = await post(false);
    expect(single.error).toBeUndefined();
    expect(JSON.parse(single.ended_text)).toEqual({ text: "hello there" });

    const streamed = await post(true);
    expect(streamed.error).toBeUndefined();
    expect(streamed.headers["Content-Type"]).toBe("text/event-stream");
    expect(streamed.writes).toEqual([`data: ${JSON.stringify({ text: "hello there" })}\n\n`]);

    expect(spawn).toHaveBeenCalledTimes(2);
    for (const [program, args, , why] of spawn.mock.calls) {
      expect(program).toBe(cli);
      expect(args).toEqual(["-f", expect.stringMatching(/input\.wav$/), "-m", defaultModel, "-t", "4", "-nt"]);
      expect(why).toEqual({ why: "whisper.transcribe" });
    }
  });

  it("starts nothing when it is not installed", async () => {
    await post(false);
    await post(true);
    expect(spawn).not.toHaveBeenCalled();
  });
});
