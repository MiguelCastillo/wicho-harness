import { describe, expect, it } from "vitest";
import { ApiError, ServerUnreachableError } from "../../shared/api";
import { LOADS, loadFailure, type LoadName } from "../state/loadFailure";

describe("loadFailure", () => {
  it("makes a transient banner that says what didn't load when the server can't be reached", () => {
    expect(loadFailure("sessions", new ServerUnreachableError())).toEqual({
      message: "Can't reach the wicho server, so your chats list didn't load.",
      kind: "transient",
      recheck: "load:sessions",
    });
    expect(loadFailure("connectors", new ServerUnreachableError()).message).toBe(
      "Can't reach the wicho server, so your connections didn't load.",
    );
    expect(loadFailure("preferences", new ServerUnreachableError()).message).toBe(
      "Can't reach the wicho server, so your preferences didn't load.",
    );
    expect(loadFailure("modelSettings", new ServerUnreachableError()).message).toBe(
      "Can't reach the wicho server, so your model settings didn't load.",
    );
  });

  it("gives each load its own check id", () => {
    const ids = (Object.keys(LOADS) as LoadName[]).map((l) => {
      const e = loadFailure(l, new ServerUnreachableError());
      return e.kind === "transient" ? e.recheck : undefined;
    });
    expect(ids.every((id) => typeof id === "string")).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps the server's own wording and is dismissible for any other failure", () => {
    expect(loadFailure("preferences", new ApiError("Not allowed", 403, {}))).toEqual({
      message: "Not allowed",
      kind: "dismissible",
    });
    expect(loadFailure("connectors", new Error("boom"))).toEqual({ message: "boom", kind: "dismissible" });
    expect(loadFailure("sessions", "odd")).toEqual({ message: "odd", kind: "dismissible" });
  });
});
