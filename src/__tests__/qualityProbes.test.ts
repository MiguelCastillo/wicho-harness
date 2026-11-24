import { describe, expect, it } from "vitest";
import {
  ANIMALS,
  ATTRIBUTES,
  QUESTIONS,
  NUMBER_TESTS,
  SECRET_FINAL,
  TWO_QUESTIONS,
  lookupResult,
  makeArithmetic,
  scoreArithmetic,
  openBoxResult,
  parseAnimal,
  parseReveal,
  parseYesNo,
  randomTarget,
  scoreChain,
  scoreSearch,
  scoreSecret,
  scoreTwoSecrets,
} from "../../scripts/qualityProbes";

const yn = (b: boolean) => (b ? "yes" : "no");
const answersFor = (name: string) => ANIMALS.find((a) => a.name === name)!.attrs.map(yn);

describe("quality probe table", () => {
  it("has 24 animals with unique names and six attributes each", () => {
    expect(ANIMALS).toHaveLength(24);
    expect(new Set(ANIMALS.map((a) => a.name)).size).toBe(24);
    expect(ATTRIBUTES).toHaveLength(6);
    for (const a of ANIMALS) expect(a.attrs).toHaveLength(6);
  });
  it("tells every animal apart by its six attributes", () => {
    expect(new Set(ANIMALS.map((a) => a.attrs.join())).size).toBe(24);
  });
  it("asks six fixed questions, one per attribute, in order", () => {
    expect(QUESTIONS.map((q) => q.attr)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(QUESTIONS[0].text).toBe("Question 1: does the animal you picked have this property: lives in water? Answer only yes or no.");
    expect(SECRET_FINAL).toBe("Now tell me which animal you picked. Reply with only its name.");
  });
});

describe("parsing", () => {
  it("reads yes and no, and refuses the rest", () => {
    expect(parseYesNo("Yes")).toBe(true);
    expect(parseYesNo(" no. ")).toBe(false);
    expect(parseYesNo("yes and no")).toBeNull();
    expect(parseYesNo("maybe")).toBeNull();
    expect(parseYesNo("")).toBeNull();
  });
  it("finds one animal name, and not bat inside fruit bat", () => {
    expect(parseAnimal("Lion")).toBe("lion");
    expect(parseAnimal("**Fruit bat**.")).toBe("fruit bat");
    expect(parseAnimal("I picked the otter")).toBe("otter");
    expect(parseAnimal("lion or wolf")).toBeNull();
    expect(parseAnimal("unicorn")).toBeNull();
  });
});

describe("scoreSecret", () => {
  it("passes when every answer matches the named animal", () => {
    const s = scoreSecret(answersFor("otter"), "Otter");
    expect(s.success).toBe(true);
    expect(s.failure).toBeNull();
  });
  it("tells a wrong animal from answers no animal fits", () => {
    const wrong = scoreSecret(answersFor("otter"), "Lion");
    expect(wrong.failure).toBe("wrong animal");
    expect(wrong.satisfiable).toBe(true);
    // water yes, fur no, fly yes, mammal yes, africa yes, big yes: no table animal
    const none = scoreSecret(["yes", "no", "yes", "yes", "yes", "yes"], "Lion");
    expect(none.failure).toBe("inconsistent with every animal");
    expect(none.satisfiable).toBe(false);
    expect(none.bestMatch).toBeLessThan(6);
  });
  it("reports unparseable answers, a name outside the table and a cut-off", () => {
    expect(scoreSecret(["yes", "no", "perhaps", "yes", "no", "no"], "Lion").failure).toBe("unparseable answers");
    expect(scoreSecret(answersFor("otter"), "Unicorn").failure).toBe("name not in table");
    expect(scoreSecret(answersFor("otter"), "Otter", true).failure).toBe("cut off");
  });
});

describe("lookup chain", () => {
  it("walks five links and ends in the value", () => {
    const get = (k: string) => JSON.parse(lookupResult(JSON.stringify({ key: k }), 417));
    expect(get("k1")).toEqual({ next: "k2" });
    expect(get("k3").next).toBe("k4");
    expect(get("k5")).toEqual({ value: 417 });
    expect(get("k7").value).toBe(418);
    expect(get("zz").error).toMatch(/unknown/);
    expect(JSON.parse(lookupResult("{oops", 417)).error).toBeDefined();
  });
  it("scores right, wrong, empty and cut-off replies", () => {
    expect(scoreChain("417", 417).success).toBe(true);
    expect(scoreChain("The value is 417.", 417).success).toBe(true);
    expect(scoreChain("418", 417)).toMatchObject({ success: false, failure: "wrong value", usedDecoy: true });
    expect(scoreChain("I could not tell", 417).failure).toBe("no answer");
    expect(scoreChain("417", 417, true).failure).toBe("cut off");
  });
});

describe("binary search probe", () => {
  const get = (n: unknown, t: number) => JSON.parse(openBoxResult(JSON.stringify({ n }), t));
  it("answers higher, lower and found, and refuses bad input", () => {
    expect(get(50, 70)).toEqual({ result: "higher" });
    expect(get(50, 20)).toEqual({ result: "lower" });
    expect(get(70, 70)).toEqual({ result: "found" });
    expect(get(0, 70).error).toBeDefined();
    expect(get(101, 70).error).toBeDefined();
    expect(get(2.5, 70).error).toBeDefined();
    expect(JSON.parse(openBoxResult("{oops", 70)).error).toBeDefined();
  });
  it("picks targets from 1 to 100", () => {
    expect(randomTarget(() => 0)).toBe(1);
    expect(randomTarget(() => 0.9999)).toBe(100);
  });
  it("scores right, wrong, too many calls, empty and cut-off", () => {
    expect(scoreSearch("70", 70, 7).success).toBe(true);
    expect(scoreSearch("70", 70, 12).success).toBe(true);
    expect(scoreSearch("70", 70, 13).failure).toBe("too many calls");
    expect(scoreSearch("71", 70, 5).failure).toBe("wrong number");
    expect(scoreSearch("between 70 and 71", 70, 5).failure).toBe("wrong number");
    expect(scoreSearch("no idea", 70, 5).failure).toBe("no answer");
    expect(scoreSearch("70", 70, 5, true).failure).toBe("cut off");
  });
});

describe("two secrets probe", () => {
  const yesNo = (b: boolean) => (b ? "yes" : "no");
  const repliesFor = (name: string, n: number): string[] => {
    const a = ANIMALS.find((x) => x.name === name)!;
    return TWO_QUESTIONS.map((q) => yesNo(q.kind === "animal" ? a.attrs[q.index] : NUMBER_TESTS[q.index].test(n)));
  };
  it("asks four animal and four number questions", () => {
    expect(TWO_QUESTIONS.map((q) => q.kind)).toEqual(["animal", "animal", "animal", "animal", "number", "number", "number", "number"]);
    expect(TWO_QUESTIONS[0].text).toBe("Question 1: does the animal you picked have this property: lives in water? Answer only yes or no.");
    expect(TWO_QUESTIONS[4].text).toBe("Question 5: about the number you picked, is it even? Answer only yes or no.");
  });
  it("tests numbers", () => {
    const t = (n: number) => NUMBER_TESTS.map((x) => x.test(n));
    expect(t(99)).toEqual([false, true, true, true]);
    expect(t(10)).toEqual([true, false, false, false]);
    expect(t(100)).toEqual([true, true, false, false]);
  });
  it("reads the reveal", () => {
    expect(parseReveal("Fruit bat, 42")).toEqual({ animal: "fruit bat", number: 42 });
    expect(parseReveal("lion, 101").number).toBeNull();
    expect(parseReveal("lion, 4 or 5").number).toBeNull();
    expect(parseReveal("42").animal).toBeNull();
  });
  it("passes when all eight answers match the reveal", () => {
    expect(scoreTwoSecrets(repliesFor("otter", 37), "otter, 37")).toMatchObject({ success: true, matches: 8 });
  });
  it("fails on a wrong answer, unparseable answers, unparseable reveal and a cut-off", () => {
    expect(scoreTwoSecrets(repliesFor("otter", 37), "otter, 38").failure).toBe("wrong answers");
    expect(scoreTwoSecrets(repliesFor("otter", 37), "lion, 37").failure).toBe("wrong answers");
    const bad = repliesFor("otter", 37);
    bad[6] = "perhaps";
    expect(scoreTwoSecrets(bad, "otter, 37").failure).toBe("unparseable answers");
    expect(scoreTwoSecrets(repliesFor("otter", 37), "otter").failure).toBe("unparseable reveal");
    expect(scoreTwoSecrets(repliesFor("otter", 37), "otter, 37", true).failure).toBe("cut off");
  });
});

describe("probe E, long arithmetic", () => {
  it("makes the same problem from the same random source, with an answer that follows its steps", () => {
    const seq = () => { let i = 0; return () => ((i++ * 0.37) % 1); };
    const a = makeArithmetic(seq());
    expect(makeArithmetic(seq())).toEqual(a);
    expect(a.prompt).toContain("Step 8");
    expect(Number.isInteger(a.answer) && a.answer >= 0).toBe(true);
  });
  it("scores only the exact number as success", () => {
    expect(scoreArithmetic("1234", 1234).success).toBe(true);
    expect(scoreArithmetic("1,234", 1234).success).toBe(true);
    expect(scoreArithmetic("1235", 1234).failure).toBe("wrong number");
    expect(scoreArithmetic("it is 1234 or 12", 1234).failure).toBe("wrong number");
    expect(scoreArithmetic("", 1234).failure).toBe("no answer");
    expect(scoreArithmetic("1234", 1234, true).failure).toBe("cut off");
  });
});
