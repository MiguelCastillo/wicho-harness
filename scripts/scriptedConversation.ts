// The pre-written conversation for the scripted bench, kept apart from the
// script so a test can build the requests without a model. Nothing in it is
// written by a model: every assistant text, reasoning and tool call is a fixed
// string, so a cache can only hold prompt tokens.
import { buildWireMessages } from "./benchMessages.ts";
import type { ChatMessage } from "../shared/types/index.ts";

export const SYSTEM = "You are a concise assistant. Answer in one or two short sentences.";

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "Get the current weather for a city.",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  },
];

const call = (id: string, city: string) => [{ id, name: "get_weather", arguments: JSON.stringify({ city }) }];

// The whole conversation after the system message, in order.
export const SCRIPT: ChatMessage[] = [
  { role: "user", content: "Name three primary colours." },
  {
    role: "assistant",
    reasoning:
      "The user wants three primary colours. There are two common sets: red, yellow and blue in traditional art, and red, green and blue for light. The system prompt asks for one or two short sentences, so I should pick the most familiar answer, red, yellow and blue, and mention it briefly without going into colour theory or listing both sets at length.",
    content: "Red, yellow and blue are the three traditional primary colours.",
  },
  { role: "user", content: "What is the weather in Lisbon right now? Use the weather tool." },
  {
    role: "assistant",
    reasoning:
      "The user asks for the current weather in Lisbon and tells me to use the weather tool. I do not know the live weather myself, and guessing would be wrong. The tool takes a city name, so I should call it with the city set to Lisbon and wait for the result before answering anything at all.",
    content: "",
    toolCalls: call("call_lisbon", "Lisbon"),
  },
  { role: "tool", content: '{"city":"Lisbon","temp_c":24,"sky":"sunny"}', toolCallId: "call_lisbon" },
  {
    role: "assistant",
    reasoning:
      "The tool returned twenty four degrees Celsius and a sunny sky for Lisbon. That is a clear, direct answer to the question. I only need to report the temperature and the sky in one short sentence, since the instructions ask for brevity, and there is no reason to call the tool again or add extra detail.",
    content: "It is 24°C and sunny in Lisbon.",
  },
  { role: "user", content: "Is that warm enough for a swim?" },
  {
    role: "assistant",
    reasoning:
      "The user asks whether twenty four degrees is warm enough for a swim. The air temperature is pleasant, but the sea around Lisbon is usually much colder than the air, often below twenty degrees even in summer. I should say that the air is fine, the water will likely feel cold, and keep it to two short sentences as the system prompt requires.",
    content: "The air is warm enough, but the Atlantic near Lisbon is usually cold, so the water may feel chilly.",
  },
  { role: "user", content: "Give me one fact about octopuses." },
  {
    role: "assistant",
    reasoning:
      "The user wants a single fact about octopuses. Many are well known: three hearts, blue blood, nine brains in a loose sense, and the ability to change colour and texture. I will choose the three hearts, because it is short, accurate and easy to state in a single sentence without needing any qualification or a long explanation.",
    content: "Octopuses have three hearts.",
  },
  { role: "user", content: "What is the weather in Oslo right now? Use the weather tool." },
  {
    role: "assistant",
    reasoning:
      "Again the user wants live weather, this time for Oslo, and asks me to use the weather tool. The earlier Lisbon result does not help here, and I cannot know current conditions without the tool. I will call the weather tool with the city set to Oslo and wait for its answer before I write any reply to the user.",
    content: "",
    toolCalls: call("call_oslo", "Oslo"),
  },
  { role: "tool", content: '{"city":"Oslo","temp_c":9,"sky":"cloudy"}', toolCallId: "call_oslo" },
  {
    role: "assistant",
    reasoning:
      "The tool says Oslo is nine degrees Celsius and cloudy. That is a plain answer to the question. I can report both numbers in one short sentence, keeping to the brevity the system prompt asks for. There is nothing further to look up, so no second tool call is needed and I can answer directly now.",
    content: "It is 9°C and cloudy in Oslo.",
  },
  { role: "user", content: "Which of the two cities is warmer, in one sentence?" },
  {
    role: "assistant",
    reasoning:
      "Comparing the two results already in the conversation: Lisbon was twenty four degrees and sunny, Oslo was nine degrees and cloudy. Lisbon is clearly warmer, by fifteen degrees. The user wants one sentence, so I will state the winner and the difference together without repeating the sky conditions or calling any tool again.",
    content: "Lisbon is warmer, at 24°C against Oslo's 9°C.",
  },
];

export interface ScriptedRequest {
  turn: number;
  step: "reply" | "after tool";
  round: number;
  messages: ReturnType<typeof buildWireMessages>;
}

// One request per point where the app would ask the model: after each user
// message (round 0) and after each tool result (round counts up within a turn).
// The first line of the system prompt is the run id, so no run shares a cache
// prefix with another run.
export function scriptedRequests(runId: string, sendThinking: boolean, system: string = SYSTEM): ScriptedRequest[] {
  const out: ScriptedRequest[] = [];
  const history: ChatMessage[] = [{ role: "system", content: `Run ${runId}\n${system}` }];
  let turn = 0;
  let round = 0;
  for (const m of SCRIPT) {
    history.push(m);
    if (m.role === "user") {
      turn++;
      round = 0;
    } else if (m.role === "tool") {
      round++;
    } else continue;
    out.push({ turn, step: round === 0 ? "reply" : "after tool", round, messages: buildWireMessages(history, sendThinking) });
  }
  return out;
}
