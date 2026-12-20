import { describe, expect, it } from "vitest";
import type { Session } from "../../shared/types/index";
import { INTERRUPTED } from "../../shared/harness/index";
import { emptySessionState, fromSession, stateKey, toSession, type SessionState } from "../state/sessionState";

const bare = { id: "x", title: "t", model: "m" } as Session;

const planOf = (status: string) =>
  [
    { id: "a", text: "First", status },
    { id: "b", text: "Second", status: "pending" },
  ] as Session["plan"];

describe("sessionState", () => {
  it("opens a session that lacks most fields with a default for each", () => {
    const state = fromSession(bare);
    expect(state).toEqual(emptySessionState());
  });

  it("pins plans from older sessions after the last message", () => {
    const state = fromSession({
      ...bare,
      messages: [
        { role: "user", content: "one" },
        { role: "assistant", content: "two" },
      ],
      plan: planOf("pending"),
      pastPlans: [{ steps: planOf("done"), anchor: null }],
    } as unknown as Session);
    expect(state.planAnchor).toBe("at:2");
    expect(state.pastPlans[0].anchor).toBe("at:2");
  });

  it("keeps a plan's own anchor and gives no anchor without a plan", () => {
    expect(fromSession({ ...bare, plan: planOf("pending"), planAnchor: "turn-1" }).planAnchor).toBe("turn-1");
    expect(fromSession({ ...bare, plan: null, planAnchor: "turn-1" }).planAnchor).toBeNull();
  });

  it("gives steps without an id one", () => {
    const state = fromSession({
      ...bare,
      plan: [{ text: "No id", status: "pending" }],
    } as unknown as Session);
    expect(state.plan?.[0].id).toBeTruthy();
  });

  it("resets a running step to pending unless the session is live", () => {
    const saved = { ...bare, plan: planOf("running") };
    expect(fromSession(saved).plan?.[0].status).toBe("pending");
    expect(fromSession(saved, { live: true }).plan?.[0].status).toBe("running");
  });

  it("hides the interrupted mark only while the run is going", () => {
    const saved = { ...bare, failed: INTERRUPTED };
    expect(fromSession(saved).failed).toBe(INTERRUPTED);
    expect(fromSession(saved, { live: true }).failed).toBeNull();
    expect(fromSession(saved, { live: true, running: false }).failed).toBe(INTERRUPTED);
    expect(fromSession({ ...bare, failed: "boom" }, { live: true }).failed).toBe("boom");
  });

  it("round trips: a state saved and opened again is the same state", () => {
    const state = {
      ...emptySessionState(),
      messages: [{ role: "user", content: "hello" }],
      contextStart: 1,
      workingDir: "/tmp/w",
      promptDir: "/tmp/w",
      modelName: "Greeting",
      plan: planOf("done"),
      planAnchor: "at:1",
      planContext: "ctx",
      planSummary: "sum",
      planId: "p1",
      todos: [],
      parentId: "parent",
      titleHint: "hint",
      planMovedIn: true,
      queue: [{ id: "q1", text: "later", options: { model: "m", toolsOn: true, modelOptions: {} }, queuedAt: 5 }],
      queuePaused: true,
    } as ReturnType<typeof emptySessionState>;
    const saved = toSession(state, { id: "x", model: "m" });
    expect(fromSession(saved)).toEqual(state);
  });

  it("keeps a mid-chat folder change unfixed across a save, so the next reply reads the new folder", () => {
    // A folder change unfreezes the prompt's folder and the instructions
    // (folderChangeUnfreezes). A save carries them as JSON, which drops keys
    // with no value: opening must keep "unfixed, read it again", never turn
    // it into "fixed: none" (null) — that was the bug this unfreeze fixes.
    const state = {
      ...emptySessionState(),
      workingDir: "/new",
      promptDir: undefined,
      projectInstructions: undefined,
      persona: "Builder",
      personaText: "Look, don't touch.",
    } as ReturnType<typeof emptySessionState>;
    const saved = JSON.parse(JSON.stringify(toSession(state, { id: "x", model: "m" })));
    const opened = fromSession(saved);
    expect(opened.workingDir).toBe("/new");
    expect(opened.promptDir).toBeUndefined();
    expect(opened.projectInstructions).toBeUndefined();
    // The fixed persona survives the save unchanged.
    expect(opened.persona).toBe("Builder");
    expect(opened.personaText).toBe("Look, don't touch.");
  });

  it("titles the session by the model's name, else the hint, else the first message", () => {
    const messages = [{ role: "user", content: "a".repeat(100) }] as Session["messages"];
    const base = { ...emptySessionState(), messages };
    const title = (s: Partial<typeof base>) => toSession({ ...base, ...s }, { id: "x", model: "m" }).title;
    expect(title({ modelName: "Named", titleHint: "Hint" })).toBe("Named");
    expect(title({ titleHint: "Hint" })).toBe("Hint");
    expect(title({})).toBe("a".repeat(80));
    expect(toSession(emptySessionState(), { id: "x", model: "m" }).title).toBe("New session");
  });

  it("carries the id and model it is given", () => {
    const s = toSession(emptySessionState(), { id: "abc", model: "big" });
    expect(s.id).toBe("abc");
    expect(s.model).toBe("big");
  });

  it("saves the connection it is given, and leaves it out without one", () => {
    expect(toSession(emptySessionState(), { id: "x", model: "m", connectorId: "c-1" }).connectorId).toBe("c-1");
    expect("connectorId" in toSession(emptySessionState(), { id: "x", model: "m" })).toBe(false);
    expect("connectorId" in toSession(emptySessionState(), { id: "x", model: "m", connectorId: null })).toBe(false);
  });

  it("tells two sessions on different connections apart", () => {
    const a = toSession(emptySessionState(), { id: "x", model: "m", connectorId: "c-1" });
    const b = toSession(emptySessionState(), { id: "x", model: "m", connectorId: "c-2" });
    expect(stateKey(a)).not.toBe(stateKey(b));
    expect(stateKey(a)).toBe(stateKey({ ...a }));
  });

  it("ignores a legacy autoApprove field: never saved, never changing anything", () => {
    // Older session files may still carry the session switches' flags. The page
    // treats the field as unknown data: it opens the same, saves without it,
    // and it changes no comparison (approvals come from the project's rules).
    const legacy = { ...bare, autoApprove: { changes: true, commands: true } };
    expect(stateKey(legacy)).toBe(stateKey(bare));
    const opened = fromSession(legacy);
    expect(opened).toEqual(fromSession(bare));
    expect("autoApprove" in opened).toBe(false);
    const saved = toSession(opened, { id: "x", model: "m" });
    expect("autoApprove" in saved).toBe(false);
  });

  it("carries the queue and its pause: empty and not paused for a new or old chat, as loaded for a saved one", () => {
    expect(emptySessionState()).toMatchObject({ queue: [], queuePaused: false });
    expect(fromSession(bare)).toMatchObject({ queue: [], queuePaused: false });
    const item = { id: "q1", text: "later", options: { model: "m", toolsOn: false, modelOptions: { think: true } }, queuedAt: 5 };
    const state = fromSession({ ...bare, queue: [item], queuePaused: true });
    expect(state.queue).toEqual([item]);
    expect(state.queuePaused).toBe(true);
    const saved = toSession(state, { id: "x", model: "m" });
    expect(saved.queue).toEqual([item]);
    expect(saved.queuePaused).toBe(true);
  });

  it("carries the background jobs: none for a new or old chat, as loaded for a saved one", () => {
    expect(emptySessionState().jobs).toEqual([]);
    expect(fromSession(bare).jobs).toEqual([]);
    const job = {
      id: "job-1", command: "npm test", cwd: "/repo", status: "done", exitCode: 0, signal: null,
      startedAt: 1, endedAt: 2, owner: { serverId: "s", pid: 1 }, anchor: "at:0",
    } as const;
    expect(fromSession({ ...bare, jobs: [job] }).jobs).toEqual([job]);
  });

  it("saves every field of the state, and nothing else besides id, title and model", () => {
    const state = { ...emptySessionState(), workingDir: "/w" };
    const saved = toSession(state, { id: "x", model: "m" });
    const savedKeys = Object.keys(saved).filter((k) => !["id", "title", "model", "connectorId"].includes(k));
    expect(savedKeys.sort()).toEqual(Object.keys(state).sort());
  });

  it("opens a saved ending kind, shows none while the run is going, and ignores an unknown one", () => {
    expect(fromSession({ ...bare, endedBy: "restart" }).endedBy).toBe("restart");
    expect(fromSession({ ...bare, endedBy: "restart" }, { live: true }).endedBy).toBeNull();
    expect(fromSession({ ...bare, endedBy: "nonsense" as any }).endedBy).toBeNull();
    expect(fromSession(bare).endedBy).toBeNull();
  });

  describe("stateKey", () => {
    const saved = (state: SessionState, model = "m") => toSession(state, { id: "x", model });
    // A value different from the empty one, for every field. Typed as a record of
    // every field, so a field added to the state fails to compile here until it is placed.
    const changed: Record<keyof SessionState, unknown> = {
      messages: [{ role: "user", content: "hi" }],
      contextStart: 1,
      attachments: [{ path: "/a", kind: "file" }],
      workingDir: "/w",
      promptDir: "/p",
      persona: "Reviewer",
      personaText: "Look, don't touch.",
      projectInstructions: { file: "AGENTS.md", text: "Be kind." },
      usage: { total: 1 },
      failed: "boom",
      endedBy: "restart",
      modelName: "Named",
      plan: planOf("pending"),
      planProposal: planOf("pending"),
      planProposalNote: { reason: "why", stepId: "s1" },
      planContext: "ctx",
      planSummary: "sum",
      planId: "p1",
      planAnchor: "at:1",
      pastPlans: [{ steps: planOf("done"), anchor: "at:0" }],
      todos: [{ id: "t", summary: "Do it", description: "", context: "", status: "open", createdAt: 1 }],
      parentId: "parent",
      threads: [{ id: "th" }],
      jobs: [{ id: "job-1" }],
      titleHint: "hint",
      planMovedIn: true,
      queue: [{ id: "q1", text: "later", options: { model: "m", toolsOn: false, modelOptions: {} }, queuedAt: 5 }],
      queuePaused: true,
    };

    it("differs when any field of the state differs", () => {
      const base = stateKey(saved(emptySessionState()));
      for (const key of Object.keys(emptySessionState()) as (keyof SessionState)[]) {
        const next = { ...emptySessionState(), [key]: changed[key] } as SessionState;
        expect(stateKey(saved(next)), key).not.toBe(base);
      }
    });

    it("differs when the model differs", () => {
      expect(stateKey(saved(emptySessionState(), "a"))).not.toBe(stateKey(saved(emptySessionState(), "b")));
    });

    it("ignores the id and the title", () => {
      const a = { ...saved(emptySessionState()), id: "one", title: "First" };
      const b = { ...saved(emptySessionState()), id: "two", title: "Second" };
      expect(stateKey(a)).toBe(stateKey(b));
    });

    it("counts a missing field as an empty one", () => {
      expect(stateKey(bare)).toBe(stateKey(saved(emptySessionState())));
    });

    it("is the same for a state saved and opened again", () => {
      const state = { ...emptySessionState(), ...changed } as SessionState;
      const session = saved(state);
      expect(stateKey({ ...session, ...fromSession(session) })).toBe(stateKey(session));
    });
  });

  it("keeps every saved session key in the state, except the ones the server owns", () => {
    // Session's own fields (api.ts): each is either held by the state or set by the server.
    // `draft` is the message box's text, which Chat.tsx saves itself, not session state.
    const serverOwned = ["userName", "group", "revision", "run", "holder", "actions", "folderProblems", "draft"];
    // Typed as a record of every key, so a field added to Session fails to compile here until it is placed.
    const all: Record<keyof Session, true> = {
      id: true, title: true, model: true, connectorId: true, messages: true, contextStart: true, attachments: true,
      workingDir: true, usage: true, failed: true, endedBy: true, plan: true, planProposal: true, planProposalNote: true, planContext: true,
      planSummary: true, planAnchor: true, planId: true, pastPlans: true, promptDir: true, persona: true, personaText: true, projectInstructions: true, modelName: true,
      userName: true, group: true, todos: true, parentId: true, threads: true, jobs: true,
      titleHint: true, planMovedIn: true, revision: true, run: true, holder: true, actions: true, folderProblems: true, queue: true, queuePaused: true, draft: true,
    };
    const everySessionKey = Object.keys(all) as (keyof Session)[];
    const stateKeys = Object.keys(emptySessionState());
    // `autoApprove` is no longer a field of Session at all: old session files
    // that carry it hold it as unknown data (the page ignores it, see the
    // legacy test above), so there is nothing to place here.
    for (const key of everySessionKey) {
      if (["id", "title", "model", "connectorId", ...serverOwned].includes(key)) continue;
      expect(stateKeys, key).toContain(key);
    }
  });
});
