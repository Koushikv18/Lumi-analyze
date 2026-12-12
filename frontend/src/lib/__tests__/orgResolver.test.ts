import { describe, expect, it } from "vitest";

import { DEFAULT_ALIASES_YAML } from "../engine/defaultAliases";
import {
  applyReviewDecision,
  normalizeOrgName,
  resolveOrganizations,
} from "../engine/orgResolver";

describe("5-Stage Organization/College Name Resolver", () => {
  it("normalizes spaced initials, abbreviations, city suffixes, and invalid strings", () => {
    const n1 = normalizeOrgName("R.N.S. Inst. of Tech., Banglore");
    const n2 = normalizeOrgName("R N S Institute of Technology Bangalore");
    const n3 = normalizeOrgName("RNS Inst of Tech");
    expect(n1.coreNorm).toBe("rns institute of technology");
    expect(n2.coreNorm).toBe("rns institute of technology");
    expect(n3.coreNorm).toBe("rns institute of technology");
    expect(n1.extractedCity).toBe("Bengaluru");
    expect(n2.extractedCity).toBe("Bengaluru");

    expect(normalizeOrgName("AMC Engg Coll").coreNorm).toBe("amc engineering college");
    expect(normalizeOrgName("Christ Univ").coreNorm).toBe("christ university");

    for (const bad of ["", "   ", "NA", "N/A", "-", "12345", "9999999999"]) {
      expect(normalizeOrgName(bad).isInvalid).toBe(true);
    }
  });

  it("achieves Precision=1.0, Recall>=0.90, and 0 wrong auto-merges on labelled benchmark", () => {
    const labelled: Array<[string, string, number, string | null]> = [
      ["RNSIT", "RNS Institute of Technology", 100, "1RN"],
      ["rnsit", "RNS Institute of Technology", 20, "1RN"],
      ["R.N.S. Inst of Tech", "RNS Institute of Technology", 10, "1RN"],
      ["R N S Institute of Technology Banglore", "RNS Institute of Technology", 12, "1RN"],
      ["RNS Institue of Technology", "RNS Institute of Technology", 8, "1RN"],
      ["RNS institution of technology", "RNS Institute of Technology", 6, "1RN"],

      ["BMSCE", "BMS College of Engineering", 15, "1BM"],
      ["B.M.S. College of Engineering", "BMS College of Engineering", 10, "1BM"],
      ["BMS Coll of Engg", "BMS College of Engineering", 5, "1BM"],
      ["BMSIT", "BMS Institute of Technology and Management", 14, "1BY"],
      ["BMS Institute of Technology & Management", "BMS Institute of Technology and Management", 9, "1BY"],

      ["DSCE", "Dayananda Sagar College of Engineering", 20, "1DS"],
      ["Dayananda Sagar College of Engineering", "Dayananda Sagar College of Engineering", 25, "1DS"],
      ["Dayananda Sagar College of Engeneering", "Dayananda Sagar College of Engineering", 4, "1DS"],
      ["DSATM", "Dayananda Sagar Academy of Technology and Management", 12, "1DT"],
      ["Dayananda Sagar Academy of Technology and Management", "Dayananda Sagar Academy of Technology and Management", 10, "1DT"],

      ["RVCE", "RV College of Engineering", 18, "1RV"],
      ["R V College of Engineering", "RV College of Engineering", 12, "1RV"],
      ["RVITM", "RV Institute of Technology and Management", 10, "1RF"],
      ["RV Institute of Technology and Management", "RV Institute of Technology and Management", 8, "1RF"],

      ["Cambridge Institute of Technology", "Cambridge Institute of Technology", 20, "1CD"],
      ["Cambridge Institue of Technology, Bengaluru", "Cambridge Institute of Technology", 4, "1CD"],

      ["APS College of Enginerring", "APS College of Engineering", 4, null],
      ["ACS College of Engineering", "ACS College of Engineering", 3, "1AH"],

      ["BIT", "BIT", 5, null],
      ["Bangalore Institute of Technology", "Bangalore Institute of Technology", 10, "1BI"],
      ["Ballari Institute of Technology", "Ballari Institute of Technology", 6, "3BR"],
      ["RIT", "RIT", 5, null],
      ["Ramaiah Institute of Technology", "Ramaiah Institute of Technology", 10, "1MS"],
      ["Rajeev Institute of Technology", "Rajeev Institute of Technology", 4, null],

      ["", "__INVALID__", 5, null],
      ["NA", "__INVALID__", 4, null],
      ["123456", "__INVALID__", 3, null],
    ];

    const counts = new Map<string, number>();
    const usns: Record<string, Record<string, number>> = {};
    for (const [raw, , cnt, prefix] of labelled) {
      counts.set(raw, cnt);
      if (prefix) usns[raw] = { [prefix]: cnt };
    }

    const res = resolveOrganizations(counts, usns, DEFAULT_ALIASES_YAML);
    const byRaw = Object.fromEntries(res.items.map((i) => [i.original, i]));

    const validRows = labelled.filter(([, grp]) => grp !== "__INVALID__");
    let tp = 0;
    let fp = 0;
    let fn = 0;

    for (let i = 0; i < validRows.length; i++) {
      const [ra, ga] = validRows[i];
      const ca = byRaw[ra].canonical;
      for (let j = i + 1; j < validRows.length; j++) {
        const [rb, gb] = validRows[j];
        const cb = byRaw[rb].canonical;
        const shouldMerge = ga === gb;
        const didMerge = ca === cb;
        if (shouldMerge && didMerge) tp++;
        else if (!shouldMerge && didMerge) fp++;
        else if (shouldMerge && !didMerge) fn++;
      }
    }

    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    expect(fp).toBe(0);
    expect(precision).toBe(1.0);
    expect(recall).toBeGreaterThanOrEqual(0.9);

    expect(byRaw.BMSCE.canonical).not.toBe(byRaw.BMSIT.canonical);
    expect(byRaw.DSCE.canonical).not.toBe(byRaw.DSATM.canonical);
    expect(byRaw.RVCE.canonical).not.toBe(byRaw.RVITM.canonical);
    expect(byRaw.BIT.tier).not.toBe("high");
    expect(byRaw.BIT.canonical).toBe("BIT");
    expect(byRaw.RIT.tier).not.toBe("high");
    expect(byRaw.RIT.canonical).toBe("RIT");
    expect(byRaw[""].tier).toBe("low");
    expect(byRaw["NA"].tier).toBe("low");
    expect(byRaw["123456"].tier).toBe("low");

    // Auto-merged count must equal distinct valid raw values minus final distinct organizations
    const validRawCount = res.summary.distinct_valid_raw ?? 0;
    expect(validRawCount).toBe(30); // 33 total minus 3 invalid ("", "NA", "123456")
    expect(res.summary.auto_merged_variants).toBe(validRawCount - res.summary.distinct_canonical);
  });

  it("uses USN evidence to flag conflicts and never overrides alone", () => {
    const counts = new Map<string, number>([
      ["Dayananda Sagar College of Engineering", 20],
      ["BMS College of Engineering", 20],
      ["Totally Unrelated Org Name", 5],
      ["RNSIT", 10],
    ]);
    const usns = {
      "Dayananda Sagar College of Engineering": { "1DS": 20 },
      "BMS College of Engineering": { "1BM": 20 },
      "Totally Unrelated Org Name": { "1DS": 5 },
      RNSIT: { "1DS": 10 },
    };

    const res = resolveOrganizations(counts, usns, DEFAULT_ALIASES_YAML);
    const byRaw = Object.fromEntries(res.items.map((i) => [i.original, i]));

    expect(byRaw["Totally Unrelated Org Name"].canonical).toBe("Totally Unrelated Org Name");
    expect(byRaw["Totally Unrelated Org Name"].tier).toBe("low");

    expect(byRaw.RNSIT.tier).toBe("medium");
    expect(byRaw.RNSIT.reviewed).toBe(false);
    expect(byRaw.RNSIT.reason).toContain("USN conflict");
  });

  it("supports accept, split, rename, and undo review decisions persistently in YAML", () => {
    const counts = new Map<string, number>([
      ["RNSIT", 10],
      ["RNS Institute of Technology", 15],
      ["BIT", 5],
      ["Bangalore Institute of Technology", 10],
      ["Ballari Institute of Technology", 8],
    ]);

    let yaml = DEFAULT_ALIASES_YAML;
    yaml = applyReviewDecision(yaml, "accept", "BIT", "Bangalore Institute of Technology").yamlText;
    let r = resolveOrganizations(counts, {}, yaml);
    let byRaw = Object.fromEntries(r.items.map((i) => [i.original, i]));
    expect(byRaw.BIT.canonical).toBe("Bangalore Institute of Technology");
    expect(byRaw.BIT.reviewed).toBe(true);

    yaml = applyReviewDecision(yaml, "split", "RNSIT", "RNS Institute of Technology").yamlText;
    r = resolveOrganizations(counts, {}, yaml);
    byRaw = Object.fromEntries(r.items.map((i) => [i.original, i]));
    expect(byRaw.RNSIT.canonical).toBe("RNSIT");

    yaml = applyReviewDecision(yaml, "undo", "RNSIT").yamlText;
    r = resolveOrganizations(counts, {}, yaml);
    byRaw = Object.fromEntries(r.items.map((i) => [i.original, i]));
    expect(byRaw.RNSIT.canonical).toBe("RNS Institute of Technology");
  });
});
