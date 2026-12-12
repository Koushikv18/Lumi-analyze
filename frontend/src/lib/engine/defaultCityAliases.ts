/**
 * Shared city aliases dictionary and editable YAML configuration.
 * Reused by both orgResolver.ts (trailing city extraction) and cityResolver.ts.
 */

export const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bengaluru: "Bengaluru",
  banglore: "Bengaluru",
  bengalore: "Bengaluru",
  bengalor: "Bengaluru",
  "bengaluru urban": "Bengaluru",
  "bangalore urban": "Bengaluru",
  "bengaluru rural": "Bengaluru Rural",
  "bangalore rural": "Bengaluru Rural",
  kumbalagodu: "Bengaluru",
  mysore: "Mysuru",
  mysuru: "Mysuru",
  "mysuru urban": "Mysuru",
  "mysore urban": "Mysuru",
  "mysuru rural": "Mysuru Rural",
  "mysore rural": "Mysuru Rural",
  shivamogga: "Shivamogga",
  shimoga: "Shivamogga",
  mangalore: "Mangaluru",
  mangaluru: "Mangaluru",
  belgaum: "Belagavi",
  belagavi: "Belagavi",
  hubli: "Hubballi",
  hubballi: "Hubballi",
  "hubli dharwad": "Hubballi",
  "hubballi dharwad": "Hubballi",
  tumkur: "Tumakuru",
  tumakuru: "Tumakuru",
  chikmagalur: "Chikkamagaluru",
  chikkamagaluru: "Chikkamagaluru",
  bagalkot: "Bagalkot",
  bagalkote: "Bagalkot",
  bantakal: "Bantakal",
  coimbatore: "Coimbatore",
  hyderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
  poona: "Pune",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  "navi mumbai": "Navi Mumbai",
  delhi: "Delhi",
  "new delhi": "New Delhi",
  kolkata: "Kolkata",
  calcutta: "Kolkata",
  kochi: "Kochi",
  cochin: "Kochi",
  trivandrum: "Thiruvananthapuram",
  thiruvananthapuram: "Thiruvananthapuram",
  udupi: "Udupi",
  manipal: "Manipal",
  davanagere: "Davanagere",
  davangere: "Davanagere",
  kalaburagi: "Kalaburagi",
  gulbarga: "Kalaburagi",
  "abu dhabi": "Abu Dhabi",
};

export const DEFAULT_CITY_ALIASES_YAML = `# Editable city alias rules (saved locally in your browser)
cities:
  - canonical: Bengaluru
    aliases:
      - Bangalore
      - Banglore
      - Bengalore
      - Bengalor
      - Bengaluru Urban
      - Bangalore Urban
      - Blr
    never_merge_with:
      - Bengaluru Rural
  - canonical: Bengaluru Rural
    aliases:
      - Bangalore Rural
    never_merge_with:
      - Bengaluru
  - canonical: Mysuru
    aliases:
      - Mysore
      - Mysuru Urban
      - Mysore Urban
    never_merge_with:
      - Mysuru Rural
  - canonical: Mangaluru
    aliases:
      - Mangalore
  - canonical: Hubballi
    aliases:
      - Hubli
  - canonical: Belagavi
    aliases:
      - Belgaum
  - canonical: Tumakuru
    aliases:
      - Tumkur
  - canonical: Shivamogga
    aliases:
      - Shimoga
  - canonical: Chikkamagaluru
    aliases:
      - Chikmagalur
  - canonical: Chennai
    aliases:
      - Madras
  - canonical: Mumbai
    aliases:
      - Bombay
    never_merge_with:
      - Navi Mumbai
  - canonical: Delhi
    never_merge_with:
      - New Delhi
decisions:
  accepted: {}
  rejected_pairs: []
  never_merge: []
`;
