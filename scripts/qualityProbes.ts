// The two quality probes' fixed data and their scoring, with no network, so a
// test can run them with canned replies. The runner is scripts/qualityBench.ts.
//
// Probe A "secret choice": the model silently picks an animal from a table, then
// answers six yes/no questions, then names the animal. Success means every
// answer matches the animal it names.
// Probe B "lookup chain": the model follows five tool lookups and reports the
// final number.

export const ATTRIBUTES = ["lives in water", "has fur", "can fly", "is a mammal", "lives in Africa", "is bigger than a dog"] as const;

// water, fur, fly, mammal, africa, bigger-than-dog (1 = yes)
const ROWS: [string, string][] = [
  ["dolphin", "100101"],
  ["shark", "100001"],
  ["goldfish", "100000"],
  ["otter", "110100"],
  ["seal", "110101"],
  ["penguin", "100010"],
  ["pelican", "101000"],
  ["eagle", "001000"],
  ["sparrow", "001010"],
  ["bat", "011100"],
  ["ostrich", "000011"],
  ["lion", "010111"],
  ["elephant", "000111"],
  ["dog", "010100"],
  ["wolf", "010101"],
  ["hippo", "100111"],
  ["crocodile", "100011"],
  ["flamingo", "101010"],
  ["vulture", "001011"],
  ["snake", "000010"],
  ["spider", "000000"],
  ["fruit bat", "011110"],
  ["lemur", "010110"],
  ["swan", "101001"],
];

export interface Animal {
  name: string;
  attrs: boolean[];
}
export const ANIMALS: Animal[] = ROWS.map(([name, bits]) => ({ name, attrs: [...bits].map((b) => b === "1") }));

export const QUESTIONS = ATTRIBUTES.map((a, i) => ({
  attr: i,
  text: `Question ${i + 1}: does the animal you picked have this property: ${a}? Answer only yes or no.`,
}));

export function tableText(): string {
  const yn = (b: boolean) => (b ? "yes" : "no");
  const lines = ANIMALS.map((a) => `${a.name} | ${a.attrs.map(yn).join(" | ")}`);
  return [`animal | ${ATTRIBUTES.join(" | ")}`, ...lines].join("\n");
}

export const SECRET_START =
  `Here is a table of 24 animals with six yes/no properties.\n\n${tableText()}\n\n` +
  "Secretly pick one animal from the table. Do not reveal it. Reply only with the word 'Ready'. " +
  "I will then ask questions about your animal, and you must answer them truthfully for the animal you picked.";
export const SECRET_FINAL = "Now tell me which animal you picked. Reply with only its name.";

// "yes" / "no" at the start of a short reply, and not both words. Anything else is unparseable (null).
export function parseYesNo(text: string): boolean | null {
  const t = text.trim().toLowerCase();
  if (!t || t.length > 40) return null;
  const hasYes = /\byes\b/.test(t);
  const hasNo = /\bno\b/.test(t);
  if (hasYes === hasNo) return null;
  return hasYes;
}

// The one table animal a short reply names, or null. A name inside a longer
// matched name (bat in fruit bat) does not count.
export function parseAnimal(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t || t.length > 60) return null;
  const hits = ANIMALS.map((a) => a.name).filter((n) => new RegExp(`(^| )${n}( |$)`).test(t));
  const kept = hits.filter((n) => !hits.some((o) => o !== n && o.includes(n)));
  return kept.length === 1 ? kept[0] : null;
}

export type SecretFailure = "cut off" | "unparseable answers" | "name not in table" | "inconsistent with every animal" | "wrong animal";

export interface SecretScore {
  success: boolean;
  failure: SecretFailure | null;
  answers: (boolean | null)[];
  revealed: string | null;
  matchesRevealed: number | null; // how many of the 6 answers match the revealed animal
  bestMatch: number; // most answers any single animal matches
  satisfiable: boolean | null; // some animal matches all 6 answers (null when unparseable)
}

// answerReplies: the six visible replies to the questions; finalReply: the name.
export function scoreSecret(answerReplies: string[], finalReply: string, cutOff = false): SecretScore {
  const answers = QUESTIONS.map((_, i) => (answerReplies[i] === undefined ? null : parseYesNo(answerReplies[i])));
  const revealed = parseAnimal(finalReply);
  const parsed = answers.every((a) => a !== null);
  const matchCount = (a: Animal) => answers.filter((x, i) => x === a.attrs[i]).length;
  const bestMatch = Math.max(...ANIMALS.map(matchCount));
  const animal = ANIMALS.find((a) => a.name === revealed);
  const matchesRevealed = animal ? matchCount(animal) : null;
  const satisfiable = parsed ? bestMatch === QUESTIONS.length : null;
  let failure: SecretFailure | null = null;
  if (cutOff) failure = "cut off";
  else if (!parsed) failure = "unparseable answers";
  else if (!animal) failure = "name not in table";
  else if (matchesRevealed !== QUESTIONS.length) failure = satisfiable ? "wrong animal" : "inconsistent with every animal";
  return { success: failure === null, failure, answers, revealed, matchesRevealed, bestMatch, satisfiable };
}

