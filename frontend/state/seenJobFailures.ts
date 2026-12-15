// Which failed background jobs the user has seen, kept in this browser per
// chat, so the jobs tab's red "N failed" stays gone after a reload. A failure
// counts as seen once the user taps the tab. Each chat keeps only the ids of
// its jobs that had failed when it was last saved; only the newest few chats
// are kept. A first layer: it could move to the server later, so another
// device would know too.

const KEY = "wicho:seenJobFailures";
export const MAX_CHATS = 50;

type Seen = Record<string, string[]>;

// The record after chat `id`'s seen failures become `ids`: none removes the
// chat, and the oldest chats go once there are more than `max`. Object keys
// keep their order, so the newest save is moved to the end.
export function withSeen(seen: Seen, id: string, ids: string[], max = MAX_CHATS): Seen {
  const { [id]: _old, ...rest } = seen;
  const next = ids.length ? { ...rest, [id]: ids } : rest;
  const chats = Object.keys(next);
  return Object.fromEntries(chats.slice(Math.max(0, chats.length - max)).map((k) => [k, next[k]]));
}

function read(): Seen {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

export function loadSeenFailures(id: string): ReadonlySet<string> {
  const ids = read()[id];
  return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : []);
}

export function saveSeenFailures(id: string, ids: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(withSeen(read(), id, ids)));
  } catch {
    // Not kept this time; the failure shows again after a reload.
  }
}
