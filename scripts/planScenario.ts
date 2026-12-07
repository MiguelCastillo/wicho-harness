// A chat and a plan as the app sends them, without a model: which request comes
// when, with which purpose (so the connector can decide thinking), what system
// prompt and tools go with it, and what history. Kept apart from the bench
// script so a test can build it. Nothing in it is written by a model.
//
// What the app does (shared/harness/agent.ts, runPlan): the replies that make
// the plan are ordinary chat replies (thinking on at the first request, off
// after a tool result); each plan step is a turn of its own with a fresh context (system
// prompt, tools and the step's own messages), thinking on at its first request
// and off after a tool result; the step's check is its own small conversation
// with its own system prompt; a chat turn after the plan sees everything.
import { buildWireMessages } from "./benchMessages.ts";
import { scriptedRequests } from "./scriptedConversation.ts";
import type { ChatMessage, Purpose } from "../shared/types/index.ts";

export interface PlanRequest {
  segment: "chat" | "plan" | "check" | "after the plan";
  label: string;
  kind: Purpose["kind"];
  round: number;
  messages: ReturnType<typeof buildWireMessages>;
  tools: unknown[];
}

const tool = (name: string, description: string, props: Record<string, string>) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties: Object.fromEntries(Object.entries(props).map(([k, d]) => [k, { type: "string", description: d }])), required: Object.keys(props) },
  },
});

export const MAIN_TOOLS = [
  tool("get_weather", "Get the current weather for a city. Returns the temperature in degrees Celsius and the sky as a short word. Use it whenever the user asks about the weather, and do not guess.", { city: "The name of the city" }),
  tool("read_file", "Read a text file from the working directory and return its contents. Use start_line and max_lines to read part of a long file instead of all of it.", { path: "The file to read, relative to the working directory" }),
  tool("write_file", "Create a file, or replace all of an existing file's content. The user approves the change before it is written. Read a file before replacing it.", { path: "The file to write", content: "The complete new content" }),
  tool("run_command", "Run a shell command in the working directory and return its output and exit code. It runs without input and stops after two minutes. The user approves each command.", { command: "The command to run" }),
  tool("list_directory", "List the files and folders in a directory, one per line, folders first. Call it with no path to see the working directory.", { path: "The directory to list" }),
  tool("search_files", "Search file contents for a regular expression and return matching lines as path:line: text. Skips binary files and large files.", { pattern: "The regular expression to look for" }),
  tool("update_plan", "Write or replace the plan for the current task: the whole list of steps, in order. Each step is one change you can make in one turn.", { steps: "The steps, one per line" }),
];
const CHECK_TOOLS = MAIN_TOOLS.filter((t) => ["read_file", "list_directory", "search_files"].includes(t.function.name));

const WORDS = "the assistant works inside the user's project folder and answers plainly; it reads before it writes, asks before it deletes, keeps changes small, explains what it did in short sentences, and never repeats a tool call that already failed without changing something first".split(" ");

// A fixed system prompt of about `chars` characters (about a quarter as many
// tokens), the same text every time, so the size is the only thing that varies.
export function systemPrompt(chars: number): string {
  const out: string[] = ["You are a careful coding assistant."];
  let n = 0;
  for (let i = 0; n < chars; i++) {
    const line = `Rule ${i + 1}: ${WORDS.slice(i % 7).concat(WORDS.slice(0, i % 7)).join(" ")}.`;
    out.push(line);
    n += line.length + 1;
  }
  return out.join("\n");
}

const REVIEW = "You check whether one step of a task was really done. You get the step, the changes made during it, and the reply that claims it is done. Read what you need with the tools before you judge. Answer with exactly one line: DONE, or MISSING: followed by one short sentence saying what is not done.";

const call = (id: string, name: string, args: object) => [{ id, name, arguments: JSON.stringify(args) }];
const REQUEST = "Check the weather in Lisbon and Oslo and tell me which is warmer.";
const STEPS = ["Get the weather in Lisbon.", "Get the weather in Oslo.", "Compare the two and answer in one sentence."];
const stepPrompt = (i: number) =>
  `The request: ${REQUEST}\n\nThe plan:\n${STEPS.map((s, k) => `${k + 1}. ${s}`).join("\n")}\n\nDo step ${i + 1}: ${STEPS[i]}`;

export function planRequests(runId: string, systemChars: number): PlanRequest[] {
  const system: ChatMessage = { role: "system", content: `Run ${runId}\n${systemPrompt(systemChars)}` };
  const out: PlanRequest[] = [];
  const add = (segment: PlanRequest["segment"], label: string, kind: Purpose["kind"], round: number, history: ChatMessage[], tools: unknown[] = MAIN_TOOLS) =>
    out.push({ segment, label, kind, round, messages: buildWireMessages(history, false), tools });

  // A short chat on the same system prompt, as before a plan.
  for (const r of scriptedRequests(runId, false, systemPrompt(systemChars))) {
    out.push({ segment: "chat", label: `chat turn ${r.turn} ${r.step}`, kind: "reply", round: r.round, messages: r.messages, tools: MAIN_TOOLS });
  }

  // The replies that make the plan: ordinary chat replies.
  const ask: ChatMessage = { role: "user", content: `Make a plan: ${REQUEST}` };
  const planCall: ChatMessage = { role: "assistant", content: "", toolCalls: call("plan1", "update_plan", { steps: STEPS.join("\n") }) };
  const planResult: ChatMessage = { role: "tool", content: "Plan saved.", toolCallId: "plan1" };
  const planDone: ChatMessage = { role: "assistant", content: "The plan has three steps. Press Run to start." };
  add("plan", "planning, first request", "reply", 0, [system, ask]);
  add("plan", "planning, after the tool", "reply", 1, [system, ask, planCall, planResult]);

  // Each step: a fresh context, then its check.
  const session: ChatMessage[] = [ask, planCall, planResult, planDone];
  const cities = ["Lisbon", "Oslo"];
  STEPS.forEach((_, i) => {
    const user: ChatMessage = { role: "user", content: stepPrompt(i) };
    const own: ChatMessage[] = [user];
    add("plan", `step ${i + 1}, first request`, "planStep", 0, [system, user]);
    if (i < 2) {
      const id = `w${i}`;
      own.push({ role: "assistant", content: "", toolCalls: call(id, "get_weather", { city: cities[i] }) });
      own.push({ role: "tool", content: JSON.stringify({ city: cities[i], temp_c: i === 0 ? 24 : 9, sky: i === 0 ? "sunny" : "cloudy" }), toolCallId: id });
      add("plan", `step ${i + 1}, after the tool`, "planStep", 1, [system, ...own]);
    }
    own.push({ role: "assistant", content: i === 0 ? "Lisbon is 24°C and sunny." : i === 1 ? "Oslo is 9°C and cloudy." : "Lisbon is warmer, at 24°C against 9°C." });
    add("check", `check of step ${i + 1}`, "stepCheck", 0, [
      { role: "system", content: REVIEW },
      { role: "user", content: `Step: ${STEPS[i]}\n\nThe reply:\n${own.at(-1)!.content}` },
    ], CHECK_TOOLS);
    session.push(...own);
  });

  // A chat turn after the plan sees everything.
  add("after the plan", "chat turn after the plan", "reply", 0, [system, ...session, { role: "user", content: "Thanks. Which city was colder?" }]);
  return out;
}
