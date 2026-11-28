// The page watch: after a focus on a field, it records for a few seconds what
// the page did (focus moves, window scrolling, window and visual viewport size,
// size of the main content) and says whether the page jumped to the top and
// what happened just before. Built to find why a phone's Settings page scrolls
// to the top when a field is tapped. DOM only, no React. Never reads text:
// elements are named by tag and MUI class only. The page sends the result to
// the server log as one `page.watch` line (route added in a later step).

import { LABEL_SHAPE } from "../scroll/scrollTrace.ts";

/**
 * Watch the page. Set to false to stop recording (nothing is started, nothing
 * is sent).
 */
export const PAGE_WATCH_ON = true;
/** How long one recording lasts after a focus, in ms. */
export const PAGE_WATCH_MS = 4000;
export const PAGE_WATCH_MAX_ENTRIES = 200;

export const PAGE_WATCH_KINDS = ["focusin", "focusout", "scroll", "resize", "vvresize", "vvscroll", "content"] as const;
export type WatchKind = (typeof PAGE_WATCH_KINDS)[number];

/**
 * One moment. `what` is a label (see LABEL_SHAPE), `a` and `b` are numbers
 * whose meaning depends on the kind:
 *  focusin, focusout: a = window.scrollY
 *  scroll:            a = window.scrollY
 *  resize:            a = window.innerHeight
 *  vvresize, vvscroll: a = visualViewport.height, b = visualViewport.offsetTop
 *  content:           a = height before, b = height after
 */
export type WatchEntry = { t: number; kind: WatchKind; what: string; a: number; b: number };

export type WatchSummary = {
  entries: number;
  /** window.scrollY when the field got focus. */
  scrollBefore: number;
  /** The lowest window.scrollY seen after the focus (the start value if it never scrolled). */
  scrollLowest: number;
  /** The page was scrolled down at focus and went to 0 afterwards. */
  wentToZero: boolean;
  /** When it first reached 0, in ms after the focus. */
  zeroAt: number | null;
  /** The entry just before that scroll to 0 (null if it went to 0 with nothing before it). */
  before: { t: number; kind: WatchKind; what: string; a: number; b: number } | null;
};

const r1 = (n: number) => Math.round(n * 10) / 10;

export function pushEntry(entries: WatchEntry[], e: WatchEntry): void {
  if (entries.length >= PAGE_WATCH_MAX_ENTRIES) return;
  entries.push({
    t: r1(e.t),
    kind: e.kind,
    what: LABEL_SHAPE.test(e.what) ? e.what : "other",
    a: r1(e.a),
    b: r1(e.b),
  });
}

/**
 * Build the summary from plain data. The first entry is the focus itself (its
 * `a` is the scroll position before anything moved).
 */
export function summarizeWatch(entries: WatchEntry[]): WatchSummary {
  const start = entries[0];
  const scrollBefore = start ? start.a : 0;
  let scrollLowest = scrollBefore;
  let zeroIndex = -1;
  entries.forEach((e, i) => {
    if (i === 0 || e.kind !== "scroll") return;
    if (e.a < scrollLowest) scrollLowest = e.a;
    if (zeroIndex < 0 && e.a === 0 && scrollBefore > 0) zeroIndex = i;
  });
  const prev = zeroIndex > 0 ? entries[zeroIndex - 1] : null;
  return {
    entries: entries.length,
    scrollBefore: r1(scrollBefore),
    scrollLowest: r1(scrollLowest),
    wentToZero: zeroIndex >= 0,
    zeroAt: zeroIndex >= 0 ? r1(entries[zeroIndex].t - (start?.t ?? 0)) : null,
    before: prev ? { ...prev } : null,
  };
}

// Tag, first data-* name and the MUI component from its class (e.g.
// "INPUT.MuiInputBase"). Never text from the page.
function label(el: Element): string {
  const h = el as HTMLElement;
  const data = Object.keys(h.dataset ?? {})[0];
  const mui = Array.from(el.classList ?? [])
    .find((c) => c.startsWith("Mui"))
    ?.replace(/-root$/, "");
  return [el.tagName, data, mui].filter(Boolean).join(".");
}

const isField = (t: EventTarget | null): t is Element =>
  t instanceof Element && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");

/**
 * Start watching. `content` returns the element whose size is followed (the
 * page's main content); `send` gets the entries and their summary when a
 * recording ends. Returns a function that stops the watch.
 */
export function startPageWatch(
  send: (entries: WatchEntry[], summary: WatchSummary) => void,
  content: () => Element | null = () => document.body,
  now: () => number = () => performance.now(),
): () => void {
  if (!PAGE_WATCH_ON) return () => {};
  let entries: WatchEntry[] | null = null;
  let began = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let height: number | null = null;
  const vv = window.visualViewport;

  const add = (kind: WatchKind, what: string, a: number, b = 0) => {
    if (entries) pushEntry(entries, { t: now() - began, kind, what, a, b });
  };
  const finish = () => {
    clearTimeout(timer);
    if (!entries) return;
    const done = entries;
    entries = null;
    send(done, summarizeWatch(done));
  };

  const onFocusIn = (e: FocusEvent) => {
    if (!isField(e.target)) return;
    if (!entries) {
      entries = [];
      began = now();
      timer = setTimeout(finish, PAGE_WATCH_MS);
    }
    add("focusin", label(e.target), window.scrollY);
  };
  const onFocusOut = (e: FocusEvent) => {
    if (isField(e.target)) add("focusout", label(e.target), window.scrollY);
  };
  const onScroll = () => add("scroll", "window", window.scrollY);
  const onResize = () => add("resize", "window", window.innerHeight);
  const onVvResize = () => add("vvresize", "visualViewport", vv?.height ?? 0, vv?.offsetTop ?? 0);
  const onVvScroll = () => add("vvscroll", "visualViewport", vv?.height ?? 0, vv?.offsetTop ?? 0);

  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onResize);
  vv?.addEventListener("resize", onVvResize);
  vv?.addEventListener("scroll", onVvScroll);

  const target = content();
  const sizes = new ResizeObserver((list) => {
    for (const e of list) {
      const h = e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height;
      const was = height;
      height = h;
      if (was === null || Math.abs(h - was) < 0.5) continue;
      add("content", label(e.target), was, h);
    }
  });
  if (target) sizes.observe(target);

  return () => {
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("focusout", onFocusOut);
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onResize);
    vv?.removeEventListener("resize", onVvResize);
    vv?.removeEventListener("scroll", onVvScroll);
    sizes.disconnect();
    finish();
  };
}