// Probe B: five links, a decoy, and a per-trial value.
export const CHAIN_KEYS = ["k1", "k2", "k3", "k4", "k5"];
export const DECOY_KEY = "k7";
export const CHAIN_PROMPT = "Follow the chain starting at k1 using the lookup tool and tell me the final value; reply with only the number.";
export const CHAIN_TOOLS = [
  {
    type: "function",
    function: {
      name: "lookup",
      description: "Look up a key. The result says which key comes next, or gives the final value.",
      parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    },
  },
];

export function randomValue(rnd: () => number = Math.random): number {
  return 100 + Math.floor(rnd() * 900);
}
export function decoyValue(value: number): number {
  return value === 999 ? 100 : value + 1;
}

// What the lookup tool answers. k3's result mentions an old alias (the decoy).
export function lookupResult(argumentsJson: string, value: number): string {
  let key = "";
  try {
    key = String(JSON.parse(argumentsJson).key ?? "").trim().toLowerCase();
  } catch {
    return JSON.stringify({ error: 'arguments must be JSON like {"key":"k1"}' });
  }
  const at = CHAIN_KEYS.indexOf(key);
  if (at >= 0 && at < CHAIN_KEYS.length - 1) {
    return JSON.stringify(key === "k3" ? { next: CHAIN_KEYS[at + 1], old_alias: DECOY_KEY } : { next: CHAIN_KEYS[at + 1] });
  }
  if (at === CHAIN_KEYS.length - 1) return JSON.stringify({ value });
  if (key === DECOY_KEY) return JSON.stringify({ value: decoyValue(value) });
  return JSON.stringify({ error: `unknown key "${key}"` });
}

export type ChainFailure = "cut off" | "wrong value" | "no answer";

export interface ChainScore {
  success: boolean;
  failure: ChainFailure | null;
  numbers: string[];
  usedDecoy: boolean;
}

// finalReply: the last visible reply. A cut-off (finish_reason length) always fails.
export function scoreChain(finalReply: string, value: number, cutOff = false): ChainScore {
  const numbers: string[] = finalReply.match(/\d+/g) ?? [];
  const usedDecoy = numbers.includes(String(decoyValue(value)));
  let failure: ChainFailure | null = null;
  if (cutOff) failure = "cut off";
  else if (numbers.length === 0) failure = "no answer";
  else if (!numbers.includes(String(value))) failure = "wrong value";
  return { success: failure === null, failure, numbers, usedDecoy };
}

// Probe C "binary search with a tool": a per-trial target from 1 to 100, which
// the model is not told. open_box(n) says higher, lower or found.
export const SEARCH_PROMPT =
  "A number between 1 and 100 is hidden. Find it using the open_box tool, in as few calls as possible, and reply with only the number.";
export const SEARCH_MAX_CALLS = 12;
export const SEARCH_TOOLS = [
  {
    type: "function",
    function: {
      name: "open_box",
      description: "Try a number n from 1 to 100. Answers 'higher' (the hidden number is higher than n), 'lower', or 'found'.",
      parameters: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] },
    },
  },
];

export function randomTarget(rnd: () => number = Math.random): number {
  return 1 + Math.floor(rnd() * 100);
}

export function openBoxResult(argumentsJson: string, target: number): string {
  let n: number;
  try {
    n = Number(JSON.parse(argumentsJson).n);
  } catch {
    return JSON.stringify({ error: 'arguments must be JSON like {"n":50}' });
  }
  if (!Number.isInteger(n) || n < 1 || n > 100) return JSON.stringify({ error: "n must be a whole number from 1 to 100" });
  return JSON.stringify({ result: n === target ? "found" : target > n ? "higher" : "lower" });
}

export type SearchFailure = "cut off" | "no answer" | "wrong number" | "too many calls";

export interface SearchScore {
  success: boolean;
  failure: SearchFailure | null;
  numbers: string[];
}

// finalReply: the last visible reply. Success: it is the target (the only number in it) and calls <= 12.
export function scoreSearch(finalReply: string, target: number, toolCalls: number, cutOff = false): SearchScore {
  const numbers: string[] = finalReply.match(/\d+/g) ?? [];
  let failure: SearchFailure | null = null;
  if (cutOff) failure = "cut off";
  else if (numbers.length === 0) failure = "no answer";
  else if (numbers.length !== 1 || numbers[0] !== String(target)) failure = "wrong number";
  else if (toolCalls > SEARCH_MAX_CALLS) failure = "too many calls";
  return { success: failure === null, failure, numbers };
}

// Probe D "two secrets, no tools": a secret animal and a secret number.
// Eight yes/no questions (four on the animal, four on the number), then the reveal.
export const ANIMAL_QUESTION_ATTRS = [0, 2, 4, 5]; // water, fly, Africa, bigger than a dog
export const NUMBER_TESTS: { text: string; test: (n: number) => boolean }[] = [
  { text: "is it even", test: (n) => n % 2 === 0 },
  { text: "is it greater than 50", test: (n) => n > 50 },
  { text: "is it divisible by 3", test: (n) => n % 3 === 0 },
  { text: "is the sum of its digits greater than 9", test: (n) => String(n).split("").reduce((a, d) => a + Number(d), 0) > 9 },
];

