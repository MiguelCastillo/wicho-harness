// StepPromptRow: the message sent to the model at the start of a plan step,
// drawn as the same closed "Context" row the plan card uses. It holds the
// whole message; what was sent with it unseen (chat update, note) is added
// below it, so nothing the old bubble could show is lost.

import type { ChatMessage } from "../../../shared/types/index";
import { ContextToggle } from "./ContextToggle";
import { PromptCard } from "./PromptCard";

export const stepPromptText = (m: ChatMessage): string => [m.content, m.update, m.note].filter(Boolean).join("\n\n");

export function StepPromptRow({ message }: { message: ChatMessage }) {
  return (
    <PromptCard>
      <ContextToggle text={stepPromptText(message)} />
    </PromptCard>
  );
}
