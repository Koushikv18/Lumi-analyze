/**
 * Default aliases.yaml configuration and localStorage persistence for user decisions ONLY.
 * Never stores any data rows locally.
 */

export const DEFAULT_ALIASES_YAML = `# Editable college & organization alias configuration for Lumi-Analyze.
# Stored locally in your browser (decisions only, never data rows).

organizations:
  - canonical: "RNS Institute of Technology"
    city: "Bengaluru"
    usn_codes: ["1RN", "1IB", "1RX"]
    aliases:
      - "RNSIT"
      - "RNS IT"
      - "R N Shetty Institute of Technology"
      - "RNSIT Autonomous Institution"
      - "RNSIT College"
    never_merge_with:
      - "RNS First Grade College"
      - "RNS MBA"

  - canonical: "BMS College of Engineering"
    city: "Bengaluru"
    usn_codes: ["1BM"]
    aliases:
      - "BMSCE"
    never_merge_with:
      - "BMS Institute of Technology and Management"

  - canonical: "BMS Institute of Technology and Management"
    city: "Bengaluru"
    usn_codes: ["1BY"]
    aliases:
      - "BMSIT"
      - "BMSIT&M"
    never_merge_with:
      - "BMS College of Engineering"

  - canonical: "Dayananda Sagar College of Engineering"
    city: "Bengaluru"
    usn_codes: ["1DS"]
    aliases:
      - "DSCE"
    never_merge_with:
      - "Dayananda Sagar Academy of Technology and Management"
      - "Dayananda Sagar University"

  - canonical: "Dayananda Sagar Academy of Technology and Management"
    city: "Bengaluru"
    usn_codes: ["1DT"]
    aliases:
      - "DSATM"
    never_merge_with:
      - "Dayananda Sagar College of Engineering"
      - "Dayananda Sagar University"

  - canonical: "RV College of Engineering"
    city: "Bengaluru"
    usn_codes: ["1RV"]
    aliases:
      - "RVCE"
    never_merge_with:
      - "RV Institute of Technology and Management"
      - "RV University"

  - canonical: "RV Institute of Technology and Management"
    city: "Bengaluru"
    usn_codes: ["1RF"]
    aliases:
      - "RVITM"
    never_merge_with:
      - "RV College of Engineering"
      - "RV University"

ambiguous_acronyms:
  - "BIT"
  - "RIT"
  - "MIT"
  - "CIT"

decisions:
  accepted: {}
  rejected_pairs: []
  never_merge: []
`;
