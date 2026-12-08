// inspect_page: opens a URL in headless Chrome (the one already installed; no
// browser is downloaded) and returns text for the model: the title, the
// visible structure, and the result of a script it may give. This is how the
// model checks layout, as a person would. page_screenshot (below) is the tool
// that takes a picture; this one never does. Chrome itself is started by
// backend/io/browser.ts; this file holds the host rule, the scripts, the
// messages and the report.

import { existsSync } from "node:fs";
import path from "node:path";
import { BrowserTimeout, type BrowserVisit, visitPage } from "../io/browser.ts";
import { ToolError, type ToolContext, type ToolSpec, fn, note, textFact, urlFacts } from "./toolkit.ts";
import { readImage, save as saveImage } from "./images.ts";
import { getCapabilities } from "../../shared/api.ts";
import type { Connector } from "../sessions/store.ts";
import type { Kind } from "../../shared/types/chat.ts";
import { sessionFolder } from "../sessions/sessionFile.ts";

const TIME_LIMIT_MS = 30_000;
export const MAX_CHARS = 12_000;

// The viewport the screenshot tool starts at, and the most a width or height
// argument may ask for (the picture stays under the image store's 10 MB limit).
const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const MAX_VIEWPORT_SIDE = 2560;

// The extension the image store saves a media type under (the store's own
// allow list, in backend/tools/images.ts). Only for naming the saved file in
// a result; the store keeps the file.
const EXT_BY_MEDIA = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpeg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
]);

// This computer's own hosts, where the user's dev server is. The redirect
// guard below refuses to leave them without the model calling again with the
// new address.
export function isLocalHost(url: URL): boolean {
  const h = url.hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
}

// Where Chrome usually is. LLAMA_MUI_CHROME wins. `exists` is a parameter so
// tests can pick the platform's answer.
export function chromeCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const list: string[] = [];
  if (env.LLAMA_MUI_CHROME) list.push(env.LLAMA_MUI_CHROME);
  if (platform === "darwin") {
    list.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    );
  } else if (platform === "win32") {
    for (const base of [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]) {
      if (!base) continue;
      list.push(
        path.win32.join(base, "Google", "Chrome", "Application", "chrome.exe"),
        path.win32.join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
      );
    }
  } else {
    list.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
      "/usr/bin/microsoft-edge",
    );
  }
  return list;
}

export function findChrome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = existsSync,
): string | null {
  return chromeCandidates(env, platform).find(exists) ?? null;
}

export const NO_CHROME =
  "Chrome wasn't found on this computer, so the page can't be opened. Tell the user to install Google Chrome, " +
  "or to set the LLAMA_MUI_CHROME environment variable to the path of a Chrome or Chromium program and restart wicho. " +
  "fetch_url can still read the page's HTML as text.";

