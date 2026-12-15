// What the OS says about a running process, by its id. Today: when it
// started, as `ps -o lstart=` prints it (e.g. "Mon Jan  6 10:00:00 2025"), in
// the C locale so the text is the same whoever reads it. A process id can be
// reused once its process ends; the pair (pid, start time) names one process,
// so a record that saved both can tell its own process from a newer one with
// the same id. The text is compared, never parsed.
//
// The reader is a named, replaceable setting so tests can swap in a fake
// (setProcessInfoReader) and put the real one back (resetProcessInfoReader)
// without starting ps at all.

import { execFile } from "./exec.ts";

// Resolves with the process's start time, or null when there is no such
// process or the OS can't say. Never rejects.
export type ProcessInfoReader = (pid: number) => Promise<string | null>;

export const realProcessInfoReader: ProcessInfoReader = async (pid) => {
  try {
    const { stdout } = await execFile(
      "ps",
      ["-o", "lstart=", "-p", String(pid)],
      { env: { ...process.env, LC_ALL: "C" }, timeout: 5_000 },
      { why: "process.startTime", quiet: true },
    );
    const text = stdout.trim().replace(/\s+/g, " ");
    return text || null;
  } catch {
    // ps exits 1 when there is no such process.
    return null;
  }
};

let reader: ProcessInfoReader = realProcessInfoReader;

// Returns the reader it replaced, so a fake can put back whatever was there.
export function setProcessInfoReader(next: ProcessInfoReader): ProcessInfoReader {
  const previous = reader;
  reader = next;
  return previous;
}

export function resetProcessInfoReader(): void {
  reader = realProcessInfoReader;
}

export function processStartTime(pid: number): Promise<string | null> {
  return reader(pid);
}
