// restart_wicho: restarts the wicho this chat runs on, through its restart
// manager (backend/manager/http.ts), instead of a bare curl to it. The manager
// refuses a restart without the secret it gave the app at start
// (backend/platform/restartSecret.ts), and only this tool sends it.
//
//  - The user approves each restart: restarting is their call (AGENTS.md).
//  - A plan step can't restart: a restart belongs to the chat, and the step's
//    own reply would be held up by it.
//  - A restart the manager accepted ends the reply (endsReply): the manager
//    waits for running replies to end, so going on would only hold it up.
//
// Context: its definition counts in the tools bucket like every tool's, and
// its result in the conversation bucket like every tool result; it adds no
// other text to a request.

import path from "node:path";
import { fileURLToPath } from "node:url";
// reasonOf is a plain function, so a second copy of toolkit.ts is harmless here.
import { type ToolSpec, reasonOf } from "../../backend/tools/toolkit.ts";
import type { ToolKit } from "../../backend/tools/toolSources.ts";
import { auditedFetch } from "../../backend/io/fetch.ts";
import { RESTART_SECRET_HEADER } from "../../backend/manager/http.ts";
import { restartManagerPort, restartSecret } from "../../backend/platform/restartSecret.ts";

export const RESTART_TOOL = "restart_wicho";

// How long to wait for the manager to answer; it answers at once.
const ANSWER_MS = 5000;

// wicho's own folder, shown with the approval as where the restart happens.
const installDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const restartUrl = (port: number) => `http://127.0.0.1:${port}/restart`;

const errorCode = (e: any): string => {
  const code = e?.cause?.code ?? e?.cause?.errors?.find?.((x: any) => x?.code)?.code ?? e?.code ?? e?.name;
  return typeof code === "string" ? code : "error";
};

export function restartTool(kit: ToolKit): ToolSpec {
  return {
    name: RESTART_TOOL,
    group: "terminal",
    label: "Restart wicho",
    summary: "Restart the wicho this chat runs on, after you approve it, through its restart manager.",
    definition: {
      type: "function",
      function: {
        name: RESTART_TOOL,
        description:
          "Restart the wicho server this chat runs on, so a change to its server code takes effect. The user approves it " +
          "first. Use this, never a curl to the restart manager, which refuses calls without this tool's secret. The " +
          "restart waits for running replies to end, so your reply ends right after a restart is accepted: say what " +
          "you were doing before you call it. Not available in a plan step.",
        parameters: {
          type: "object",
          properties: {
            reason: {
              type: "string",
              description: "One plain sentence on why a restart is needed, in terms of what the user asked for.",
            },
          },
          required: ["reason"],
        },
      },
    },
    effect: "change",
    endsReply: true,
    audit: () => ({ host: `127.0.0.1:${restartManagerPort() ?? "none"}`, path: "/restart" }),
    run: async (ctx, args) => {
      if (await kit.planRunning(ctx.chatId)) {
        return (
          "Error: a restart belongs to the chat, not a plan step. Finish the step without it and say in your reply " +
          "that wicho needs a restart; the user can ask for one in the chat."
        );
      }
      const secret = restartSecret();
      const port = restartManagerPort();
      if (!secret || port === undefined) {
        return (
          "Error: this wicho wasn't started by the restart manager (`npm run prod`), so it can't be restarted from " +
          "here. Tell the user a restart is needed and that they restart it themselves."
        );
      }
      const reason = reasonOf(args);
      kit.requireApproval(ctx, {
        type: "command",
        command: `Restart wicho (POST ${restartUrl(port)})`,
        cwd: installDir,
        ...(reason ? { reason } : {}),
      });
      let res: Response;
      try {
        res = await auditedFetch(
          restartUrl(port),
          { method: "POST", headers: { [RESTART_SECRET_HEADER]: secret }, signal: AbortSignal.timeout(ANSWER_MS) },
          { why: "manager.restart" },
        );
      } catch (e) {
        return (
          `Error: the restart manager on 127.0.0.1:${port} didn't answer (${errorCode(e)}). It may not be running. ` +
          "Tell the user wicho needs a restart and that they restart it themselves."
        );
      }
      const body: any = await res.json().catch(() => ({}));
      if (res.status === 202) {
        const inSeconds = typeof body?.inSeconds === "number" ? body.inSeconds : null;
        return (
          `wicho is restarting: the restart manager accepted it${inSeconds !== null ? ` and starts in ${inSeconds} s` : ""}, ` +
          "once the replies still running have ended. This reply ends now; the chat reconnects by itself when wicho is back."
        );
      }
      if (res.status === 409) {
        return "Error: a restart is already under way. Don't ask for another; it happens once the running replies end.";
      }
      if (res.status === 403) {
        return (
          "Error: the restart manager refused this server's restart secret (it may have been started again since " +
          "this server started). Tell the user wicho needs a restart and that they restart it themselves."
        );
      }
      const said = typeof body?.error === "string" ? `: ${body.error}` : "";
      return `Error: the restart manager answered ${res.status}${said}. Tell the user wicho needs a restart and that they restart it themselves.`;
    },
  };
}
