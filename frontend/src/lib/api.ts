import type {
  AggFunc,
  CollegeAliasResponse,
  ColumnClass,
  CsvParseOptions,
  EventInsightsResponse,
  ExplorerFilter,
  ExplorerResponse,
  OrgResolverResponse,
  OverviewResponse,
  SchemaResponse,
  UploadSession,
} from "./types";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:8000";

async function parseError(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (body && typeof body.detail === "string") {
      return body.detail;
    }
  } catch {
    // ignore json parse failure
  }
  return `Request failed with status ${res.status}`;
}

export async function uploadFile(file: File, previewCsv = true): Promise<UploadSession> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${API_BASE}/api/upload?preview=${previewCsv ? "true" : "false"}`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return res.json();
}

export async function reparseCsv(
  sessionId: string,
  options: CsvParseOptions
): Promise<UploadSession> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/reparse-csv`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function endSession(sessionId: string): Promise<void> {
  await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
}

export function endSessionBeacon(sessionId: string): void {
  const url = `${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/end`;
  if (typeof navigator !== "undefined" && navigator.sendBeacon) {
    navigator.sendBeacon(url);
    return;
  }
  fetch(url, { method: "POST", keepalive: true }).catch(() => {});
}

export async function getSchema(sessionId: string): Promise<SchemaResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/schema`);
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function updateSchema(
  sessionId: string,
  payload: {
    column_updates?: Array<{
      table: string;
      column: string;
      type?: ColumnClass;
      mask_by_default?: boolean;
      semantic_role?: string;
    }>;
    rollup_overrides?: Record<string, boolean>;
    ignored_relationships?: string[];
    add_relationship?: {
      from_table: string;
      from_column: string;
      to_table: string;
      to_column: string;
      type: "foreign_key" | "shared_entity";
    };
    reset_overrides?: boolean;
  }
): Promise<SchemaResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/schema`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function getOverview(sessionId: string, table?: string): Promise<OverviewResponse> {
  const qs = table ? `?table=${encodeURIComponent(table)}` : "";
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/overview${qs}`);
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function getEventInsights(sessionId: string): Promise<EventInsightsResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/event-insights`);
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function exploreTable(
  sessionId: string,
  payload: {
    table: string;
    search?: string;
    filters?: ExplorerFilter[];
    sort_by?: string;
    sort_dir?: "asc" | "desc";
    group_by?: string;
    agg_column?: string;
    agg_func?: AggFunc;
    page?: number;
    page_size?: number;
    mask_pii?: boolean;
  }
): Promise<ExplorerResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/explore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export function getPdfReportUrl(sessionId: string): string {
  return `${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/export/pdf`;
}

export async function getCollegeAliases(sessionId: string): Promise<CollegeAliasResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/college-aliases`);
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function updateCollegeAliases(
  sessionId: string,
  payload: {
    confirm_aliases?: Record<string, string>;
    remove_variants?: string[];
    dismiss_suggestion_ids?: string[];
    reset?: boolean;
  }
): Promise<CollegeAliasResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/college-aliases`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function getOrgResolver(sessionId: string): Promise<OrgResolverResponse> {
  const res = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/org-resolver`);
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function postOrgDecision(
  sessionId: string,
  payload: {
    action: "accept" | "reject" | "rename" | "split" | "undo" | "reset";
    original?: string;
    canonical?: string;
  }
): Promise<OrgResolverResponse> {
  const res = await fetch(
    `${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/org-resolver/decision`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function getAliasesYaml(): Promise<{ yaml_text: string }> {
  const res = await fetch(`${API_BASE}/api/org-resolver/aliases-yaml`);
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function saveAliasesYaml(yaml_text: string): Promise<{ saved: boolean; yaml_text: string }> {
  const res = await fetch(`${API_BASE}/api/org-resolver/aliases-yaml`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ yaml_text }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export { API_BASE };
