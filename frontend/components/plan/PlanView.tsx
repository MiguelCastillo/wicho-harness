// PlanView: the plan as a checklist. Steps can be edited, removed and rerun
// while the plan isn't running, and a disputed or failed step accepted as done.
// A step that has run can be opened to see its turns (the "Do step" message,
// the reply, its tool calls), which the chat itself doesn't show; `details`
// draws them, or returns null for a step with none. Each step is drawn by
// PlanStepRow.

import { type ReactNode, useRef, useState } from "react";
import {
  Box,
  LinearProgress,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import WorktreeLines from "../work/WorktreeLines";
import type { PlanProposalNote, PlanStep } from "../../../shared/types/index";
import { stepLine } from "../../../shared/harness/index";
import MarkdownRenderer from "../chat/MarkdownRenderer";
import { PanelAction } from "../shared/Panel";
import { PlanStepRow, STEP_GAP, markStepDone, rerunStep, type StepEdit } from "./PlanStepRow";
import { ContextToggle } from "./ContextToggle";
import type { Action } from "../../state/actions";

// The height of a row with one small button (30.75px), kept free while the plan
// can still run, with or without buttons in it.
const ACTION_ROW_HEIGHT = "1.9375rem";

export function PlanView({
  steps,
  summary,
  context,
  running,
  onRun,
  onChange,
  details,
  since,
  counter,
  proposal,
  proposalNote,
  onProposal,
  formatTime,
  onCancel,
  onClone,
  prompt,
  onPause,
  result,
  where,
  footer,
  allowed,
}: {
  steps: PlanStep[];
  // One short sentence the model wrote on what this plan does; shown at the top.
  summary?: string | null;
  // Context the model wrote for this plan, describing what the steps need
  // from the conversation. Shown collapsed by default.
  context?: string | null;
  // An older finished plan passes none of running, onRun, onChange and
  // onCancel. Any finished plan is read-only (see `readOnly`).
  running?: boolean;
  onRun?: () => void;
  onChange?: (steps: PlanStep[]) => void;
  details: (stepId: string) => ReactNode[] | null;
  // While the plan runs: when the run started, for the elapsed counter.
  since?: number | null;
  // Draws that counter; passed in so the plan shares chat's.
  counter?: (since: number) => ReactNode;
  // A change the model suggested (see Chat.tsx), and the user's answer to it.
  // It is always drawn (also while the plan runs, when it changes nothing);
  // its buttons only when the server lists "answerProposal" and `onProposal` is here.
  proposal?: PlanStep[] | null;
  // The model's reason for it and the step that made it.
  proposalNote?: PlanProposalNote | null;
  onProposal?: (accept: boolean) => void;
  // Formats a step's time like chat's reply times; passed in, like `counter`.
  formatTime: (ms: number) => string;
  // Asks to cancel the plan: chat confirms, stops a run, and removes it.
  onCancel?: () => void;
  // Starts a new plan with a finished plan's steps; absent when it can't
  // (see Chat.tsx). A finished plan never runs again, so this is how to redo it.
  onClone?: () => void;
  // A question for the user from the running step (approve a change, allow a
  // folder), shown under that step: at the bottom of the chat, it meant
  // scrolling between it and the plan's progress.
  prompt?: ReactNode;
  // Pause, while the plan runs: ends the run at once, even mid-step. The plan
  // stays, the step in flight goes back to pending, and Continue picks it up.
  onPause?: () => void;
  // The plan's result: the model's last words once every step is done. Shown
  // under the checkmarks, open, as text you can select and copy; it ends with
  // the follow-up (see LAST_STEP_NOTE in agent/plan.ts).
  result?: string | null;
  // Where the work lives (worktreeLines), under the result; room for a merge button later.
  where?: string[];
  // Shown at the very bottom of the card, under the buttons: the note that
  // another server is running the plan, with its Take over button.
  footer?: ReactNode;
  // The actions the card may offer (the server's list, see frontend/state/actions.ts). Only a listed one
  // is drawn, and only if its handler is here too. Without a list, none are.
  allowed?: ReadonlySet<Action>;
}) {
  // Once every step is done, nothing in the plan runs again: no rerun, edit
  // or cancel. Redoing work is a new plan, from a new message.
  const readOnly = !onChange || steps.every((s) => s.status === "done");
  const [editing, setEditing] = useState<StepEdit | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const done = steps.filter((s) => s.status === "done").length;
  // A disputed step waits for the user, so Run would only stop on it again.
  // A waiting step (a question for the user) reruns without an answer on
  // Continue; "Answer and continue" on the step passes one.
  // (The rule for which buttons are allowed is the server's list; the label of
  // the first says Continue for a plan that was stopped or interrupted by a
  // restart, which is back to pending with a note saying so.)
  const can = (a: Action) => !!allowed?.has(a);
  // Which buttons the bottom row shows: only what is allowed.
  const showRun = (can("run") || can("continue")) && !!onRun;
  const showPause = can("pause") && !!onPause;
  const showClone = can("clone") && !!onClone;
  const showDiscard = can("discard") && !!onCancel;
  // The next open step is the first one not done. The server lists markStepDone
  // and rerunStep only when it is one the check got wrong; the page only
  // says which step the buttons name, and what each one changes.
  const nextIndex = steps.findIndex((s) => s.status !== "done");
  const next = steps[nextIndex];
  const showMarkDone = can("markStepDone") && !!onChange && !!next;
  const showRerun = can("rerunStep") && !!onChange && !!next;
  // Only a disputed step has two sides to explain; a failed one just says so.
  const showDisagree = (showMarkDone || showRerun) && next?.status === "disputed";
  // A plan that can still run keeps the row's room, so buttons coming and going
  // don't make the card jump.
  // Once the row has been drawn it keeps its room too, even for a finished
  // plan whose only button (Clone) goes away while a reply runs: otherwise
  // every finished card above a sent message shrinks as the reply starts and
  // the message jumps. The row stays empty; no button is drawn that isn't allowed.
  const anyButton = showRun || showMarkDone || showRerun || showPause || showClone || showDiscard;
  const rowDrawn = useRef(false);
  if (anyButton) rowDrawn.current = true;
  const keepRow = !steps.every((s) => s.status === "done") || rowDrawn.current;

  const save = () => {
    if (!editing) return;
    const text = editing.text.trim();
    const summary = editing.summary.trim();
    // Without text there is nothing to run, so the edit is dropped. An empty
    // summary is allowed: the step then shows the start of its text.
    if (text) {
      onChange?.(
        steps.map((s, j) =>
          j === editing.i
            ? {
                id: s.id,
                text,
                ...(summary ? { summary } : {}),
                status: "pending",
              }
            : s,
        ),
      );
    }
    setEditing(null);
  };

  return (
    // One column, so every part (summary, header, steps, buttons, result,
    // proposal) sits the same distance from the next.
    <Paper variant="outlined" sx={{ px: 2, py: 1.5 }}>
      <Stack spacing={1.5}>
        {summary && (
          <Typography variant="body1" color="text.secondary">
            {summary}
          </Typography>
        )}
        {context && <ContextToggle text={context} />}
        <Box>
          <Stack direction="row" sx={{ alignItems: "center", mb: 0.75 }}>
            <Typography
              variant="subtitle1"
              component="h3"
              sx={{ flexGrow: 1, fontWeight: 700 }}
            >
              Plan · {done} of {steps.length} done
              {/* The steps' times added up; with one timed step it would repeat that step's time. */}
              {steps.filter((s) => s.ms != null).length > 1 &&
                ` · ${formatTime(steps.reduce((sum, s) => sum + (s.ms ?? 0), 0))}`}
            </Typography>
            {since != null && counter && <Box>{counter(since)}</Box>}
          </Stack>
          <LinearProgress
            variant="determinate"
            value={steps.length ? (done / steps.length) * 100 : 0}
            aria-label="Plan progress"
            sx={{ height: "0.375rem", borderRadius: 1 }}
          />
        </Box>
        <Stack spacing={STEP_GAP}>
          {steps.map((s, i) => (
            <PlanStepRow
              key={s.id}
              step={s}
              index={i}
              steps={steps}
              running={running}
              readOnly={readOnly}
              editing={editing}
              onEditing={setEditing}
              onSave={save}
              open={open.has(s.id)}
              onToggle={() => toggle(s.id)}
              onChange={onChange}
              onRun={onRun}
              details={details}
              prompt={prompt}
              formatTime={formatTime}
            />
          ))}
        </Stack>
        {/* The plan's actions are buttons at the bottom, as in the approval
          prompts: the main one filled (Run), the rest outlined (Pause, Clone,
          Discard). Removing the plan is for a plan that isn't running: pause it first. */}
        {showDisagree && (
          <Typography variant="body1">
            The check and the model disagree about step {nextIndex + 1}. Your call.
          </Typography>
        )}
        {(keepRow || anyButton) && (
          <Stack data-plan-actions direction="row" spacing={1} sx={keepRow ? { minHeight: ACTION_ROW_HEIGHT } : undefined}>
            {showRun && (
              <PanelAction
                label={can("continue") ? "Continue" : "Run"}
                variant="contained"
                color="primary"
                onClick={onRun}
              />
            )}
            {showMarkDone && (
              <PanelAction
                label={`Mark step ${nextIndex + 1} done`}
                variant={next?.status === "disputed" ? "contained" : "outlined"}
                color={next?.status === "disputed" ? "primary" : "inherit"}
                title="The check is wrong: accept this step as done"
                onClick={() => onChange?.(markStepDone(steps, nextIndex))}
              />
            )}
            {showRerun && (
              <PanelAction
                label={`Rerun step ${nextIndex + 1}`}
                variant="outlined"
                color="inherit"
                title="Run this step again"
                onClick={() => onChange?.(rerunStep(steps, nextIndex))}
              />
            )}
            {showPause && (
              <PanelAction
                label="Pause"
                variant="outlined"
                color="inherit"
                title="Pause: ends the run now and keeps the plan"
                onClick={onPause}
              />
            )}
            {showClone && (
              <PanelAction
                label="Clone"
                variant="outlined"
                color="inherit"
                title="Clone: a new plan with the same steps"
                onClick={onClone}
              />
            )}
            {showDiscard && (
              <PanelAction
                label="Discard"
                variant="outlined"
                color="inherit"
                onClick={onCancel}
              />
            )}
          </Stack>
        )}
        {result && steps.every((s) => s.status === "done") && (
          <Box
            sx={{
              pt: 1.5,
              borderTop: 1,
              borderColor: "divider",
              userSelect: "text",
            }}
          >
            <Typography
              variant="subtitle1"
              component="h3"
              sx={{ fontWeight: 700, mb: 0.75 }}
            >
              Result
            </Typography>
            <MarkdownRenderer content={result} />
            <Box sx={{ mx: -1, mt: 0.5 }}>
              <WorktreeLines lines={where ?? []} />
            </Box>
          </Box>
        )}
        {proposal && proposal.length > 0 && (
          <ProposalView
            steps={steps}
            proposal={proposal}
            note={proposalNote}
            running={!!running}
            onAnswer={can("answerProposal") ? onProposal : undefined}
          />
        )}
        {footer}
      </Stack>
    </Paper>
  );
}

// A suggested plan change as a diff of steps (by text, shown by summary): removed steps struck out,
// new ones marked. Kept steps keep their status when it's accepted.
function ProposalView({
  steps,
  proposal,
  note,
  running,
  onAnswer,
}: {
  steps: PlanStep[];
  proposal: PlanStep[];
  note?: PlanProposalNote | null;
  running: boolean;
  // Absent unless the server lists the action: then no buttons are drawn.
  onAnswer?: (accept: boolean) => void;
}) {
  const kept = new Set(proposal.map((s) => s.text));
  const old = new Set(steps.map((s) => s.text));
  const removed = steps.filter((s) => !kept.has(s.text));
  const from = note?.stepId ? steps.find((s) => s.id === note.stepId) : undefined;
  return (
    <Box sx={{ pt: 1.5, borderTop: 1, borderColor: "divider" }}>
      <Typography variant="body1" sx={{ mb: 0.5, fontWeight: 500 }}>
        Llama suggests a change to the plan
        {from && ` (while doing: ${stepLine(from)})`}
      </Typography>
      {note?.reason && (
        <Typography variant="body1" color="text.secondary" sx={{ mb: 0.5, whiteSpace: "pre-wrap" }}>
          Why: {note.reason}
        </Typography>
      )}
      {running && (
        <Typography variant="body1" sx={{ mb: 0.5 }}>
          The running plan is unchanged. You can decide after pausing it or when the run ends.
        </Typography>
      )}
      <Stack spacing={0.25} sx={{ mb: 1 }}>
        {proposal.map((s, i) => (
          <Typography
            key={s.id}
            variant="body1"
            color={old.has(s.text) ? "text.secondary" : "success.main"}
          >
            {old.has(s.text) ? " " : "+"} {i + 1}. {stepLine(s)}
          </Typography>
        ))}
        {removed.map((s) => (
          <Typography
            key={s.id}
            variant="body1"
            color="error.main"
            sx={{ textDecoration: "line-through" }}
          >
            − {stepLine(s)}
          </Typography>
        ))}
      </Stack>
      {onAnswer && (
        <Stack direction="row" spacing={1} sx={{ justifyContent: "flex-end" }}>
          <PanelAction label="Keep the plan" variant="outlined" color="inherit" onClick={() => onAnswer(false)} />
          <PanelAction label="Use this plan" variant="contained" color="primary" onClick={() => onAnswer(true)} />
        </Stack>
      )}
    </Box>
  );
}
