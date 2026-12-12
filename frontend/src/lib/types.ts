import type { CityResolverResponse } from "./engine/cityResolver";
export type { CityResolvedItem, CityResolverResponse } from "./engine/cityResolver";

export type ColumnClass = "id" | "date" | "category" | "number" | "text" | "personal_data";

export interface TableSummary {
  name: string;
  sql_name: string;
  row_count: number;
  column_count: number;
  columns: string[];
  blank_rows_removed: number;
  header_row_index: number | null;
  banner_summary: string[];
  object_type?: "table" | "view";
  primary_keys?: string[];
}

export interface CsvParseOptions {
  delimiter: string;
  encoding: string;
  decimal: "." | ",";
  thousands: "." | "," | null;
  dayfirst: boolean;
  has_header: boolean;
}

export interface CsvPreviewData {
  options: CsvParseOptions;
  columns: string[];
  preview_rows: Array<Record<string, string | number | boolean | null>>;
  total_rows: number;
}

export interface UploadSession {
  session_id: string;
  filename: string;
  format: string;
  file_size_bytes: number;
  table_count: number;
  total_rows: number;
  requires_csv_confirmation?: boolean;
  csv_preview?: CsvPreviewData | null;
  tables: TableSummary[];
}

export interface ColumnSchema {
  column: string;
  type: ColumnClass;
  pii_subtype: "email" | "phone" | "name" | "other" | null;
  semantic_role: string | null;
  confidence: number;
  non_null_count: number;
  missing_count: number;
  missing_pct: number;
  unique_count: number;
  mask_by_default: boolean;
  overridden?: boolean;
  is_primary_key?: boolean;
  key_source?: "declared" | null;
}

export interface InferredRelationship {
  id: string;
  type: "rollup_subset" | "foreign_key" | "shared_entity";
  source?: "declared" | "inferred";
  from_table: string;
  from_column: string;
  to_table: string;
  to_column: string;
  overlap_count: number;
  confidence: number;
  description: string;
  user_defined?: boolean;
}

export interface RollupTableInfo {
  table: string;
  key_column: string;
  coverage_pct: number;
  matched_count: number;
  total_keys: number;
  source_tables: string[];
  exclude_from_totals: boolean;
}

export interface SchemaResponse {
  tables: Record<string, ColumnSchema[]>;
  table_objects?: Record<
    string,
    { object_type: "table" | "view"; primary_keys: string[]; dayfirst: boolean }
  >;
  relationship_source?: "declared" | "inferred";
  relationships: InferredRelationship[];
  rollup_tables: RollupTableInfo[];
}

export interface OverviewResponse {
  scope: string;
  excluded_rollups: string[];
  kpis: {
    active_table_count: number;
    total_table_count: number;
    total_rows: number;
    total_columns: number;
    missing_cells: number;
    missing_pct: number;
    duplicate_rows: number;
  };
  table_summaries: Array<{
    table: string;
    row_count: number;
    column_count: number;
    missing_cells: number;
    missing_pct: number;
    duplicate_rows: number;
    excluded_rollup: boolean;
  }>;
  missing_columns: Array<{
    table: string;
    column: string;
    missing_count: number;
    missing_pct: number;
    type: ColumnClass;
  }>;
  numeric_distributions: Array<{
    table: string;
    column: string;
    count: number;
    min: number;
    max: number;
    mean: number;
    median: number;
    histogram: Array<{ range: string; count: number }>;
  }>;
  time_trends: Array<{
    table: string;
    column: string;
    granularity: string;
    min_date: string;
    max_date: string;
    total_records: number;
    series: Array<{ period: string; count: number }>;
  }>;
  top_categories: Array<{
    table: string;
    column: string;
    unique_count: number;
    unreviewed_count?: number;
    values: Array<{ label: string; count: number }>;
  }>;
}

