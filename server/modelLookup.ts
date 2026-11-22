// Looks up Hugging Face's details for models already downloaded on a llama
// server. A downloaded model's id is "<repo>:<quant>"; the repo is asked about
// (one request per repo, a few at a time). Every repo's answer is kept in
// memory with its ETag, so each later request only asks "has it changed?"
// (If-None-Match) and Hugging Face answers 304 with no body.
//
// Layers: this is the in-memory layer. A later layer can load and save `cache`
// to disk (the entries are plain data) so a restart doesn't refetch.
//
// Only compact details leave this module, never the chat template or file list.
// A repo that is private, gated, missing, unreachable or not a Hugging Face id
// simply has no entry; it never fails the whole list.

import { auditedFetch } from "./io/fetch.ts";
import { buildDetails, SEARCH_EXPAND, type ModelDetails } from "./modelDetails.ts";

export const MAX_LOOKUP_IDS = 50;
const PARALLEL = 6;

export interface RepoEntry {
  etag: string | null;
  sha: string | null;
  lastModified: string | null;
  fetchedAt: number;
  details: ModelDetails;
}

export type LookupResult = ModelDetails & { lastModified?: string };

/** Kept per repo; the attachment point for saving to disk later. */
export const cache = new Map<string, RepoEntry>();

/** The repo of a downloaded model id ("owner/name:QUANT"), or null when it can't be a Hugging Face repo. */
export function repoOf(modelId: string): string | null {
  const repo = modelId.split(":")[0];
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null;
}

function urlFor(repo: string): string {
  const params = new URLSearchParams();
  for (const field of [...SEARCH_EXPAND, "lastModified", "sha"]) params.append("expand[]", field);
  return `https://huggingface.co/api/models/${repo}?${params}`;
}

/** The entry for one repo, from the cache when Hugging Face says nothing changed; undefined when there is none. */
async function lookupRepo(repo: string): Promise<RepoEntry | undefined> {
  const cached = cache.get(repo);
  try {
    // `cache: "no-cache"` matters: without it Node adds "Cache-Control: no-cache"
    // and "Pragma: no-cache" to a request with If-None-Match, and Hugging Face
    // then ignores the ETag and answers 200 with the whole body every time.
    const init: RequestInit | undefined = cached?.etag ? { cache: "no-cache", headers: { "If-None-Match": cached.etag } } : undefined;
    const res = await auditedFetch(urlFor(repo), init, { why: "model.lookup" });
    if (res.status === 304 && cached) {
      cached.fetchedAt = Date.now();
      return cached;
    }
    if (!res.ok) {
      cache.delete(repo);
      return undefined;
    }
    const raw: any = await res.json();
    const entry: RepoEntry = {
      etag: res.headers.get("etag"),
      sha: typeof raw?.sha === "string" ? raw.sha : null,
      lastModified: typeof raw?.lastModified === "string" ? raw.lastModified : null,
      fetchedAt: Date.now(),
      details: buildDetails(raw),
    };
    cache.set(repo, entry);
    return entry;
  } catch {
    return undefined;
  }
}

/** Details for each id that has some, keyed by the id as given. */
export async function lookupModelDetails(ids: string[]): Promise<Record<string, LookupResult>> {
  const byRepo = new Map<string, string[]>();
  for (const id of ids) {
    const repo = repoOf(id);
    if (repo) byRepo.set(repo, [...(byRepo.get(repo) ?? []), id]);
  }
  const repos = [...byRepo.keys()];
  const entries = new Map<string, RepoEntry | undefined>();
  let next = 0;
  const worker = async () => {
    while (next < repos.length) {
      const repo = repos[next++];
      entries.set(repo, await lookupRepo(repo));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, repos.length) }, worker));

  const out: Record<string, LookupResult> = {};
  for (const [repo, modelIds] of byRepo) {
    const entry = entries.get(repo);
    if (!entry) continue;
    for (const id of modelIds) {
      out[id] = { ...entry.details, ...(entry.lastModified ? { lastModified: entry.lastModified } : {}) };
    }
  }
  return out;
}
