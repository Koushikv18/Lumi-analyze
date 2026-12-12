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
