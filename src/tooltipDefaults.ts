// One place for how every tooltip in the app opens.
//
// On a phone, a tap can send a pretend hover to a button that appears under the
// finger (Send turning into the mic or Stop), and a long press opens tooltips
// too. Both made tooltips pop up after a tap, unpredictably. So tooltips never
// use the long-press listener, and open from hover only on a device that can
// really hover. Keyboard focus still opens them.

// True when the main input can hover (a mouse or trackpad). Without
// matchMedia (tests, old browsers) we assume it can, so mouse users lose nothing.
export function canHover(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(hover: hover)").matches;
}

export function tooltipDefaultProps() {
  return { disableTouchListener: true, disableHoverListener: !canHover() };
}
