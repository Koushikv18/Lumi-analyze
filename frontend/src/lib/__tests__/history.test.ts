import { describe, it, expect } from "vitest";
import { compare, forecast, breakdowns } from "../engine/history";

const sheet = (rows: string[][]) => [{ name: "Quiz", rows: [["Name", "College", "Year"], ...rows] }];
describe("history", () => {
  it("finds returning people and gates the forecast", () => {
    const r = compare([{ name: "a", sheets: sheet([["Asha", "RNSIT", "2"]]) },
      { name: "b", sheets: sheet([["Asha", "RNSIT", "3"], ["Ravi", "RNSIT", "3"]]) }]);
    expect(r[1]).toEqual({ name: "b", registrations: 2, returningColleges: 1, returningPeople: 1 });
    expect(forecast([10, 20, 30])).toBeNull();
    expect(forecast([10, 20, 30, 40])).toBe(50);
    expect(forecast([20, 20, 20, 20])).toBeNull();
    expect(breakdowns(sheet([["A", "X", "3"], ["B", "X", "3"]]), [1])).toEqual({ Year: { "3": 2 } });
  });
});
