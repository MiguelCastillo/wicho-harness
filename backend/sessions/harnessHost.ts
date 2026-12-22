// The host the server gives the harness (see shared/harness/host.ts): the
// calls the harness can't make itself. Each member calls through the module
// at the moment it is used, so a test that replaces one of those calls
// replaces it here too.

import { connection } from "../../shared/connections/index.ts";
import { getCapabilities, listModels, runCheckCommand, runTool, streamChat, thinkingSentBack } from "../../shared/api.ts";
import type { Host } from "../../shared/harness/index.ts";
import { newId } from "../../shared/lib/uuid.ts";
import { withFrozenPersona } from "../../shared/state/persona.ts";
import { nestedSessionFrom } from "../../shared/state/sessionTree.ts";
import { compactInstruction } from "../prompt/compactInstruction.ts";
import { handoffInstruction } from "../prompt/handoffInstruction.ts";
import { planStepsInstruction } from "../prompt/planStepsInstruction.ts";
import { forget as forgetReads } from "../tools/reads.ts";
import { listJobs } from "../work/jobs.ts";

export const serverHost: Host = {
  streamChat: (req, onDelta, signal) => streamChat(req, onDelta, signal),
  clearsToolResultsHere: (kind) => connection(kind).clearsToolResultsHere,
  thinkingBack: (connectorId, model, kind, purpose) => thinkingSentBack(connectorId, model, kind, purpose),
  compactInstruction: () => compactInstruction(),
  handoffInstruction: () => handoffInstruction(),
  planStepsInstruction: () => planStepsInstruction(),
  forgetReads: (sessionId) => forgetReads(sessionId),
  // Listing a chat's jobs marks the lost ones (work/jobs.ts).
  settleJobs: async (sessionId) => void (await listJobs(sessionId)),
  runTool: (call, context, signal) => runTool(call, context, signal),
  runCheckCommand: (workingDir, attachments, folder) => runCheckCommand(workingDir, attachments, folder),
  listModels: (connectorId, kind) => listModels(connectorId, kind),
  capabilities: (connectorId, model, kind) => getCapabilities(connectorId, model, kind),
  newId: () => newId(),
  nestedSessionFrom: (parent, id) => nestedSessionFrom(parent, id),
  withFrozenPersona: (session, name) => withFrozenPersona(session, name),
};
