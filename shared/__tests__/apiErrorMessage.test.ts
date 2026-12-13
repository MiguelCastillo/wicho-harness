import { afterEach, describe, it, expect, vi } from "vitest";
import { ApiError, ServerUnreachableError, getConnectors } from "../api";

// The message of an ApiError comes from the body's `error`: our own server
// sends a plain string, a llama server sends an object with a `message`.

function answer(status: number, statusText: string, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, status, statusText, json: async () => body })),
  );
}

async function failure(): Promise<ApiError> {
  try {
    await getConnectors();
  } catch (e) {
    return e as ApiError;
  }
  throw new Error("expected the call to fail");
}

afterEach(() => vi.unstubAllGlobals());

describe("ApiError message", () => {
  it("uses the message inside an error object", async () => {
    const data = { error: { code: 400, message: "model 'x' resolves no file to download", type: "invalid_request_error" } };
    answer(400, "Bad Request", data);
    const e = await failure();
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toBe("model 'x' resolves no file to download");
    expect(e.status).toBe(400);
    expect(e.data).toEqual(data);
  });

  it("keeps a plain string error as it is", async () => {
    answer(409, "Conflict", { error: "this chat is open elsewhere", reason: "owned" });
    const e = await failure();
    expect(e.message).toBe("this chat is open elsewhere");
    expect(e.data.reason).toBe("owned");
  });

  it("falls back to the method, path and status when there is no error", async () => {
    answer(500, "Internal Server Error", {});
    const e = await failure();
    expect(e.message).toBe("GET /api/connectors: 500 Internal Server Error");
  });
});

describe("a request that got no answer", () => {
  it("becomes ServerUnreachableError, whatever the browser called it", async () => {
    for (const raw of ["Load failed", "Failed to fetch"]) {
      vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError(raw); }));
      const e = await failure();
      expect(e).toBeInstanceOf(ServerUnreachableError);
      expect(e).not.toBeInstanceOf(ApiError);
      expect(e.message).toBe("Can't reach the wicho server.");
    }
  });

  it("lets an abort through unchanged", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError");
    vi.stubGlobal("fetch", vi.fn(async () => { throw abort; }));
    expect(await failure()).toBe(abort);
  });
});