// Cuts text to `max` characters and says so.
export function capText(text: string, max = MAX_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n… (cut: ${text.length - max} more characters; ask for less, or narrow the script)`;
}

// The reply: header, the outline and the script's result, each capped so
// that the outline can't crowd out the result.
export function formatReport(r: { url: string; title: string; outline: string; scriptResult?: string }): string {
  const parts = [`${r.url}\nTitle: ${r.title || "(none)"}`];
  const outlineBudget = r.scriptResult === undefined ? MAX_CHARS : Math.floor(MAX_CHARS / 2);
  parts.push(`Page:\n${capText(r.outline || "(nothing visible)", outlineBudget)}`);
  if (r.scriptResult !== undefined) parts.push(`Script result:\n${capText(r.scriptResult, MAX_CHARS - outlineBudget)}`);
  return parts.join("\n\n");
}

// Runs in the page: the visible text and structure as short lines, one per
// element worth naming, indented by nesting. Written as a string because it
// is sent to the browser as-is.
const OUTLINE_SCRIPT = `(() => {
  const lines = [];
  const clean = (s) => (s || "").replace(/[\\u200b\\u200c\\u200d\\ufeff]/g, "").replace(/\\s+/g, " ").trim();
  const visible = (el) => {
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden") return false;
    return true;
  };
  const nameOf = (el) => {
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) {
      const t = labelledby.split(/\\s+/).map((id) => clean(document.getElementById(id)?.textContent)).filter(Boolean).join(" ");
      if (t) return t;
    }
    return clean(el.getAttribute("aria-label")) || clean(el.labels?.[0]?.textContent) || clean(el.innerText || el.textContent) ||
      clean(el.getAttribute("alt")) || clean(el.getAttribute("title")) || clean(el.getAttribute("placeholder")) || clean(el.value);
  };
  const walk = (node, depth) => {
    if (node.nodeType === 3) {
      const t = clean(node.textContent);
      if (t) lines.push("  ".repeat(depth) + t);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node, tag = el.tagName.toLowerCase();
    if (["script", "style", "noscript", "template", "svg", "head"].includes(tag)) return;
    if (!visible(el)) return;
    const pad = "  ".repeat(depth);
    if (/^h[1-6]$/.test(tag)) { lines.push(pad + "[" + tag + "] " + nameOf(el)); return; }
    if (tag === "button" || el.getAttribute("role") === "button") { lines.push(pad + "[button] " + nameOf(el) + (el.disabled ? " (disabled)" : "")); return; }
    if (tag === "a" && el.getAttribute("href") !== null) { lines.push(pad + "[link] " + nameOf(el) + " -> " + el.getAttribute("href")); return; }
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const type = tag === "input" ? el.type : tag;
      const value = type === "password" ? "" : clean(el.value);
      lines.push(pad + "[" + type + "] " + nameOf(el) + (value ? ' = "' + value + '"' : "") + (el.disabled ? " (disabled)" : ""));
      return;
    }
    if (tag === "img") { lines.push(pad + "[img] " + nameOf(el)); return; }
    const landmark = ["nav", "main", "header", "footer", "aside", "form", "dialog", "table", "ul", "ol"].includes(tag);
    if (landmark) lines.push(pad + "<" + tag + ">");
    for (const c of el.childNodes) walk(c, landmark ? depth + 1 : depth);
    if (el.shadowRoot) for (const c of el.shadowRoot.childNodes) walk(c, depth + 1);
  };
  walk(document.body || document.documentElement, 0);
  return lines.join("\\n");
})()`;

// A script the model gave is either an expression ("document.title") or
// statements with a return; both work.
export function wrapScript(script: string): string {
  let isExpression = true;
  try {
    new Function(`return (${script});`);
  } catch {
    isExpression = false;
  }
  const body = isExpression ? `return (${script});` : script;
  return `(async () => { const r = await (async () => { ${body}\n})(); return r === undefined ? "undefined" : JSON.stringify(r); })()`;
}

// Opens the page, runs the outline script (and the model's, if it gave one)
// and formats the report. No screenshot is ever taken here.
async function inspect(
  url: URL,
  script: string | undefined,
  chrome: string,
): Promise<{ report: string }> {
  const scripts: BrowserVisit["scripts"] = [{ source: OUTLINE_SCRIPT, onError: "throw" }];
  if (script !== undefined) scripts.push({ source: wrapScript(script), onError: "report" });
  try {
    const visit = await visitPage({
      chrome,
      url: url.href,
      why: "inspect.profile",
      timeoutMs: TIME_LIMIT_MS,
      checkFinalUrl: (finalUrl) => {
        if (isLocalHost(url) && !isLocalHost(finalUrl) && finalUrl.protocol !== "about:") {
          throw new ToolError(
            `${url.href} redirected to ${finalUrl.href}, a host that needs the user's approval. Call inspect_page with that URL instead.`,
          );
        }
      },
      scripts,
    });
    const [outline, given] = visit.results;
    const scriptResult =
      given === undefined
        ? undefined
        : "value" in given
          ? given.value
          : `Error: the script failed: ${given.error}. It runs in the page, so it can use document and window and must return something JSON can hold.`;
    const status = visit.status === null ? "" : ` (HTTP ${visit.status})`;
    const report = formatReport({ url: visit.finalUrl + status, title: visit.title, outline: "value" in outline ? outline.value : "", scriptResult });
    return { report };
  } catch (e: any) {
    if (e instanceof ToolError) throw e;
    if (e instanceof BrowserTimeout) {
      throw new ToolError(`the page didn't finish within ${TIME_LIMIT_MS / 1000} seconds. Try a simpler page, or check that the server is running.`);
    }
    throw new ToolError(
      `couldn't open ${url.href} in Chrome: ${e.message}. Check the address and that the server is running, or use fetch_url to read the HTML.`,
    );
  }
}

