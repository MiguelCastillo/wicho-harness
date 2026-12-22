// Todos: things the user wants to come back to, saved in the session (see
// Todo in shared/api.ts). Like create_plan, the server only checks the call and
// answers the model; chat applies it to the session, which it saves (see
// shared/harness/todos.ts). The server can't write session.json itself: chat's next
// save would overwrite it. Chat sends the session's open todos with each call
// (ToolContext.todos), so list_todos and complete_todo answer from them.

import { ToolError, type ToolContext, type ToolSpec, fn } from "../tools/toolkit.ts";

export const MAX_SUMMARY_CHARS = 80;
// A todo's notes use the plan handoff's headings, scoped to the one todo; about
// 350 words leaves room for the headings while staying a digest. The words and
// the characters are said together everywhere, so they agree.
export const MAX_CONTEXT_WORDS = 350;
export const MAX_CONTEXT_CHARS = 2400;

// The heading names of a plan's handoff summary
// (content/prompts/plan-handoff-instructions.md), word for word, minus Goal:
// a todo's summary and description already say what it is for.
export const TODO_NOTE_HEADINGS = [
  "What I explicitly agreed to",
  "Proposed by you, not confirmed by me",
  "Where my words and your restatements differ",
  "What I rejected",
  "Where we are",
  "Exact details",
] as const;

const [AGREED, PROPOSED, DIFFER, REJECTED, WHERE, DETAILS] = TODO_NOTE_HEADINGS.map((h) => `**${h}:**`);

// What the notes hold, shared by the chat and step instructions and the
// context field's description.
const notesShape =
  `under the same headings as a plan's handoff summary, about ${MAX_CONTEXT_WORDS} words at most, covering only ` +
  `this one todo, not the whole conversation: ` +
  `${AGREED} only what the user approved, chose or confirmed, in their words, word for word; ` +
  `${PROPOSED} what you proposed or filled in that they did not approve, each an open question; ` +
  `${DIFFER} the user's exact words next to your restatement, and whether they mean the same; the user's words win; ` +
  `${REJECTED} what they turned down, and why; ` +
  `${WHERE} what exists now, verified, and what is open; ` +
  `${DETAILS} files, paths, names and numbers the work depends on. ` +
  `Leave out a heading with nothing under it.`;

type OpenTodo = ToolContext["todos"][number];

export const todoInstructions =
  "When the user asks you to add, note or park something for later, call add_todo and say so in one line. " +
  "Write the summary yourself, under 80 characters; keep the user's own words in the description. " +
  `Also write the context, your notes for a new thread that starts without this conversation, ${notesShape} ` +
  "Leave the context empty only if the todo has nothing to do with what was discussed. " +
  "Todos are not the steps of the work being done now: those are create_plan. " +
  "When the user asks what is on their list, call list_todos; when one is finished, complete_todo.";

// What a plan step is told instead: no user asks it for a todo mid-step, and
// it has no create_plan. Its todos are kept until the plan ends, like notes.
export const stepTodoInstructions =
  "Call add_todo only when the step says to save something for later, or for something you found that belongs " +
  "outside this step's work; say so in your closing reply. " +
  "Write the summary yourself, under 80 characters. " +
  `Also write the context, your notes for a new thread that starts without this step's context, ${notesShape} ` +
  "A todo is never a way to skip this step's own work: do that now. " +
  "list_todos shows the open ones; when this step finishes one, call complete_todo.";

// The cleaned arguments of an add_todo call, or a ToolError saying what to fix.
export function checkNewTodo(args: any): { summary: string; description: string; context: string } {
  const summary = typeof args?.summary === "string" ? args.summary.trim().replace(/\s+/g, " ") : "";
  if (!summary) throw new ToolError("summary is required: one line you write, under 80 characters");
  if (summary.length > MAX_SUMMARY_CHARS) {
    throw new ToolError(`summary is ${summary.length} characters; shorten it to under ${MAX_SUMMARY_CHARS} and call again`);
  }
  const description = typeof args?.description === "string" ? args.description.trim() : "";
  const context = typeof args?.context === "string" ? args.context.trim() : "";
  if (context.length > MAX_CONTEXT_CHARS) {
    throw new ToolError(
      `context is ${context.length} characters; keep it to about ${MAX_CONTEXT_WORDS} words ` +
        `(under ${MAX_CONTEXT_CHARS} characters), dropping headings with little under them, and call again`,
    );
  }
  return { summary, description, context };
}

export const listText = (open: OpenTodo[]) =>
  open.length ? open.map((t) => `${t.id}: ${t.summary}`).join("\n") : "There are no open todos.";

// What complete_todo answers, or a ToolError naming the ids that exist.
export function completeText(open: OpenTodo[], id: unknown): string {
  const todo = open.find((t) => t.id === id);
  if (todo) return `Marked done: ${todo.summary}`;
  throw new ToolError(
    open.length
      ? `no open todo has the id ${JSON.stringify(id)}; the open ones are ${open.map((t) => t.id).join(", ")}. Call list_todos to see them`
      : "there are no open todos to complete",
  );
}

const addTodo: ToolSpec = {
  name: "add_todo",
  group: "todos",
  effect: "change",
  label: "Add a todo",
  summary: "Save something you want to come back to, in this session.",
  definition: fn(
    "add_todo",
    "Save something the user wants to come back to later. It is listed under My Todos on the empty chat.",
    {
      type: "object",
      properties: {
        summary: { type: "string", description: `One line you write, under ${MAX_SUMMARY_CHARS} characters.` },
        description: { type: "string", description: "The detail, in the user's own words. Optional." },
        context: {
          type: "string",
          description:
            `Your notes for the thread that will work on this later, ${notesShape} ` +
            "Empty if the todo is unrelated to the conversation. Strongly encouraged.",
        },
      },
      required: ["summary"],
    },
  ),
  async run(_ctx, args) {
    const { summary } = checkNewTodo(args);
    return `Added to the user's todos: ${summary}`;
  },
};

const listTodos: ToolSpec = {
  name: "list_todos",
  group: "todos",
  effect: "none",
  label: "List todos",
  summary: "List this session's open todos.",
  definition: fn("list_todos", "List this session's open todos, each as id: summary.", {
    type: "object",
    properties: {},
  }),
  async run(ctx) {
    return listText(ctx.todos);
  },
};

const completeTodo: ToolSpec = {
  name: "complete_todo",
  group: "todos",
  effect: "change",
  label: "Complete a todo",
  summary: "Mark one of this session's todos done.",
  definition: fn("complete_todo", "Mark an open todo done, by the id list_todos shows.", {
    type: "object",
    properties: { id: { type: "string", description: "The todo's id, from list_todos." } },
    required: ["id"],
  }),
  async run(ctx, args) {
    return completeText(ctx.todos, args?.id);
  },
};

export const TODO_TOOLS = [addTodo, listTodos, completeTodo];
