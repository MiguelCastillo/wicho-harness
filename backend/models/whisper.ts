// Routes for /api/whisper:
//   POST /api/whisper        → non-streaming, returns { text } once done
//   POST /api/whisper/stream → streaming via Server-Sent Events, each event is
//                              { text: 'partial transcription' }
// Both accept a raw WAV body (max 10 MB), write it to a temp file, run
// whisper-cli with 4 threads, and clean up when done. The streaming endpoint
// sends each line of stdout as an SSE event so the client can update the box
// progressively.

import { readFile, stat } from "node:fs/promises";
import * as fsio from "../io/fs.ts";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "../io/exec.ts";
import { HttpError, type Route, readBody, sendJson } from "../api/http.ts";

const MAX_SIZE = 10 * 1024 * 1024; // 10 MB

// Where the whisper program and its model are. Each can be set with an
// environment variable (LLAMA_MUI_WHISPER_CLI, LLAMA_MUI_WHISPER_MODEL); when
// the variable is unset or empty, the default is under the home folder. The
// home folder is read at call time, not at load time.
export function whisperPaths(): { cli: string; model: string } {
  const home = homedir();
  return {
    cli: process.env.LLAMA_MUI_WHISPER_CLI || join(home, "whisper.cpp", "build", "bin", "whisper-cli"),
    model: process.env.LLAMA_MUI_WHISPER_MODEL || join(home, "ggml-base.bin"),
  };
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

// Throws a plain 503 error when the whisper program or its model is not where
// it is expected, saying what to install and which variable points elsewhere.
// Both routes call this before they start anything, so the streaming route
// answers with a normal error instead of an empty event stream.
export async function assertWhisperInstalled(): Promise<void> {
  const { cli, model } = whisperPaths();
  if (!(await isFile(cli))) {
    throw new HttpError(
      503,
      `Voice input needs whisper.cpp, but its program was not found at ${cli}. ` +
        `Install whisper.cpp and build it so that file exists, or set LLAMA_MUI_WHISPER_CLI to the full path of whisper-cli.`,
    );
  }
  if (!(await isFile(model))) {
    throw new HttpError(
      503,
      `Voice input needs a whisper model, but none was found at ${model}. ` +
        `Download a ggml model (for example ggml-base.bin from the whisper.cpp project) to that path, or set LLAMA_MUI_WHISPER_MODEL to the full path of the model file.`,
    );
  }
}

// Starts whisper-cli on one audio file with 4 threads and no timestamps.
// Both routes use this, so the program, model and arguments live in one place.
function spawnWhisper(filePath: string) {
  const { cli, model } = whisperPaths();
  return spawn(
    cli,
    ["-f", filePath, "-m", model, "-t", "4", "-nt"],
    { stdio: ["ignore", "pipe", "pipe"] },
    { why: "whisper.transcribe" },
  );
}

// Handles /api/whisper and /api/whisper/stream; returns false for anything else.
export async function whisperRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "whisper") return false;

  if (parts.length === 1) {
    // POST /api/whisper — non-streaming (single-shot).
    if (method !== "POST") throw new HttpError(405, "Method not allowed");
    await handleTranscribe(req, res, false);
    return true;
  }

  if (parts.length === 2 && parts[1] === "stream") {
    // POST /api/whisper/stream — streaming via SSE.
    if (method !== "POST") throw new HttpError(405, "Method not allowed");
    await handleTranscribe(req, res, true);
    return true;
  }

  return false;
}

// Shared logic: read the WAV body, write to temp, run whisper-cli.
// When `streamSse` is true, sends each line of stdout as an SSE event and
// leaves the response open until the process exits.
async function handleTranscribe(req: Route["req"], res: Route["res"], streamSse: boolean) {
  const body = await readBody(req);
  if (body.length === 0) throw new HttpError(400, "Request body is empty");
  if (body.length > MAX_SIZE) throw new HttpError(413, "Audio file too large (max 10 MB)");
  // Before any temp file or event-stream header, so a missing install is a plain error.
  await assertWhisperInstalled();

  const dir = await fsio.makeTempDir(join(tmpdir(), "whisper-"), { why: "whisper.upload" });
  const filePath = join(dir, "input.wav");
  try {
    await fsio.write(filePath, body, undefined, { why: "whisper.upload" });
  } catch (e) {
    throw new HttpError(500, `Failed to write audio file: ${e instanceof Error ? e.message : String(e)}`);
  }

  try {
    if (streamSse) {
      await streamTranscribe(filePath, res);
    } else {
      const stdout = await runWhisper(filePath);
      const text = stripTimestamps(stdout).trim();
      if (!text) throw new HttpError(422, "No speech detected");
      sendJson(res, 200, { text });
    }
  } finally {
    await fsio.remove(dir, { recursive: true, force: true }, { why: "whisper.upload" });
  }
}

// Runs whisper-cli and streams each line of stdout as an SSE event.
function streamTranscribe(filePath: string, res: Route["res"]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawnWhisper(filePath);

    let fullText = "";

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");

    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      const lines = text.split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;
        const cleaned = stripTimestamps(trimmed);
        if (cleaned.length === 0) continue;
        fullText += cleaned + " ";
        // Send as SSE: { text: 'partial transcription so far' }
        res.write(`data: ${JSON.stringify({ text: fullText.trim() })}\n\n`);
      }
    });

    child.stderr.on("data", (_chunk: Buffer) => {
      // whisper-cli prints progress to stderr; ignore it for now.
    });

    child.on("close", (code) => {
      res.end();
      if (code === 0 && fullText.trim().length > 0) return resolve();
      if (code === 0) return reject(new HttpError(422, "No speech detected"));
      reject(new Error(`whisper-cli exited with code ${code}`));
    });

    child.on("error", (err) => {
      res.end();
      reject(new HttpError(500, `Failed to run whisper-cli: ${err.message}`));
    });
  });
}

// Runs whisper-cli on the file and returns its stdout.
function runWhisper(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawnWhisper(filePath);

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("close", (code) => {
      if (code === 0) return resolve(stdout);
      reject(new Error(`whisper-cli exited with code ${code}: ${stderr.trim()}`));
    });

    child.on("error", (err) => {
      reject(new HttpError(500, `Failed to run whisper-cli: ${err.message}`));
    });
  });
}

// Strips timestamp markers like [00:00.000] from each line, leaving plain text.
function stripTimestamps(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/\[\d{2}:\d{2}\.\d{3}\]/g, "").trim())
    .filter((line) => line.length > 0)
    .join(" ");
}
