// The glide that brings a sent message up to the top. Pure: no React, no DOM.
//
// On a pinned send the stop is the message's place right under the top bar,
// in content coordinates (the message's offset in the content minus the top
// room), so it doesn't move when the keyboard opens or closes. The page jumps
// to a start a fixed GLIDE_START_REM short of the stop (glideStart; the caller
// turns rem into px with the root font size), the same on phone and desktop.
// Each animation frame asks glideScrollTop where to be. If content above the
// message changes height, the caller moves start and stop together
// (glideShift). The glide takes GLIDE_DURATION_MS, eases in and out, never
// passes the stop and ends exactly on it.

import { ARRIVED_WITHIN } from './smoothScroll'

/*
 * ############################################################################
 * ##                                                                        ##
 * ##   THE BROWSER'S OWN SMOOTH SCROLL IS SWITCHED OFF ON PURPOSE (for now)  ##
 * ##                                                                        ##
 * ############################################################################
 *
 * USE_BROWSER_SMOOTH_SCROLL below is false. All of the code that lets the
 * browser animate the send slide (scrollTo with behavior "smooth") is still in
 * Chat.tsx, ready, tested, and DORMANT. With the switch off, the page moves the
 * chat itself on every animation frame, as it did before.
 *
 * WHY IT IS OFF
 *   The slide looked jittery on one phone (Chrome on iPhone). The first guess,
 *   that Chrome only gives pages 30 frames a second, was right on one test (an
 *   empty page ran at 33.3 ms a frame, Safari on the same phone at 16.6 ms) and
 *   wrong on others (several slide recordings ran at 16-17 ms a frame in
 *   Chrome). The frame rate on that phone is not steady. In the last side by
 *   side test (a plain page with an inner scrolling box like the chat's) the
 *   page-driven slide, the browser's slide in the box and the browser's slide on
 *   the whole page ALL looked smooth. So the browser's scroll was not shown to
 *   be needed, and it brings costs:
 *   - Chrome for iPhone sometimes IGNORES a smooth scroll on an inner box (the
 *     chat sat still, then jumped), so a backup was needed anyway;
 *   - a layout change can CANCEL it half way (the box growing when the message
 *     box empties clamps scrollTop), so a push-back and a stall check were
 *     needed too;
 *   - the page cannot choose its duration or curve (about 0.22 s for 192 px in
 *     desktop Chrome, against 0.35 s here).
 *   One path that always works is simpler than two.
 *
 * WHAT THE BROWSER'S SCROLL BUYS (the reason to switch it back on)
 *   It is not tied to the page's frames, so it keeps moving while the page is
 *   busy (redrawing the chat when the reply arrives, 50-100 ms on a phone) or
 *   when the phone gives the page only 30 frames a second. The page-driven slide
 *   stops for such a stall and then jumps to catch up. In the one recording
 *   where the browser's scroll ran the whole slide, it was perfectly even.
 *
 * WHAT IS ALREADY BUILT FOR IT (all dormant while this is false)
 *   - the smooth scrollTo request and a per-frame watcher that only reads;
 *   - a stall check: if the box stands still four frames short of the stop, the
 *     page cancels the request and takes over frame by frame ("slide-fallback"
 *     in the scroll recording);
 *   - a push-back: if the box is pushed away from the stop in one frame, it is
 *     put back at once ("pushed:" in the recording).
 *   The extra room under the chat during the slide (GLIDE_HEADROOM_REM), the
 *   gentler curve, the 350 ms duration and ignoring same-content updates in the
 *   session store are NOT part of this switch: they apply either way.
 *
 * BEFORE YOU SWITCH IT BACK ON
 *   Compare both on the phone (the side by side page) under the SAME
 *   conditions, send several messages including a long multi-line one, and read
 *   the scroll recording (SCROLL_TRACE_ON in scrollTrace.ts): look for
 *   "slide-fallback" and "pushed:" marks and for steps of 0 followed by a big
 *   step. Do not turn it on because it "should" be smoother: it was not shown
 *   to be.
 */
export const USE_BROWSER_SMOOTH_SCROLL = false

/**
 * How long the glide from the start point to the target takes, in ms. Was 500;
 * 350 reads as quicker. Only the page-driven glide uses it: where the browser
 * animates the scroll itself, the browser decides.
 */
