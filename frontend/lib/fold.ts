// Where a step's thinking is folded, and the one row that shows it. The chat
// folds a long message of yours at the same height, so the two numbers live
// together: the cap is the same look in both places.

// How tall a folded piece of text may be before it scrolls inside its own box:
// about five lines of the page's text (body1 is 1.5rem a line).
export const FOLD_AT = "7.5rem";