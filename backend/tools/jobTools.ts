// start_job, read_job and stop_job: the model's way to run a long command (a
// test suite, a batch of replays) in the background instead of waiting on
// run_command's time limit. The jobs themselves are kept by work/jobs.ts.
//
// start_job asks for approval like run_command, in the same folders, with the
// approval marked `background`. read_job and stop_job ask nothing: they only
// reach the chat's own jobs, which the user already approved.

import { jobStatusText } from "../../shared/harness/index.ts";
import { jobSettings, readJob, startJob, stopJob } from "../work/jobs.ts";
import { TIMEOUT_MS, workingDir } from "./terminal.ts";
import { type ToolContext, ToolError, type ToolSpec, fn, note, reasonOf, requireApproval, textFact } from "./toolkit.ts";

// The session a call's jobs belong to. A call made under a suffixed id (a
// step's check runs under "<session>:check") uses the session's jobs.
const sessionOf = (ctx: ToolContext): string => ctx.chatId.split(":")[0];

const jobIdOf = (args: any): string => String(args?.id ?? "").trim();

// start_job's when-done note, trimmed, with its lines joined into one; empty
// when none was given. Refused, before anything is asked or started, when it
// is longer than the whenDoneChars job setting.
function whenDoneOf(args: any): string {
  const text = String(args?.when_done ?? "").replace(/\s+/g, " ").trim();
  const max = jobSettings().whenDoneChars;
  if (text.length > max) {
    throw new ToolError(`when_done is ${text.length} characters; keep it to ${max} or fewer, one short sentence`);
  }
  return text;
}

const idParam = { type: "string", description: "The job's id, as start_job returned it." };

const startJobTool: ToolSpec = {
  name: "start_job",
  group: "terminal",
  effect: "change",
  label: "Start background jobs",
  summary: "Start a long command in the background after you approve it, so the chat can go on meanwhile.",
  definition: fn(
    "start_job",
    "Start a shell command in the background on the user's computer. Use it instead of run_command for " +
      `anything that may take over ${TIMEOUT_MS / 60000} minutes (a test suite, a batch of replays). The user ` +
      "approves it like run_command; it then returns the job's id at once while the command keeps running. " +
      "While it runs, go on with steps that don't need its result, or end your reply and say what is running " +
      "(a plan step gets no next message, so read its result before you finish the step); " +
      "don't poll it with read_job or sleep commands. Call read_job once you need its result, and stop_job when " +
      "you no longer need it. If you want something done once the job ends (a rebuild, a worktree cleanup), " +
      "pass when_done: when the job ends the server then starts a short reply in this chat by itself, and that " +
      "reply does the work. A job a plan step started never wakes the chat; a step reads its job before it " +
      "finishes. Without a note, you only run again when the user sends a message, never when the job ends: " +
      "don't promise to do anything \"when it finishes\". If work is left for after the job, say what it is " +
      "and that you will do it on the user's next message. Once a job ends, the chat update on the user's next " +
      "message says how, with its last output lines. " +
      `A chat may have ${jobSettings().maxRunning} jobs running at once.`,
    {
      type: "object",
      properties: {
        command: { type: "string", description: "The command, as you'd type it in a terminal." },
        cwd: {
          type: "string",
          description: "Folder to run in, absolute or relative to the working directory. Defaults to the working directory.",
        },
        reason: {
          type: "string",
          description:
            "One plain sentence on why this is needed, in terms of what the user asked for. Don't repeat the command.",
        },
        when_done: {
          type: "string",
          description:
            "Optional. What is left to do once the job ends (a rebuild, a worktree cleanup), as one short plain " +
            `sentence, at most ${jobSettings().whenDoneChars} characters. When the job ends, the server starts a ` +
            "short reply in this chat to do it (never for a job a plan step started). read_job shows it.",
        },
      },
      required: ["command"],
    },
  ),
  async run(ctx, args) {
    const command = String(args.command ?? "").trim();
    if (!command) throw new ToolError("command is required");
    const whenDone = whenDoneOf(args);
    const cwd = await workingDir(ctx, args.cwd);
    const reason = reasonOf(args);
    requireApproval(ctx, { type: "command", command, cwd, ...(reason ? { reason } : {}), background: true });
    const job = await startJob(sessionOf(ctx), command, cwd, whenDone ? { whenDone } : {});
    note(ctx, { job: job.id });
    return (
      `Started job ${job.id}: $ ${command} (in ${cwd}). It runs in the background. ` +
      "Go on with other work; call read_job when you need its output, not over and over to wait."
    );
  },
  audit: (args) => ({ command: textFact(args.command, 1000), cwd: textFact(args.cwd) }),
};

const readJobTool: ToolSpec = {
  name: "read_job",
  group: "terminal",
  // Reading moves where the next read starts, which is kept in memory only.
  effect: "none",
  label: "Read background jobs",
  summary: "Read a background job's status and the output it printed since the last read.",
  definition: fn(
    "read_job",
    "Return a background job's status (running, orphaned, ended with its exit code, stopped or lost) and the output it " +
      `printed since the last read_job, at most ${jobSettings().readBytes} bytes; the rest comes with the next ` +
      "call. Only this chat's jobs. Call it when you need the result; don't call it repeatedly to wait for a " +
      "job: do other work in between, or end your reply and let the chat update on the user's next message " +
      "report the end.",
    { type: "object", properties: { id: idParam }, required: ["id"] },
  ),
  async run(ctx, args) {
    const { job, output, more, orphaned } = await readJob(sessionOf(ctx), jobIdOf(args));
    note(ctx, { status: job.status, bytes: Buffer.byteLength(output), more, ...(orphaned ? { orphaned } : {}) });
    return [
      `Job ${job.id} ($ ${job.command}): ${jobStatusText(job, orphaned)}`,
      ...(job.whenDone ? [`When done: ${job.whenDone}`] : []),
      output.trimEnd() || "(no new output)",
      ...(more ? [`[${more} more bytes of output; call read_job again for them]`] : []),
    ].join("\n");
  },
  audit: (args) => ({ job: textFact(args.id) }),
};

const stopJobTool: ToolSpec = {
  name: "stop_job",
  group: "terminal",
  effect: "change",
  label: "Stop background jobs",
  summary: "Stop a background job this chat started, and everything it started.",
  definition: fn(
    "stop_job",
    "Stop a background job of this chat and everything it started: it is asked to end, then forced after a " +
      "few seconds. Returns how it ended. A job that already ended is left as it is. Stop a job once its " +
      "result is no longer needed (the task changed, or a failure already settles it), so it frees its slot.",
    { type: "object", properties: { id: idParam }, required: ["id"] },
  ),
  async run(ctx, args) {
    const job = await stopJob(sessionOf(ctx), jobIdOf(args));
    note(ctx, { status: job.status });
    return `Job ${job.id} ($ ${job.command}): ${jobStatusText(job)}`;
  },
  audit: (args) => ({ job: textFact(args.id) }),
};

export const JOB_TOOLS = [startJobTool, readJobTool, stopJobTool];
