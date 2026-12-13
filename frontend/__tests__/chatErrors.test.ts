import { describe, expect, it } from "vitest";
import {
  clearOnShow,
  clearRecheck,
  clearSendRefusal,
  dropSession,
  emptyChatErrors,
  hasTransient,
  leaveSession,
  mirrorRun,
  setGlobal,
  setSession,
  visibleEntry,
  visibleError,
  type ChatError,
} from "../state/chatErrors";

const d = (message: string): ChatError => ({ message, kind: "dismissible" })
const t = (message: string, recheck?: string): ChatError => ({ message, kind: "transient", recheck })

describe("chatErrors", () => {
  it("shows a session's error only in that session", () => {
    const s = setSession(emptyChatErrors, "A", d("A reply is still streaming"));
    expect(visibleError(s, "A")).toBe("A reply is still streaming");
    expect(visibleError(s, "B")).toBeNull();
    expect(visibleError(s, null)).toBeNull();
  });

  it("shows a global error in every session", () => {
    const s = setGlobal(emptyChatErrors, d("Server unreachable"));
    expect(visibleError(s, "A")).toBe("Server unreachable");
    expect(visibleError(s, "B")).toBe("Server unreachable");
    expect(visibleError(s, null)).toBe("Server unreachable");
  });

  it("prefers the open session's own error over the global one", () => {
    let s = setGlobal(emptyChatErrors, d("global"));
    s = setSession(s, "A", d("own"));
    expect(visibleError(s, "A")).toBe("own");
    expect(visibleError(s, "B")).toBe("global");
  });

  it("clears a global or session error with null", () => {
    let s = setGlobal(emptyChatErrors, d("g"));
    s = setSession(s, "A", d("a"));
    s = setGlobal(s, null);
    s = setSession(s, "A", null);
    expect(s).toEqual(emptyChatErrors);
  });

  it("never changes the state it was given", () => {
    const start = setSession(setGlobal(emptyChatErrors, d("g")), "A", d("a"));
    const snapshot = JSON.parse(JSON.stringify(start));
    setGlobal(start, d("x"));
    setSession(start, "A", d("y"));
    setSession(start, "B", d("z"));
    mirrorRun(start, "A", "run");
    mirrorRun(start, "A", null);
    clearSendRefusal(start, "A");
    leaveSession(start, "A");
    clearOnShow(start, "A");
    dropSession(start, "A");
    expect(start).toEqual(snapshot);
  });

  describe("mirrorRun", () => {
    it("sets a run error and replaces it when the run error changes", () => {
      let s = mirrorRun(emptyChatErrors, "A", "first");
      expect(s.bySession.A).toEqual({ message: "first", kind: "dismissible", fromRun: true });
      s = mirrorRun(s, "A", "second");
      expect(s.bySession.A).toEqual({ message: "second", kind: "dismissible", fromRun: true });
    });

    it("returns the same state when the same run error is already there", () => {
      const s = mirrorRun(emptyChatErrors, "A", "boom");
      expect(mirrorRun(s, "A", "boom")).toBe(s);
    });

    it("clears a run error when the run's error clears", () => {
      const s = mirrorRun(emptyChatErrors, "A", "boom");
      expect(visibleError(mirrorRun(s, "A", null), "A")).toBeNull();
    });

    it("leaves a refusal alone when the run has no error", () => {
      const s = setSession(emptyChatErrors, "A", d("refused"));
      const after = mirrorRun(s, "A", null);
      expect(after).toBe(s);
      expect(visibleError(after, "A")).toBe("refused");
    });

    it("only touches the session it is given", () => {
      let s = mirrorRun(emptyChatErrors, "A", "run A");
      s = mirrorRun(s, "B", "run B");
      s = mirrorRun(s, "A", null);
      expect(visibleError(s, "A")).toBeNull();
      expect(visibleError(s, "B")).toBe("run B");
    });
  });

  describe("clearSendRefusal", () => {
    it("drops a refusal", () => {
      const s = setSession(emptyChatErrors, "A", d("refused"));
      expect(visibleError(clearSendRefusal(s, "A"), "A")).toBeNull();
    });

    it("does not wipe a run error", () => {
      const s = mirrorRun(emptyChatErrors, "A", "boom");
      const after = clearSendRefusal(s, "A");
      expect(after).toBe(s);
      expect(visibleError(after, "A")).toBe("boom");
    });

    it("leaves other sessions and the global error alone", () => {
      let s = setGlobal(emptyChatErrors, d("g"));
      s = setSession(s, "A", d("a"));
      s = setSession(s, "B", d("b"));
      const after = clearSendRefusal(s, "A");
      expect(visibleError(after, "B")).toBe("b");
      expect(visibleError(after, "A")).toBe("g");
    });
  });

  describe("leaveSession", () => {
    it("drops a session's own error", () => {
      const s = setSession(emptyChatErrors, "A", d("refused"));
      const after = leaveSession(s, "A");
      expect(after.bySession).toEqual({});
    });

    it("keeps a run error, since the run goes on in the server", () => {
      const s = mirrorRun(emptyChatErrors, "A", "boom");
      expect(leaveSession(s, "A")).toBe(s);
      expect(visibleError(leaveSession(s, "A"), "A")).toBe("boom");
    });

    it("keeps the global error", () => {
      const s = setGlobal(setSession(emptyChatErrors, "A", d("a")), d("g"));
      expect(leaveSession(s, "A").global).toEqual(d("g"));
    });
  });

  describe("clearOnShow", () => {
    it("drops the global error and the open session's own error", () => {
      let s = setGlobal(emptyChatErrors, d("g"));
      s = setSession(s, "A", d("a"));
      s = setSession(s, "B", d("b"));
      const after = clearOnShow(s, "A");
      expect(after.global).toBeNull();
      expect(after.bySession.A).toBeUndefined();
      expect(after.bySession.B).toEqual({ message: "b", kind: "dismissible", fromRun: false });
    });

    it("keeps the open session's run error", () => {
      const s = mirrorRun(setGlobal(emptyChatErrors, d("g")), "A", "boom");
      const after = clearOnShow(s, "A");
      expect(after.global).toBeNull();
      expect(visibleError(after, "A")).toBe("boom");
    });

    it("clears only the global error when no session is open", () => {
      const s = setSession(setGlobal(emptyChatErrors, d("g")), "A", d("a"));
      const after = clearOnShow(s, null);
      expect(after.global).toBeNull();
      expect(after.bySession.A).toBeDefined();
    });
  });

  describe("dropSession", () => {
    it("forgets everything about the session, run errors included", () => {
      let s = mirrorRun(emptyChatErrors, "A", "boom");
      s = setSession(s, "B", d("b"));
      const after = dropSession(s, "A");
      expect(after.bySession.A).toBeUndefined();
      expect(after.bySession.B).toBeDefined();
    });

    it("keeps the global error and ignores an unknown session", () => {
      const s = setGlobal(emptyChatErrors, d("g"));
      expect(dropSession(s, "nope")).toBe(s);
      expect(visibleError(dropSession(s, "A"), "A")).toBe("g");
    });
  });

  describe("kinds", () => {
    it("keeps a dismissible error as dismissible, with no recheck", () => {
      const s = setGlobal(emptyChatErrors, d("refused"))
      expect(s.global).toEqual({ message: "refused", kind: "dismissible" })
      expect(visibleEntry(s, null)?.kind).toBe("dismissible")
    })

    it("keeps a transient error's kind and recheck id, global and per session", () => {
      let s = setGlobal(emptyChatErrors, t("Couldn't load the chats", "sessions"))
      s = setSession(s, "A", t("Couldn't reach the server", "open-chat"))
      expect(s.global).toEqual({ message: "Couldn't load the chats", kind: "transient", recheck: "sessions" })
      expect(s.bySession.A).toEqual({
        message: "Couldn't reach the server",
        kind: "transient",
        recheck: "open-chat",
        fromRun: false,
      })
      expect(visibleEntry(s, "A")?.kind).toBe("transient")
      expect(visibleEntry(s, "B")?.kind).toBe("transient")
    })

    it("allows a transient error with no recheck id", () => {
      const s = setSession(emptyChatErrors, "A", { message: "m", kind: "transient" })
      expect(s.bySession.A.kind).toBe("transient")
    })

    it("replaces an error whose kind or recheck id changed, keeps one that is identical", () => {
      const s = setGlobal(emptyChatErrors, t("m", "x"))
      expect(setGlobal(s, t("m", "x"))).toBe(s)
      expect(setGlobal(s, t("m", "y"))).not.toBe(s)
      expect(setGlobal(s, d("m"))).not.toBe(s)
      const own = setSession(emptyChatErrors, "A", t("m", "x"))
      expect(setSession(own, "A", t("m", "x"))).toBe(own)
      expect(setSession(own, "A", d("m"))).not.toBe(own)
    })

    it("marks an error copied from the run as dismissible", () => {
      const s = mirrorRun(emptyChatErrors, "A", "boom")
      expect(s.bySession.A).toMatchObject({ kind: "dismissible", fromRun: true })
    })
  })

  describe("clearRecheck", () => {
    it("clears the transient entries that name the id and touches nothing else", () => {
      let s = setGlobal(emptyChatErrors, t("g", "sessions"))
      s = setSession(s, "A", t("a", "sessions"))
      s = setSession(s, "B", t("b", "models"))
      s = setSession(s, "C", d("c"))
      s = mirrorRun(s, "D", "run")
      const after = clearRecheck(s, "sessions")
      expect(after.global).toBeNull()
      expect(after.bySession.A).toBeUndefined()
      expect(after.bySession.B).toBe(s.bySession.B)
      expect(after.bySession.C).toBe(s.bySession.C)
      expect(after.bySession.D).toBe(s.bySession.D)
    })

    it("clears one entry and leaves another transient entry with a different id", () => {
      const s = setSession(setGlobal(emptyChatErrors, t("g", "sessions")), "A", t("a", "models"))
      const after = clearRecheck(s, "models")
      expect(after.global).toEqual(s.global)
      expect(after.bySession.A).toBeUndefined()
    })

    it("returns the same state when no entry names the id", () => {
      const s = setSession(setGlobal(emptyChatErrors, t("g", "sessions")), "A", d("a"))
      expect(clearRecheck(s, "other")).toBe(s)
      expect(clearRecheck(emptyChatErrors, "other")).toBe(emptyChatErrors)
    })

    it("never clears a dismissible or run entry, and ignores an entry with no id", () => {
      let s = setGlobal(emptyChatErrors, { message: "g", kind: "transient" })
      s = setSession(s, "A", d("a"))
      s = mirrorRun(s, "B", "run")
      expect(clearRecheck(s, "undefined")).toBe(s)
    })

    it("a load that fails again shows the same error and keeps the state as it was", () => {
      const s = setGlobal(emptyChatErrors, t("g", "sessions"))
      expect(setGlobal(s, t("g", "sessions"))).toBe(s)
      const s2 = setSession(emptyChatErrors, "A", t("a", "models"))
      expect(setSession(s2, "A", t("a", "models"))).toBe(s2)
    })
  })

  describe("hasTransient", () => {
    it("is true for a transient global or session error", () => {
      expect(hasTransient(setGlobal(emptyChatErrors, t("g", "sessions")))).toBe(true)
      expect(hasTransient(setSession(emptyChatErrors, "A", t("a")))).toBe(true)
    })

    it("is false for nothing, dismissible errors and run errors", () => {
      expect(hasTransient(emptyChatErrors)).toBe(false)
      let s = setGlobal(emptyChatErrors, d("g"))
      s = setSession(s, "A", d("a"))
      s = mirrorRun(s, "B", "run")
      expect(hasTransient(s)).toBe(false)
    })
  })
})
