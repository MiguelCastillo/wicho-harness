// Names of the page's saved choices in the browser (localStorage). They all
// start with "wicho:". Before the rename they started with "llama-mui:", so
// the page moves any such value to its new name once, when it starts: a saved
// draft, the open chat, the sidebar width and the other choices carry over.
// This and its test are the only place the old prefix is written.

export const STORAGE_PREFIX = "wicho:";
const OLD_STORAGE_PREFIX = "llama-mui:";

type Store = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

// Copy each "llama-mui:x" value to "wicho:x" (unless "wicho:x" already has a
// value, which wins) and remove the old name. Storage that can't be read or
// written is left alone: the page then starts with its defaults.
export function moveOldStorageNames(storage: Store = localStorage): void {
  try {
    const old: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key !== null && key.startsWith(OLD_STORAGE_PREFIX)) old.push(key);
    }
    for (const key of old) {
      const next = STORAGE_PREFIX + key.slice(OLD_STORAGE_PREFIX.length);
      const value = storage.getItem(key);
      if (value !== null && storage.getItem(next) === null) storage.setItem(next, value);
      storage.removeItem(key);
    }
  } catch {
    // Storage unavailable; nothing to move.
  }
}
