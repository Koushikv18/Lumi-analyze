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
}

export interface UploadSession {
  session_id: string;
  filename: string;
  format: string;
  file_size_bytes: number;
  table_count: number;
  total_rows: number;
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
}

export interface InferredRelationship {
  id: string;
  type: "rollup_subset" | "foreign_key" | "shared_entity";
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
  relationships: InferredRelationship[];
  rollup_tables: RollupTableInfo[];
}
