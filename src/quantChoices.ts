// Pure helpers for the download menu on a search result: which quantizations a
// repo has, which of them the server already holds, and which one the server
// picks when a download names only the repo.

/** One quantization as the server's quants route lists it. */
export interface QuantListEntry {
  quant: string;
  sizeBytes: number;
  files: number;
  sidecars?: { kind: string; file: string; sizeBytes: number }[];
}

/**
 * The quant the llama server picks when a download names only the repo.
 * Seen on 2026-11-22 (guide, "What the llama server does with a download"):
 * Q4_K_M. A repo with no Q4_K_M was not tested, so then nothing is marked.
 * Change it here if the server's rule changes.
 */
export const SERVER_DEFAULT_QUANT = "Q4_K_M";

export interface QuantChoice {
  quant: string;
  /** The id to download and to find in the server's list: "repo:QUANT". */
  id: string;
  sizeBytes: number;
  sizeLabel: string;
  downloaded: boolean;
  serverDefault: boolean;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** The quants of `repo` the server already holds, in the order of its list. */
export function installedQuants(repo: string, installedIds: readonly string[] | null): string[] {
  if (!installedIds) return [];
  const prefix = `${repo.toLowerCase()}:`;
  return installedIds.filter((id) => id.toLowerCase().startsWith(prefix)).map((id) => id.slice(prefix.length));
}

/** Joins a repo's quant list with the server's installed ids. */
export function mergeQuants(repo: string, quants: readonly QuantListEntry[], installedIds: readonly string[] | null): QuantChoice[] {
  const have = new Set((installedIds ?? []).map((id) => id.toLowerCase()));
  const hasDefault = quants.some((q) => q.quant.toUpperCase() === SERVER_DEFAULT_QUANT);
  return quants.map((q) => {
    const id = `${repo}:${q.quant}`;
    return {
      quant: q.quant,
      id,
      sizeBytes: q.sizeBytes,
      sizeLabel: formatBytes(q.sizeBytes),
      downloaded: have.has(id.toLowerCase()),
      serverDefault: hasDefault && q.quant.toUpperCase() === SERVER_DEFAULT_QUANT,
    };
  });
}

/** What a tap on the download button does once the quant list is known. */
export type QuantTap = { kind: "download"; id: string } | { kind: "menu" } | { kind: "repo-only" };

export function tapAction(repo: string, choices: readonly QuantChoice[]): QuantTap {
  if (choices.length === 0) return { kind: "repo-only" };
  if (choices.length === 1 && !choices[0].downloaded) return { kind: "download", id: choices[0].id };
  return { kind: "menu" };
}

/** Each choice's bar length: its size over the largest size, 0..1; 0 when the size is unknown. */
export function barFractions(choices: readonly QuantChoice[]): number[] {
  const largest = choices.reduce((m, c) => (Number.isFinite(c.sizeBytes) && c.sizeBytes > m ? c.sizeBytes : m), 0);
  if (largest <= 0) return choices.map(() => 0);
  return choices.map((c) => (Number.isFinite(c.sizeBytes) && c.sizeBytes > 0 ? Math.min(1, c.sizeBytes / largest) : 0));
}

/** The label for a search result: which quants are held, when some are. */
export function downloadedLabel(held: readonly string[], total: number | null): string {
  if (held.length === 0) return "";
  if (total != null && held.length >= total) return "Downloaded";
  return `Downloaded: ${held.join(", ")}`;
}
