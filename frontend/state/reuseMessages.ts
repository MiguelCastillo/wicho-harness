// The server's copy of a chat is parsed afresh each time it arrives, so every
// message in it is a new object even when its words haven't changed. The
// bubbles are drawn again only when their messages are different objects
// (Chat's turn cache compares them by identity), so taking the copy as it came
// redrew every bubble in a long chat on each update: about 130 bubble draws
// in the half second of the send glide (seen with the frame tracker), which
// cost the glide most of its frames. Pure, so it can be tested.

import type { ChatMessage } from "../../shared/types/index";

// An object or array made of plain data, as JSON parsing makes. A Map, a Set, a
// Date or a class instance isn't compared by content: it counts as different
// unless it is the very same object.
const isPlain = (v: object): boolean => {
  const proto = Object.getPrototypeOf(v);
  return Array.isArray(v) || proto === Object.prototype || proto === null;
};

/** Two plain values (as parsed from JSON) with the same content. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (!isPlain(a) || !isPlain(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((x, i) => sameValue(x, other[i]));
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  // A key that is undefined counts as missing, as it does once saved.
  const present = (o: Record<string, unknown>) => Object.keys(o).filter((k) => o[k] !== undefined).length;
  if (present(x) !== present(y)) return false;
  return keys.every((k) => x[k] === undefined || sameValue(x[k], y[k]));
}

/**
 * The new list, with the old list's own message wherever it has the same
 * place and the same content, so unchanged messages stay the same objects. If
 * nothing changed at all, the old list itself. A changed or added message is
 * the new one. Never changes either list.
 */
export function reuseMessages(old: ChatMessage[], next: ChatMessage[]): ChatMessage[] {
  if (old === next) return next;
  let kept = 0;
  const merged = next.map((m, i) => {
    const o = old[i];
    if (o !== undefined && sameValue(o, m)) {
      kept++;
      return o;
    }
    return m;
  });
  return kept === next.length && old.length === next.length ? old : merged;
}
