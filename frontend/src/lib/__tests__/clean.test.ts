import { describe, it, expect } from "vitest";
import { cleanSheets } from "../engine/clean";
import { auditWorkbook } from "../engine/audit";
import { insights } from "../engine/insights";

const sheets = [{ name: "Quiz", rows: [["Leader Name", "College", "Email", "Phone"],
  ["Asha", "R.N.S.I.T", "bad", "123"], ["Ravi", "rns institute", "r@x.in", "9876543210"], ["Kiran", "BMSIT", "", ""]] }];

describe("cleaning and insights", () => {
  it("applies renames everywhere and keeps different colleges apart", () => {
    const c = cleanSheets(sheets, [1], { "R N S I T": "RNSIT", "RNS INSTITUTE": "RNSIT" });
    expect(c.quality).toEqual({ invalidEmails: 1, invalidPhones: 1, missingCollege: 0, duplicateRows: 0 });
    expect(c.log).toHaveLength(3);
    const x = insights(auditWorkbook(c.sheets).entries);
    expect(x.colleges.map((k) => [k.college, k.people])).toEqual([["RNSIT", 2], ["BMSIT", 1]]);
    expect(x.events).toEqual([{ event: "Quiz", people: 3, teams: 0, size: 1, share: 100 }]);
  });
});