export interface EventInsightsResponse {
  is_event_dataset: boolean;
  supported_panels: string[];
  excluded_rollups: string[];
  registrations_per_event: {
    total_events: number;
    total_registrations: number;
    total_distinct_ids: number;
    events: Array<{ event: string; registrations: number; distinct_ids: number }>;
  } | null;
  registrations_over_time: {
    granularity: string;
    total_dated_registrations: number;
    min_date: string;
    max_date: string;
    series: Array<{ period: string; count: number }>;
  } | null;
  peak_periods: {
    granularity: string;
    top_periods: Array<{ period: string; count: number }>;
    busiest_weekday: string;
  } | null;
  repeat_attendees: {
    matched_by: string;
    unique_attendees: number;
    repeat_attendees: number;
    repeat_rate_pct: number;
    max_events_attended: number;
    event_count_distribution: Array<{ events_attended: number; attendee_count: number }>;
    top_repeat_attendees: Array<{
      masked_id: string;
      event_count: number;
      events: string[];
    }>;
  } | null;
  college_split: {
    unique_colleges: number;
    total_tagged_rows: number;
    unreviewed_count?: number;
    auto_merged_variants?: number;
    top_colleges: Array<{ college: string; count: number; pct: number }>;
  } | null;
  city_split?: {
    unique_cities: number;
    total_tagged_rows: number;
    unreviewed_count?: number;
    top_cities: Array<{ city: string; count: number; pct: number }>;
  } | null;
  department_split: {
    unique_departments: number;
    total_tagged_rows: number;
    departments: Array<{ department: string; count: number; pct: number }>;
  } | null;
  attendance_conversion: {
    attended: number;
    absent: number;
    other: number;
    total_marked: number;
    attendance_rate_pct: number;
  } | null;
  payment_conversion: {
    paid: number;
    unpaid: number;
    total_records: number;
    conversion_rate_pct: number;
    total_revenue: number | null;
  } | null;
}

export type FilterOp = "contains" | "eq" | "neq" | "gt" | "lt" | "gte" | "lte" | "is_null" | "not_null";
export type AggFunc = "count" | "sum" | "avg" | "min" | "max";

export interface ExplorerFilter {
  column: string;
  op: FilterOp;
  value: string;
}

export interface ExplorerResponse {
  mode: "rows" | "grouped";
  table: string;
  columns: string[];
  rows: Array<Record<string, string | number | boolean | null>>;
  total_rows: number;
  page: number;
  page_size: number;
  total_pages: number;
  mask_pii: boolean;
}

export interface SuggestedAliasMerge {
  id: string;
  canonical: string;
  variants: Array<{ value: string; count: number }>;
  total_count: number;
  reason: string;
}

export interface CollegeAliasResponse {
  has_college_column: boolean;
  confirmed_aliases: Record<string, string>;
  suggested_merges: SuggestedAliasMerge[];
  all_values: Array<{ value: string; count: number }>;
}

export interface OrgResolvedItem {
  original: string;
  display_original: string;
  normalized: string;
  city: string | null;
  canonical: string;
  suggested_canonical: string | null;
  candidates?: string[];
  confidence: number;
  tier: "high" | "medium" | "low";
  reason: string;
  stage: string;
  row_count: number;
  reviewed: boolean;
  usn_evidence: {
    dominant_code: string;
    code_count: number;
    total_with_usn: number;
    learned_canonical: string | null;
  } | null;
}

export interface OrgResolverResponse {
  has_org_column: boolean;
  items: OrgResolvedItem[];
  summary: {
    distinct_raw: number;
    distinct_valid_raw?: number;
    distinct_canonical: number;
    auto_merged_variants: number;
    unreviewed_count: number;
    learned_usn_codes: Record<string, string>;
  };
  canonical_counts: Array<{ canonical: string; count: number }>;
}

export interface StoryTotals {
  registrations: number;
  people: number | null;
  teams: number | null;
  teams_equal_people: boolean;
  events: number | null;
  colleges: number | null;
  excluded_summary_sheets: string[];
}

export interface StoryChartDatum {
  label: string;
  value: number;
  pct?: number;
  secondary_value?: number;
}

export interface StoryFinding {
  id: string;
  title: string;
  sentence: string;
  chart_type: "horizontal_bar" | "vertical_bar" | "grouped_bar";
  primary_label: string;
  secondary_label?: string | null;
  show_legend: boolean;
  show_pct?: boolean;
  data: StoryChartDatum[];
}

export interface StoryResponse {
  totals: StoryTotals;
  findings: StoryFinding[];
  is_event_dataset: boolean;
}
