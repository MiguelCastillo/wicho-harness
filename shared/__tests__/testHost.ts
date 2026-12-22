// A host for tests (see shared/harness/host.ts): the same calls the server's
// host makes, each looked up when it is used, so a test that replaces one of
// api.ts's functions with vi.mock replaces it here too.

import { connection } from "../connections/index.ts";
import { getCapabilities, listModels, runCheckCommand, runTool, streamChat } from "../api.ts";
import type { Host } from "../harness/index.ts";
import { newId } from "../lib/uuid.ts";
import { withFrozenPersona } from "../state/persona.ts";
import { nestedSessionFrom } from "../state/sessionTree.ts";

export const testHost: Host = {
  streamChat: (req, onDelta, signal) => streamChat(req, onDelta, signal),
  clearsToolResultsHere: (kind) => connection(kind).clearsToolResultsHere,
  runTool: (call, context, signal) => runTool(call, context, signal),
  runCheckCommand: (workingDir, attachments, folder) => runCheckCommand(workingDir, attachments, folder),
  listModels: (connectorId, kind) => listModels(connectorId, kind),
  capabilities: (connectorId, model, kind) => getCapabilities(connectorId, model, kind),
  newId: () => newId(),
  nestedSessionFrom: (parent, id) => nestedSessionFrom(parent, id),
  withFrozenPersona: (session, name) => withFrozenPersona(session, name),
};
