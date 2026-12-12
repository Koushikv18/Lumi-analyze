import { describe, it, expect } from "vitest";
import { auditWorkbook } from "../engine/audit";

describe("real workbook layout", () => {
  it("handles banners, team blocks, ID columns and rollup sheets", () => {
    const head = ["Participant_ID", "Paerticipant Name", "USN", "College"];
    const rows = [["total=4"], head, ["AB01", "Asha", "1RN1", "RNSIT"], ["", "Ravi", "1RN2", "RNSIT"], ["", "", "1RN3", "RNSIT"], ["AB02", "Asha K", "1RN1", "RNSIT"]];
    const r = auditWorkbook([{ name: "Quiz", rows }, { name: "Outside Bengaluru", rows }]);
    expect(r.totals).toEqual({ registrations: 2, teams: 1, people: 4, uniquePeople: 3 });
    expect(r.sheets[0].declaredTotal).toBe(4);
  });
});
