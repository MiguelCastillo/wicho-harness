import { describe, expect, it } from "vitest";
import { clearField, noFieldMarks, pickerMarks, recordRefusal } from "../lib/fieldMarks";

const noConnection = { field: "connectorId", problem: "missing", message: "Choose a connection." };
const noModel = { field: "model", problem: "missing", message: "Choose a model." };
const later = { field: "workingDir", problem: "gone", message: "The folder is gone." };

describe("pickerMarks", () => {
  it("marks both pickers from a refusal naming both fields", () => {
    const s = recordRefusal(noFieldMarks, "A", "A", [noConnection, noModel]);
    expect(pickerMarks(s, "A")).toEqual({ connectorId: "Choose a connection.", model: "Choose a model." });
  });

  it("ignores a field with no picker, and an unknown problem name still marks its field", () => {
    const odd = { field: "model", problem: "retired", message: "That model is retired." };
    const s = recordRefusal(noFieldMarks, "A", "A", [later, odd]);
    expect(pickerMarks(s, "A")).toEqual({ model: "That model is retired." });
  });

  it("joins several problems for one field", () => {
    const s = recordRefusal(noFieldMarks, "A", "A", [noModel, { field: "model", problem: "unknown", message: "Not listed." }]);
    expect(pickerMarks(s, "A")).toEqual({ model: "Choose a model. Not listed." });
  });

  it("marks nothing in another chat", () => {
    const s = recordRefusal(noFieldMarks, "A", "A", [noModel]);
    expect(pickerMarks(s, "B")).toEqual({});
    expect(pickerMarks(noFieldMarks, null)).toEqual({});
  });
});

describe("recordRefusal", () => {
  it("replaces the kept problems with the last refusal's", () => {
    const first = recordRefusal(noFieldMarks, "A", "A", [noConnection, noModel]);
    const second = recordRefusal(first, "A", "A", [noModel]);
    expect(pickerMarks(second, "A")).toEqual({ model: "Choose a model." });
    expect(pickerMarks(recordRefusal(second, "A", "A", []), "A")).toEqual({});
  });

  it("ignores a refusal that arrives for a chat no longer open", () => {
    const s = recordRefusal(noFieldMarks, "A", "B", [noModel]);
    expect(s).toBe(noFieldMarks);
  });
});

describe("clearField", () => {
  it("drops only the chosen field's mark", () => {
    const s = clearField(recordRefusal(noFieldMarks, "A", "A", [noConnection, noModel]), "connectorId");
    expect(pickerMarks(s, "A")).toEqual({ model: "Choose a model." });
  });

  it("leaves nothing marked once the last field is chosen", () => {
    const s = clearField(recordRefusal(noFieldMarks, "A", "A", [noModel]), "model");
    expect(s).toEqual(noFieldMarks);
  });

  it("changes nothing for a field with no mark", () => {
    const s = recordRefusal(noFieldMarks, "A", "A", [noModel]);
    expect(clearField(s, "connectorId")).toBe(s);
  });
});