async function visitForScreenshot(
  url: URL,
  chrome: string,
  viewport: { width: number; height: number },
  script: string | undefined,
  fullPage: boolean,
): Promise<{ finalUrl: string; status: number | null; title: string; screenshot: Buffer; scriptResult?: string }> {
  const scripts: BrowserVisit["scripts"] = [];
  if (script !== undefined) scripts.push({ source: wrapScript(script), onError: "report" });
  try {
    const visit = await visitPage({
      chrome,
      url: url.href,
      why: "screenshot.profile",
      timeoutMs: TIME_LIMIT_MS,
      checkFinalUrl: (finalUrl) => {
        if (isLocalHost(url) && !isLocalHost(finalUrl) && finalUrl.protocol !== "about:") {
          throw new ToolError(
            `${url.href} redirected to ${finalUrl.href}, a host that needs the user's approval. Call page_screenshot with that URL instead.`,
          );
        }
      },
      viewport,
      screenshot: true,
      screenshotMaxWidth: viewport.width,
      fullPage,
      scripts,
    });
    if (!visit.screenshot) throw new ToolError("the page opened but no picture came back; try again.");
    const scriptResult =
      scripts.length === 0
        ? undefined
        : "value" in visit.results[0]
          ? visit.results[0].value
          : `Error: the script failed: ${(visit.results[0] as { error: string }).error}.`;
    return { finalUrl: visit.finalUrl, status: visit.status, title: visit.title, screenshot: visit.screenshot, scriptResult };
  } catch (e: any) {
    if (e instanceof ToolError) throw e;
    if (e instanceof BrowserTimeout) {
      throw new ToolError(`the page didn't finish within ${TIME_LIMIT_MS / 1000} seconds. Try a simpler page, or check that the server is running.`);
    }
    throw new ToolError(
      `couldn't open ${url.href} in Chrome: ${e.message}. Check the address and that the server is running.`,
    );
  }
}

// Whether this call's model can receive images, decided per call from what the
// server knows: the call's connector and model, and the connector's
// capabilities for it. Only a plain yes counts; false or unknown (not known to
// be able to) both answer no.
async function modelReceivesImages(ctx: { connectorId?: string; model?: string; store: ToolContext["store"] }): Promise<boolean> {
  if (!ctx.connectorId || !ctx.model) return false;
  const connector = ctx.store.connectors.find((c: Connector) => c.id === ctx.connectorId);
  const kind: Kind = connector?.kind ?? "llama";
  const caps = await getCapabilities(ctx.connectorId, ctx.model, kind);
  return caps?.images === true;
}

// A width or height argument: a whole number of pixels in 1..MAX_VIEWPORT_SIDE,
// or undefined when not given, or a ToolError when given but wrong.
function viewportSide(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  const n = typeof v === "string" ? Number(v.trim()) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_VIEWPORT_SIDE) {
    throw new ToolError(`${name} must be a whole number of pixels between 1 and ${MAX_VIEWPORT_SIDE}.`);
  }
  return n;
}