export const GLIDE_DURATION_MS = 350

/**
 * How far short of the stop the glide starts, in rem (the caller converts to px).
 * This is the distance you see move. 10rem read as a jump with the browser's
 * smooth scroll (about 0.2 s); 20rem was long enough to see but made the
 * hitches near the end of the slide more noticeable. 12rem is the middle.
 */
export const GLIDE_START_REM = 12

/**
 * Extra room, in rem, given to the spacer when a glide starts. Sending empties
 * the message box a frame or two after the glide starts, which makes the chat
 * area taller (125px on a phone, seen in recordings). The browser then clamps
 * scrollTop because the spacer, sized for the shorter area, is too small, and
 * the chat drops that far from the target until the spacer is enlarged a frame
 * later. With this much extra room the clamp never happens. It is empty space
 * below the pinned message, and the spacer is worked out afresh on the next
 * resize, so it doesn't stay.
 */
export const GLIDE_HEADROOM_REM = 20

/** The spacer height to start a glide with: what it needs, plus the headroom. */
export function withGlideHeadroom(spacerPx: number, rootPx: number): number {
  return spacerPx + GLIDE_HEADROOM_REM * rootPx
}

/**
 * Where to jump before gliding: `leadPx` short of the target, on the side the
 * page is coming from, and never further from the target than the current
 * position (a short distance needs no jump).
 */
export function glideStart(current: number, target: number, leadPx: number): number {
  const lead = Math.max(leadPx, 0)
  if (target >= current) return Math.max(current, target - lead)
  return Math.min(current, target + lead)
}

/**
 * The start moved by the same amount the target moved, so a change in the
 * height of content above the message keeps the glide's distance the same.
 */
export function glideShift(start: number, oldTarget: number, newTarget: number): number {
  return start + (newTarget - oldTarget)
}

/**
 * Smoothstep (gentle start, fast middle, gentle end) mixed 60/40 with a
 * straight line. 0 → 0, 1 → 1. Two curves were worse on a phone, seen in
 * scroll recordings of 313px slides at 60 frames a second:
 * - ease-out cubic starts at full speed (38px in the first frame, from rest),
 *   which reads as a jump, and ends crawling (3, 2, 2, 0, 0, 4, 1 px a frame
 *   once rounded to whole pixels), which reads as skipped frames;
 * - plain smoothstep still crawls under 2px a frame at both ends.
 * The line keeps both ends moving: about 5px the first frame, 14px at the
 * fastest, 4px the last, and every frame in between moves.
 */
function easeInOut(t: number): number {
  return 0.6 * (t * t * (3 - 2 * t)) + 0.4 * t
}

/**
 * The scrollTop for this frame of a glide that began at `start` `elapsedMs`
 * ago, aiming at `target`. Stays between start and target (no overshoot), and
 * returns the target exactly once the duration is over or the remaining
 * distance is under ARRIVED_WITHIN.
 */
export function glideScrollTop(start: number, target: number, elapsedMs: number): number {
  if (elapsedMs >= GLIDE_DURATION_MS) return target
  const t = Math.max(elapsedMs, 0) / GLIDE_DURATION_MS
  const next = start + (target - start) * easeInOut(t)
  if (Math.abs(target - next) <= ARRIVED_WITHIN) return target
  const lo = Math.min(start, target)
  const hi = Math.max(start, target)
  return Math.min(Math.max(next, lo), hi)
}

/** True once the glide is over, so the frame loop can stop. */
export function glideDone(position: number, target: number, elapsedMs: number): boolean {
  return elapsedMs >= GLIDE_DURATION_MS || Math.abs(target - position) <= ARRIVED_WITHIN
}

// Browser-animated slide: the page asks for one smooth scroll to the stop and
// only reads the position. The start comes from glideStart; these two decide
// when it has arrived and when the stop moved far enough to ask again.

/** A stop that moved by more than this many px needs a new smooth scroll. */
export const STOP_MOVED_PX = 1

/** True once the position is within half a pixel of the stop. */
export function slideArrived(position: number, stop: number): boolean {
  return Math.abs(stop - position) <= 0.5
}

/** True when the stop moved by more than STOP_MOVED_PX since the last request. */
export function stopMoved(requestedStop: number, currentStop: number): boolean {
  return Math.abs(currentStop - requestedStop) > STOP_MOVED_PX
}
