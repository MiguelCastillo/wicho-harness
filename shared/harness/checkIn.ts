// The check-in: what the turn loop asks the model when the progress watch says
// it is time (ProgressWatch.checkInDue). A model in a loop (add a print,
// re-run one test, repeat) can usually find its own mistake once something
// outside asks, but its account of what it did is not reliable, so the message
// quotes only facts the watch recorded (the digest), never the model's own
// claims. Sent as a user message (conversation bucket), like the verification
// correction. A check-in is feedback, never a stop: the answer is free text,
// nothing in it is parsed, and the work goes on after it. The one claim of the
// model's it quotes is its own answer at the last check-in about the same
// signal, to ask whether that happened. When it is asked and
// what follows is up to the turn loop (agent.ts); this file only words it.

import type { CheckInDigest, DueSignal } from "./progress.ts";

// The user message after a text-only check-in answer, so the reply can go on
// (a request must not end with the model's own message). Marked as a check-in.
export const CHECKIN_RESUME = "Check-in answered. Go on with the work; the tools run again.";

// The result a tool call gets in the round that answers a check-in: nothing
// runs until the check-in is answered. The tools stay in the request (the
// llama.cpp prompt cache keeps matching); only the calls are refused.
export const CHECKIN_REFUSAL =
  "Answer the check-in first: no tools run in the round that answers it. Write the short answer as text; the tools work again after that.";

const times = (n: number) => `${n} ${n === 1 ? "time" : "times"}`;

// The model's earlier answer, on one line and cut short, for a quote.
const QUOTE_CHARS = 300;
const quote = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > QUOTE_CHARS ? `${one.slice(0, QUOTE_CHARS)}…` : one;
};

// One signal at its check-in level: its fact with the count and what was
// involved, its own request, and the last answer about it with the question
// whether that happened.
const dueLines = (s: DueSignal) => [
  `- ${s.fact}: ${times(s.hits)} (${s.involved.join(", ")}). ${s.request}`,
  ...(s.previous ? [`  At the last check-in about this you wrote: "${quote(s.previous)}" Did that happen? Say so in one line.`] : []),
];

// The plain-words check-in message: the recorded facts as short lines, the
// signals that made it due with their requests, then what the answer should hold.
export function checkInPrompt(d: CheckInDigest): string {
  const edits = Object.entries(d.edits)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([path, n]) => `${path || "(no path)"} (${times(n)})`);
  const facts = [
    `- Rounds: ${d.rounds}`,
    `- Files edited: ${edits.length ? edits.join(", ") : "none"}`,
    `- Commands run: ${d.commands}, with ${d.distinctOutputs} different ${d.distinctOutputs === 1 ? "output" : "outputs"}`,
    `- Calls that failed (an Error: result or a non-zero exit code): ${d.failed}`,
    `- Files read again with nothing written to them since: ${d.rereads}`,
    // The app's misses: said only when there are some.
    ...(d.misses?.length
      ? [`- Asked again because the earlier result was missing or cut off (the app's miss, not counted): ${d.misses.map((m) => m.subject).join(", ")}`]
      : []),
  ];
  const due = d.due.flatMap(dueLines);
  return (
    "Check-in: stop and take stock before going on. Since the last check-in, the app recorded:\n" +
    facts.join("\n") +
    (due.length ? `\n\nWhat made this check-in due:\n${due.join("\n")}` : "") +
    "\n\nAnswer in text only; tool calls in this answer are refused. In a few short lines: your current guess at the cause; " +
    "what your last attempts actually showed; whether the step's own assumption or a test could be wrong; and what you will do next. " +
    "Then the work goes on."
  );
}