const inspectPage: ToolSpec = {
  name: "inspect_page",
  group: "web",
  // A script changes something: the page itself.
  effect: (args) => (typeof args?.script === "string" && args.script.trim() ? "change" : "none"),
  label: "Inspect pages in a browser",
  summary: "Open a page in Chrome and read its title, visible structure and a script's result.",
  definition: fn(
    "inspect_page",
    "Open a web page in a real headless Chrome and return text: its title, and its visible text and structure " +
      "(headings, buttons, inputs and links with their names). With script, also run that JavaScript in the page " +
      "and return its JSON result, for example " +
      "[...document.querySelectorAll('button')].map(b => b.getBoundingClientRect()) to check layout. " +
      "Use it whenever the user asks you to check, look at or debug a page, or asks why a change isn't showing: " +
      "this is how you see a page, so don't say you can't. " +
      "It returns text and measurements, not a picture: for a screenshot of the page, call page_screenshot. " +
      "Each call opens a fresh browser that shares nothing with the user's own: an app that remembers what was " +
      "open (a chat, a login) shows its starting screen, so an empty page is not what the user sees, and a URL " +
      "you guess may not exist. Say so when it matters, and check the app's routes before trying an address. " +
      "The tool has no click or type option, but your script runs in the page and can do both: " +
      "element.click(), set an input's value and dispatch an input event, scroll, then await a short wait and " +
      "return what changed. Do the whole sequence in one script, since the next call starts from a fresh page. " +
      "Pages open at once.",
    {
      type: "object",
      properties: {
        url: { type: "string", description: "The full URL, like http://localhost:5173/ or https://example.com." },
        script: {
          type: "string",
          description:
            "Optional JavaScript to run in the page: an expression, or statements ending in return. The result must be JSON-serializable.",
        },
      },
    },
  ),
  // The script's size only: it can hold anything.
  audit: (args) => ({ ...urlFacts(args.url), scriptBytes: typeof args.script === "string" ? Buffer.byteLength(args.script) : 0 }),
  async run(ctx, args) {
    let url: URL;
    try {
      url = new URL(String(args.url ?? "").trim());
    } catch {
      throw new ToolError("Call inspect_page with url (a full URL, like http://localhost:5173/) to open a page.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new ToolError("only http and https URLs");
    if (args.script !== undefined && typeof args.script !== "string") throw new ToolError("script must be a string of JavaScript");
    const chrome = findChrome();
    if (!chrome) throw new ToolError(NO_CHROME);
    const { report } = await inspect(url, args.script, chrome);
    return report;
  },
};

// page_screenshot: opens a URL in a fresh headless Chrome and takes a picture
// of the final page. The picture is saved in the session's own image store and
// the result names where it is: the image id and its file path. The picture
// itself never goes out in this result; a model that needs to see it fetches
// it with read_image, in a call of its own.
const pageScreenshot: ToolSpec = {
  name: "page_screenshot",
  group: "web",
  // Only opens and reads a page; saving the picture is a file in the session's
  // own store, which the image store handles.
  effect: "none",
  label: "Screenshot a page",
  summary: "Open a page in Chrome and save a screenshot, returning its id and location.",
  definition: fn(
    "page_screenshot",
    "Open a web page in a real headless Chrome and take a screenshot of the final page. The picture is " +
      "saved in the chat's own image store and is not attached to this result: the result names where it " +
      "is (an image id and a file path), the picture is shown to the user in the chat, and when you need to " +
      "see it yourself, call read_image with that id to " +
      "have the picture sent to you. With script, also run that JavaScript in the page before the picture " +
      "is taken, so the screenshot shows the changed state. " +
      "Width and height are optional and set the browser window the page opens in (in pixels), which changes " +
      "how much of the page the picture shows; the default is 1280x800. Set fullPage to capture the whole " +
      "tall page instead of just the visible window. Use inspect_page to read a page's text and structure; " +
      "use this when a picture is what's needed. Each call opens a fresh browser that shares nothing with the " +
      "user's own, so an app that remembers what was open (a chat, a login) shows its starting screen.",
    {
      type: "object",
      properties: {
        url: { type: "string", description: "The full URL, like http://localhost:5173/ or https://example.com." },
        script: {
          type: "string",
          description:
            "Optional JavaScript to run in the page before the screenshot is taken: an expression, or statements ending in return. " +
            "The result must be JSON-serializable. The screenshot captures the page after the script has run.",
        },
        width: { type: "number", description: "Optional window width in pixels (1-2560). Default 1280." },
        height: { type: "number", description: "Optional window height in pixels (1-2560). Default 800." },
        fullPage: { type: "boolean", description: "When true, capture the whole tall page instead of just the visible window." },
      },
      required: ["url"],
    },
  ),
  audit: (args) => ({
    ...urlFacts(args.url),
    scriptBytes: typeof args.script === "string" ? Buffer.byteLength(args.script) : 0,
    width: viewportSide(args.width, "width") ?? null,
    height: viewportSide(args.height, "height") ?? null,
    fullPage: args.fullPage === true,
  }),
  async run(ctx, args) {
    let url: URL;
    try {
      url = new URL(String(args.url ?? "").trim());
    } catch {
      throw new ToolError("Call page_screenshot with url (a full URL, like http://localhost:5173/) to screenshot a page.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new ToolError("only http and https URLs");
    if (args.script !== undefined && typeof args.script !== "string") throw new ToolError("script must be a string of JavaScript");
    const width = viewportSide(args.width, "width");
    const height = viewportSide(args.height, "height");
    const viewport = { width: width ?? DEFAULT_VIEWPORT.width, height: height ?? DEFAULT_VIEWPORT.height };
    const fullPage = args.fullPage === true;
    const chrome = findChrome();
    if (!chrome) throw new ToolError(NO_CHROME);
    const shot = await visitForScreenshot(url, chrome, viewport, args.script, fullPage);
    const where = shot.status === null ? "" : ` (HTTP ${shot.status})`;
    const what = `${shot.finalUrl}${where} — "${shot.title || "(no title)"}"`;
    const scriptLine = shot.scriptResult !== undefined ? `\nScript result:\n${capText(shot.scriptResult)}` : "";
    // Save the bytes in the session's image store and name the location in the
    // result text. The picture itself is not attached to what the model reads;
    // the ref goes with the result so the page draws it in the chat, and the
    // turn loop sends its bytes on only to a model that can read images.
    const sessionId = ctx.chatId.split(":")[0];
    const { id, mediaType } = await saveImage(sessionId, shot.screenshot, "image/png");
    const file = path.join(sessionFolder(sessionId), "images", `${id}.${EXT_BY_MEDIA.get(mediaType) ?? "png"}`);
    note(ctx, { savedImage: id, imageType: mediaType, imageBytes: shot.screenshot.byteLength });
    return {
      images: [{ id, mediaType }],
      text:
        `Screenshot of ${what} (${mediaType}, ${shot.screenshot.byteLength} bytes) was saved. ` +
        `Image id: ${id}. File: ${file}. ` +
        `The picture is shown to the user in the chat; to see it yourself, call read_image with this id; it sends the image to the model that can read images.${scriptLine}`,
    };
  },
};

// read_image: sends a picture the session's image store already holds (a
// screenshot page_screenshot saved, for example) to the model, in this call's
// result. The picture's bytes never pass through the model's own words; the
// result carries a reference the turn loop turns into the image. Whether the
// model can read images is decided per call here, not by the saving tool.
const readImageTool: ToolSpec = {
  name: "read_image",
  group: "images",
  // Reads a stored file and hands it to the model; changes nothing.
  effect: "none",
  label: "Send a saved image to the model",
  summary: "Send a picture the chat already saved (a screenshot's id) to the model that can read images.",
  definition: fn(
    "read_image",
    "Send a picture this chat already saved to the model, in this call. Use it with the image id that " +
      "page_screenshot named when it saved a screenshot, whenever you need to see that picture. The picture " +
      "is attached to this call's result, so you see it in the same turn. When the model on this call can't " +
      "read images (or the server has no answer either way), the result says the picture was not sent and " +
      "carries no reference; then describe the page with inspect_page instead. The id must be one this chat " +
      "saved; an unknown id is an error naming the ids this chat holds.",
    {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "The image id page_screenshot named when it saved the picture (the 36-character id, not a file path).",
        },
      },
      required: ["id"],
    },
  ),
  // The id only: plain facts, never contents or paths.
  audit: (args) => ({ imageId: textFact(args.id, 36) }),
  async run(ctx, args) {
    const id = typeof args.id === "string" ? args.id.trim() : "";
    if (!id) throw new ToolError("Call read_image with id: the image id page_screenshot named when it saved the picture.");
    // The store's own id rule (the same one its read uses): a plain 36-char id,
    // no path tricks. A wrong shape is the model's mistake to correct.
    if (!/^[a-f0-9-]{36}$/.test(id)) {
      throw new ToolError("That isn't an image id: use the 36-character id page_screenshot named, not a file path or a fragment.");
    }
    if (!(await modelReceivesImages(ctx))) {
      // Unknown counts as cannot-receive: no reference, just the plain note.
      note(ctx, { imageSent: false, reason: "model-cannot-read-images" });
      return "The picture was not sent: this model can't read images, and the server has no answer either way. Describe the page with inspect_page instead.";
    }
    // The store checks the id and finds the file; a missing picture is a
    // ToolError the model can act on, not a thrown HTTP error.
    let image: { bytes: Buffer; mediaType: string };
    try {
      image = await readImage(ctx.chatId.split(":")[0], id);
    } catch (e: any) {
      throw new ToolError(
        e?.status === 404 || /not found/i.test(String(e?.message))
          ? `No picture with id ${id} is saved in this chat. Use an image id page_screenshot named in this chat; ids don't carry over between chats.`
          : `couldn't read image ${id}: ${e?.message ?? e}`,
      );
    }
    note(ctx, { imageSent: true, imageType: image.mediaType, imageBytes: image.bytes.byteLength });
    return {
      images: [{ id, mediaType: image.mediaType }],
      text: `Image ${id} (${image.mediaType}, ${image.bytes.byteLength} bytes) is attached to this result.`,
    };
  },
};

export const INSPECT_TOOLS = [inspectPage, pageScreenshot];
// read_image is not about pages: it sends any picture the session's image
// store holds (a screenshot today, a page of a PDF tomorrow) to the model, so
// it is registered under its own group, not the web tools.
export const IMAGE_TOOLS = [readImageTool];