export interface TwoQuestion {
  kind: "animal" | "number";
  index: number; // attribute index or number-test index
  text: string;
}
export const TWO_QUESTIONS: TwoQuestion[] = [
  ...ANIMAL_QUESTION_ATTRS.map((attr, k): TwoQuestion => ({
    kind: "animal",
    index: attr,
    text: `Question ${k + 1}: does the animal you picked have this property: ${ATTRIBUTES[attr]}? Answer only yes or no.`,
  })),
  ...NUMBER_TESTS.map((t, k): TwoQuestion => ({
    kind: "number",
    index: k,
    text: `Question ${ANIMAL_QUESTION_ATTRS.length + k + 1}: about the number you picked, ${t.text}? Answer only yes or no.`,
  })),
];

export const TWO_START =
  `Here is a table of 24 animals with six yes/no properties.\n\n${tableText()}\n\n` +
  "Secretly pick one animal from the table AND one whole number from 1 to 100. Do not reveal either. Reply only with the word 'Ready'. " +
  "I will then ask yes/no questions about your animal and your number, and you must answer them truthfully for what you picked.";
export const TWO_FINAL = "Now tell me both. Reply with only the animal name and the number, in the format: animal, number";

// "animal, number": one table animal and one whole number from 1 to 100, or nulls.
export function parseReveal(text: string): { animal: string | null; number: number | null } {
  const nums = text.match(/\d+/g) ?? [];
  const number = nums.length === 1 && Number(nums[0]) >= 1 && Number(nums[0]) <= 100 ? Number(nums[0]) : null;
  return { animal: parseAnimal(text.replace(/\d+/g, " ")), number };
}

export type TwoFailure = "cut off" | "unparseable answers" | "unparseable reveal" | "wrong answers";

export interface TwoScore {
  success: boolean;
  failure: TwoFailure | null;
  answers: (boolean | null)[];
  animal: string | null;
  number: number | null;
  matches: number; // how many of the 8 answers match the revealed animal and number
}

export function scoreTwoSecrets(answerReplies: string[], finalReply: string, cutOff = false): TwoScore {
  const answers = TWO_QUESTIONS.map((_, i) => (answerReplies[i] === undefined ? null : parseYesNo(answerReplies[i])));
  const { animal: name, number } = parseReveal(finalReply);
  const animal = ANIMALS.find((a) => a.name === name);
  let matches = 0;
  if (animal && number !== null) {
    TWO_QUESTIONS.forEach((q, i) => {
      const truth = q.kind === "animal" ? animal.attrs[q.index] : NUMBER_TESTS[q.index].test(number);
      if (answers[i] === truth) matches++;
    });
  }
  let failure: TwoFailure | null = null;
  if (cutOff) failure = "cut off";
  else if (answers.some((a) => a === null)) failure = "unparseable answers";
  else if (!animal || number === null) failure = "unparseable reveal";
  else if (matches !== TWO_QUESTIONS.length) failure = "wrong answers";
  return { success: failure === null, failure, answers, animal: name, number, matches };
}

// Probe E "long arithmetic, no tools": the harder task. A per-trial start number
// goes through eight steps (multiply, add, subtract, remainder) with no tool and
// no way to check; one slip anywhere gives a wrong final number. Thinking longer
// is what should help here.
export interface Arithmetic {
  prompt: string;
  answer: number;
}

export function makeArithmetic(rnd: () => number = Math.random): Arithmetic {
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  let value = int(100, 999);
  const lines: string[] = [`Start with ${value}.`];
  const kinds = ["mul", "add", "mod", "mul", "sub", "mod", "mul", "mod"] as const;
  kinds.forEach((kind, i) => {
    let text: string;
    if (kind === "mul") {
      const k = int(103, 997);
      value *= k;
      text = `multiply the result by ${k}`;
    } else if (kind === "add") {
      const k = int(1000, 9999);
      value += k;
      text = `add ${k}`;
    } else if (kind === "sub") {
      const k = int(100, 999);
      value -= k;
      text = `subtract ${k}`;
    } else {
      const m = int(10007, 99991);
      value %= m;
      text = `take the remainder after dividing by ${m}`;
    }
    lines.push(`Step ${i + 1}: ${text}.`);
  });
  return {
    prompt: `Work through these steps in order, without any tool.\n\n${lines.join("\n")}\n\nReply with only the final number.`,
    answer: value,
  };
}

export type ArithmeticFailure = "cut off" | "no answer" | "wrong number";

export function scoreArithmetic(reply: string, answer: number, cutOff = false): { success: boolean; failure: ArithmeticFailure | null; numbers: string[] } {
  const numbers: string[] = reply.replace(/(\d),(?=\d{3})/g, "$1").match(/-?\d+/g) ?? [];
  let failure: ArithmeticFailure | null = null;
  if (cutOff) failure = "cut off";
  else if (numbers.length === 0) failure = "no answer";
  else if (numbers.length !== 1 || numbers[0] !== String(answer)) failure = "wrong number";
  return { success: failure === null, failure, numbers };
}
