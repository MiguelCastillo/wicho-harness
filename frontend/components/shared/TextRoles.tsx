import { Fragment, type ReactNode } from "react";
import { Typography } from "@mui/material";

// The one way to draw the text roles (frontend/lib/theme.ts): a card's main
// line, its details, and code. Callers pass content and nothing else, never a
// size, font or color; the role decides all three. Layout (margins, flex) goes
// on a wrapper around these, not on them.

// Long text in a role wraps instead of overflowing its card: at spaces first,
// and inside a long word (a hash, an id) only when nothing else fits.
const WRAP = { overflowWrap: "anywhere" } as const;

// One line, cut with an ellipsis, for rows that must stay one line tall. The
// break points code puts after a path's slashes are hidden here: browsers break
// at a <wbr> even under nowrap, which made a "one line" path wrap.
const ONE_LINE = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", "& wbr": { display: "none" } } as const;

// A path breaks after a slash before it breaks inside a name: a plain string
// gets a break opportunity after each "/". Anything else is drawn as given.
export function breakAfterSlashes(content: ReactNode): ReactNode {
  if (typeof content !== "string" || !content.includes("/")) return content;
  const parts = content.split(/(?<=\/)/);
  return parts.map((part, i) => (
    <Fragment key={i}>
      {part}
      {i < parts.length - 1 && part.endsWith("/") ? <wbr /> : null}
    </Fragment>
  ));
}

type LineProps = {
  children: ReactNode;
  // Keep to one line and cut with an ellipsis, instead of wrapping.
  oneLine?: boolean;
};

// A card's main line: what the card is about.
export function CardMainLine({ children, oneLine }: LineProps) {
  return (
    <Typography variant="cardMain" sx={oneLine ? ONE_LINE : WRAP}>
      {children}
    </Typography>
  );
}

// A card's details and metadata: smaller and grey.
export function CardDetail({ children, oneLine }: LineProps) {
  return (
    <Typography variant="cardDetail" sx={oneLine ? ONE_LINE : WRAP}>
      {children}
    </Typography>
  );
}

// Code inside other text (a command, path or id in a main line or detail):
// sized from the text around it, in its color and weight.
export function Code({ children }: { children: ReactNode }) {
  return (
    <Typography variant="code" sx={WRAP}>
      {breakAfterSlashes(children)}
    </Typography>
  );
}

// Code on its own lines (a long command, a path, output): keeps its line
// breaks and spaces, wraps long lines inside the card instead of scrolling
// sideways, and breaks paths after a slash. Sized like code in a main line.
export function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <Typography variant="cardMain" component="div">
      <Typography variant="code" component="pre" sx={{ display: "block", whiteSpace: "pre-wrap", ...WRAP }}>
        {breakAfterSlashes(children)}
      </Typography>
    </Typography>
  );
}
