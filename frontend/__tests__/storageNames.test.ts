import { describe, expect, it } from "vitest";
import { moveOldStorageNames } from "../lib/storageNames";

const store = (initial: Record<string, string>) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
};

describe("moveOldStorageNames", () => {
  it("moves every old value to its new name and removes the old one", () => {
    const s = store({ "llama-mui:sessionId": "abc", "llama-mui:drafts": "{}", other: "x" });
    moveOldStorageNames(s);
    expect(Object.fromEntries(s.data)).toEqual({ "wicho:sessionId": "abc", "wicho:drafts": "{}", other: "x" });
  });

  it("keeps a value already saved under the new name", () => {
    const s = store({ "llama-mui:show-steps": "0", "wicho:show-steps": "1" });
    moveOldStorageNames(s);
    expect(Object.fromEntries(s.data)).toEqual({ "wicho:show-steps": "1" });
  });

  it("does nothing on a fresh browser or when storage throws", () => {
    const s = store({});
    moveOldStorageNames(s);
    expect(s.data.size).toBe(0);
    expect(() =>
      moveOldStorageNames({
        length: 1,
        key: () => {
          throw new Error("blocked");
        },
      } as never),
    ).not.toThrow();
  });
});
