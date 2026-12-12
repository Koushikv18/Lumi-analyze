import { describe, it, expect } from "vitest";
import { auditWorkbook } from "../engine/audit";

const head = ["Team Name", "Leader Name", "Member 2", "College", "Email"];
describe("auditWorkbook", () => {
  it("counts a messy workbook correctly", () => {
    const r = auditWorkbook([
      { name: "Quiz", rows: [["TECH FEST 2026"], [], head,
        ["A", "Asha", "Ravi, Meena & John", "RNSIT", "a@x.in"], [], head,
        ["", "Kiran", "NA", "BMSCE", ""], ["Total", "2"]] },
      { name: "Dance", rows: [["Name", "College"], ["asha ", "rnsit"], ["Asha", "BMSIT"]] },
      { name: "Notes", rows: [["call venue"]] },
    ]);
    expect(r.totals).toEqual({ registrations: 4, teams: 1, people: 7, uniquePeople: 6 });
    expect(r.sheets[0].headerRow).toBe(3);
    expect(r.sheets[0].skipped.map((s) => s.row)).toEqual([1, 2, 5, 6, 8]);
    expect(r.sheets[2].skipped).toHaveLength(1);
  });
});
