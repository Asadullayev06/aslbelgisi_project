import type {
  SharedPoolSummary, AdminUser, BoxContents, LoginEventRow, ProjectSummary, ScanResponse, ScanBatchResponse, ScanEventOut,
  ScanState, SearchResponse, SubmitResponse, ValidateResult,
  StockRegisterResp, StockStatusResp, StockResultResp, StockVerifyResp,
  InspectorLookupResp,
  KmParseResp, SsccParseResp, ModListResp, CustomAggRunResp, CustomAggRunBody,
  AnalysisResult, AslCompany,
  ReportState, ReportScanBatchResult,
  BoxCheckState, BoxCheckScanBatchOut,
  BoxCheckProjectSummary, BoxCheckProjectState,
} from "./types";

// Called when any request comes back 401 so the shell can bounce to login.
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

/** Stable per-browser UUID used to identify a device across logins.
 *  Persists in localStorage; falls back to session-scoped when storage
 *  is unavailable (private mode, permissions). */
const DEVICE_KEY = "mav2.device_id";
function makeUUID(): string {
  const c = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // fallback for older browsers
  return "dev-" + Math.random().toString(36).slice(2) + "-" + Date.now().toString(36);
}
export function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) { id = makeUUID(); localStorage.setItem(DEVICE_KEY, id); }
    return id;
  } catch {
    return "no-storage";
  }
}

/** `timeoutMs` is opt-in per call. Do NOT make it a global default: the ASL
 *  submit legitimately runs for minutes on a large project. */
async function req<T>(path: string, init: RequestInit = {},
                      timeoutMs?: number): Promise<T> {
  let ctl: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs) {
    ctl = new AbortController();
    timer = setTimeout(() => ctl!.abort(), timeoutMs);
  }
  let res: Response;
  try {
    const headers = init.body instanceof FormData
      ? { ...(init.headers || {}) }
      : { "Content-Type": "application/json", ...(init.headers || {}) };
    res = await fetch(path, {
      credentials: "include",   // send/receive the auth cookie
      headers,
      ...init,
      ...(ctl ? { signal: ctl.signal } : {}),
    });
  } catch (e: any) {
    // An abort on a weak link is a transient fault — mark it retryable so the
    // scan queue treats it like any other network blip.
    if (e?.name === "AbortError") {
      throw Object.assign(new Error("javob kelmadi (timeout)"), { status: 0 });
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    onUnauthorized?.();
  }
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (j.detail) msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    } catch { /* ignore */ }
    // Carry the status so callers can tell a retryable server/network fault
    // (5xx) from a decision the server actually made (4xx).
    throw Object.assign(new Error(msg), { status: res.status });
  }
  if (res.status === 204) return undefined as unknown as T;
  return (await res.json()) as T;
}

export const api = {
  kmUtilisationSubmit: (body: { inn: string; api_key: string; product_group: string; business_place_id: number; release_type: string; manufacturer_country: string; production_date?: string; expiration_date?: string; series_number: string; production_order_id: string; codes: string[] }) => req<{ reportId: string }>("/api/km-utilisation", { method: "POST", body: JSON.stringify(body) }),
  kmUtilisationStatus: (body: { inn: string; api_key: string; report_id: string }) => req<unknown>("/api/km-utilisation/status", { method: "POST", body: JSON.stringify(body) }),
  kmOrderVerify: (body: { inn: string; api_key: string }) => req<{ ok: boolean }>("/api/km-orders/verify", { method: "POST", body: JSON.stringify(body) }),
  kmOrderCreate: (body: { inn: string; api_key: string; product_group: string; release_method_type: string; business_place_id?: number; po_number: string; products: { gtin: string; quantity: number; cis_type: string }[] }) => req<{ order_id: string }>("/api/km-orders", { method: "POST", body: JSON.stringify(body) }),
  kmOrderStatus: (body: { inn: string; api_key: string; order_id: string }) => req<{ orders: any; suborders: any }>("/api/km-orders/status", { method: "POST", body: JSON.stringify(body) }),
  kmOrderSearch: (body: { inn: string; api_key: string; po_number: string; product_group: string }) => req<{ orderInfos: { orderId: string; orderStatus: string; poNumber?: string; createDate?: string }[] }>("/api/km-orders/search", { method: "POST", body: JSON.stringify(body) }),
  kmOrderReceive: (body: { inn: string; api_key: string; order_id: string; gtin: string; quantity: number; last_pack_id: string }) => req<{ packId: string; codes: string[] }>("/api/km-orders/receive", { method: "POST", body: JSON.stringify(body) }),
  // auth
  me:     () => req<{ id: number; username: string; role: string }>("/api/auth/me"),
  login:  (username: string, password: string) =>
    req<{ id: number; username: string; role: string }>(
      "/api/auth/login",
      { method: "POST", body: JSON.stringify({
          username, password, device_id: getDeviceId(),
        }) },
    ),
  logout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  // projects
  listProjects: (opts: { status?: string; mode?: "aggregation" | "inventory" | "reporting" | "box_check" } = {}) => {
    const p = new URLSearchParams();
    if (opts.status) p.set("status", opts.status);
    if (opts.mode)   p.set("mode",   opts.mode);
    const qs = p.toString();
    return req<ProjectSummary[]>("/api/projects" + (qs ? `?${qs}` : ""));
  },

  getProject: (id: number) => req<ScanState>(`/api/projects/${id}`),

  sharedPool: (id: number) => req<SharedPoolSummary>(`/api/projects/${id}/shared-pool`),
  createSharedProject: (body: {
    name: string; product_name: string; total_boxes: number; per_box: number; total_km: number;
    series_plans: { series: string; total_boxes: number; km_quantity: number; has_loose: boolean; loose_qty: number }[];
    km_codes_text: string; box_codes_text: string;
  }) => req<ProjectSummary[]>("/api/projects/shared-batch", { method: "POST", body: JSON.stringify(body) }),
  createProject: (body: {
    shared_pool?: boolean; shared_pool_id?: number;
    name: string; product_name: string; total_boxes: number; per_box: number;
    has_loose: boolean; loose_qty: number;
    series: string;
    km_codes_text: string; box_codes_text: string;
    business_place_id?: string; production_order_id?: string;
  }) => req<ScanState>("/api/projects", { method: "POST", body: JSON.stringify(body) }),

  /** Create ONE inventory series (= one project), grouped by (name, product)
   *  like aggregation. Each series picks its own mode: manual manifest
   *  (km_codes_text) or ASL ownership check (asl_check_*). */
  createInventoryProject: (body: {
    name: string; product_name: string; series_name: string;
    km_codes_text?: string;
    asl_check_enabled?: boolean;
    asl_check_inn?: string;
    asl_check_api_key?: string;
  }) => req<ScanState>("/api/projects/inventory",
                       { method: "POST", body: JSON.stringify(body) }),

  boxContents: (projectId: number, boxId: number) =>
    req<BoxContents>(`/api/projects/${projectId}/boxes/${boxId}/contents`),

  /** Inventory-only XLSX. Server sends a proper .xlsx binary; we hand the
   *  raw Blob to the caller which then triggers the browser download. */
  inventoryExport: async (projectId: number): Promise<Blob> => {
    const r = await fetch(`/api/projects/${projectId}/inventory-export`,
                          { credentials: "include" });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return r.blob();
  },

  /** Aggregation XLSX — every scanned KM with its box + state. Read-only on
   *  the server, so it's safe to download mid-scan. */
  aggExport: async (projectId: number): Promise<{ blob: Blob; filename: string }> => {
    const r = await fetch(`/api/projects/${projectId}/agg-export`,
                          { credentials: "include" });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    const cd = r.headers.get("Content-Disposition") || "";
    const m = /filename="?([^";]+)"?/i.exec(cd);
    return { blob: await r.blob(), filename: m ? m[1] : `agregatsiya-${projectId}.xlsx` };
  },

  // ── Reporting module ────────────────────────────────────
  /** Admin only. */
  reportingCreate: (body: {
    name: string; product_name: string; series_name: string;
    report_kind: "km" | "sscc" | "mixed";
  }) =>
    req<{ id: number; name: string; product_name: string; series: string; report_kind: string }>(
      "/api/reporting/projects",
      { method: "POST", body: JSON.stringify(body) }),
  reportingGet: (projectId: number) =>
    req<ReportState>(`/api/reporting/projects/${projectId}`),
  reportingScan: (projectId: number, codes: string[]) =>
    req<ReportScanBatchResult>(`/api/reporting/projects/${projectId}/scan`,
      { method: "POST", body: JSON.stringify({ codes }) }),
  reportingDeleteScan: (projectId: number, scanId: number) =>
    req<ReportState>(`/api/reporting/projects/${projectId}/scans/${scanId}`,
      { method: "DELETE" }),
  /** Excel export — filename comes from Content-Disposition; caller reads
   *  it via getResponseFilename below and saves the Blob under that name. */
  reportingExport: async (projectId: number): Promise<{ blob: Blob; filename: string }> => {
    const r = await fetch(`/api/reporting/projects/${projectId}/export`,
                          { credentials: "include" });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    const cd = r.headers.get("Content-Disposition") || "";
    // RFC 5987 filename*=UTF-8''... beats the plain filename=".."
    let filename = "report.xlsx";
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    if (star) filename = decodeURIComponent(star[1]);
    else {
      const plain = /filename="?([^";]+)"?/i.exec(cd);
      if (plain) filename = plain[1];
    }
    return { blob: await r.blob(), filename };
  },

  certificationList: () => req<any[]>("/api/certification/projects"),
  certificationCreate: (product_name: string) =>
    req<any>("/api/certification/projects", { method: "POST", body: JSON.stringify({ product_name }) }),
  certificationUploadAct: async (id: number, file: File) => {
    const fd = new FormData(); fd.append("file", file);
    return req<any>(`/api/certification/projects/${id}/act`, { method: "POST", body: fd });
  },
  certificationAddSeries: (id: number, series: string, codes_text: string) =>
    req<any>(`/api/certification/projects/${id}/series`, { method: "POST", body: JSON.stringify({ series, codes_text }) }),
  certificationUploadCodes: async (seriesId: number, file: File) => {
    const fd = new FormData(); fd.append("file", file);
    return req<any>(`/api/certification/series/${seriesId}/upload`, { method: "POST", body: fd });
  },
  certificationExport: async (seriesId: number): Promise<Blob> => {
    const r = await fetch(`/api/certification/series/${seriesId}/export`, { credentials: "include" });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return r.blob();
  },

  // SSCC / internal box label generator
  ssccPreview: (body: { product_name: string; company_inn: string;
                        lot_series: string; num_boxes: number }) =>
    req<{ codes_20: string[]; codes_7: string[]; count: number }>(
      "/api/sscc/preview",
      { method: "POST", body: JSON.stringify(body) }),
  ssccXlsx20: async (body: { product_name: string; company_inn: string;
                             lot_series: string; num_boxes: number }): Promise<Blob> => {
    const r = await fetch("/api/sscc/xlsx-20", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try { const j = await r.json(); if (j.detail) msg = String(j.detail); } catch {}
      throw new Error(msg);
    }
    return r.blob();
  },
  ssccXlsx7: async (body: { product_name: string; company_inn: string;
                            lot_series: string; num_boxes: number }): Promise<Blob> => {
    const r = await fetch("/api/sscc/xlsx-7", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try { const j = await r.json(); if (j.detail) msg = String(j.detail); } catch {}
      throw new Error(msg);
    }
    return r.blob();
  },

  // BarTender CSV generator
  bartenderPreview: async (file: File) => {
    const fd = new FormData(); fd.append("file", file);
    const r = await fetch("/api/bartender/preview",
      { method: "POST", body: fd, credentials: "include" });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try { const j = await r.json(); if (j.detail) msg = String(j.detail); } catch {}
      throw new Error(msg);
    }
    return (await r.json()) as {
      total: number; first: string[];
      short_count: number; short_sample: [number, string][];
    };
  },
  bartenderGenerate: async (file: File): Promise<Blob> => {
    const fd = new FormData(); fd.append("file", file);
    const r = await fetch("/api/bartender/generate",
      { method: "POST", body: fd, credentials: "include" });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try { const j = await r.json(); if (j.detail) msg = String(j.detail); } catch {}
      throw new Error(msg);
    }
    return r.blob();
  },

  // Admin — project edit/delete
  updateProject: (id: number, patch: {
    name?: string; product_name?: string; series?: string;
    business_place_id?: string; production_order_id?: string;
  }) => req<ScanState>(`/api/projects/${id}`,
                       { method: "PATCH", body: JSON.stringify(patch) }),
  deleteProject: (id: number) =>
    req<void>(`/api/projects/${id}`, { method: "DELETE" }),

  // Admin — users
  listUsers: () => req<AdminUser[]>("/api/users"),
  createUser: (body: { username: string; password: string; role: "admin" | "operator" }) =>
    req<AdminUser>("/api/users", { method: "POST", body: JSON.stringify(body) }),
  updateUser: (id: number, patch: {
    username?: string; password?: string;
    role?: "admin" | "operator"; is_active?: boolean;
  }) => req<AdminUser>(`/api/users/${id}`,
                       { method: "PATCH", body: JSON.stringify(patch) }),
  deleteUser: (id: number) =>
    req<void>(`/api/users/${id}`, { method: "DELETE" }),
  loginEvents: (opts: { limit?: number; only_success?: boolean } = {}) => {
    const p = new URLSearchParams();
    if (opts.limit != null) p.set("limit", String(opts.limit));
    if (opts.only_success != null) p.set("only_success", String(opts.only_success));
    const qs = p.toString();
    return req<LoginEventRow[]>("/api/users/login-events" + (qs ? "?" + qs : ""));
  },

  parseFile: async (kind: "km" | "box", file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch(`/api/projects/parse-file?kind=${kind}`,
                          { method: "POST", body: fd });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return (await r.json()) as { kind: string; codes: string[]; warnings: string[]; count: number };
  },

  scan: (projectId: number, code: string, attempt = 1) =>
    req<ScanResponse>(`/api/projects/${projectId}/scan`,
                      { method: "POST", body: JSON.stringify({ code, attempt }) }),
  /** Whole burst in one round-trip — see the queue in Scan.tsx.
   *  Timed out so a half-open connection fails fast and gets retried instead
   *  of hanging the queue; re-delivery is safe because of `attempt`. */
  scanBatch: (projectId: number, codes: string[], attempt = 1, timeoutMs = 20000) =>
    req<ScanBatchResponse>(`/api/projects/${projectId}/scan-batch`,
                           { method: "POST", body: JSON.stringify({ codes, attempt }) },
                           timeoutMs),
  scanEvents: (projectId: number, level?: string, limit = 200) =>
    req<ScanEventOut[]>(`/api/projects/${projectId}/scan-events`
      + `?limit=${limit}` + (level ? `&level=${level}` : "")),
  undo: (projectId: number) =>
    req<ScanResponse>(`/api/projects/${projectId}/undo`, { method: "POST" }),
  discard: (projectId: number) =>
    req<ScanResponse>(`/api/projects/${projectId}/discard`, { method: "POST" }),
  setLooseMode: (projectId: number, on: boolean) =>
    req<ScanResponse>(`/api/projects/${projectId}/loose-mode`,
                      { method: "POST", body: JSON.stringify({ on }) }),
  deleteBox: (projectId: number, boxId: number) =>
    req<ScanResponse>(`/api/projects/${projectId}/boxes/${boxId}`, { method: "DELETE" }),
  /** Admin surgical fix: pluck one KM out of a closed box; it returns to
   *  pending in the pool. Refused when the project is submitting/submitted. */
  removeCodeFromBox: (projectId: number, boxId: number, kmCode: string) =>
    req<ScanResponse>(`/api/projects/${projectId}/boxes/${boxId}/remove-code`,
      { method: "POST", body: JSON.stringify({ km_code: kmCode }) }),
  /** Admin: delete a KM pool row that was uploaded but never scanned.
   *  Concurrency-safe — a scanner claiming the same code wins the race. */
  deletePendingKm: (projectId: number, kmCode: string) =>
    req<ScanResponse>(`/api/projects/${projectId}/pending-km/delete`,
      { method: "POST", body: JSON.stringify({ km_code: kmCode }) }),
  analyzeProject: (projectId: number) =>
    req<AnalysisResult>(`/api/projects/${projectId}/analyze`, { method: "POST" }),

  validate: (projectId: number) =>
    req<ValidateResult>(`/api/projects/${projectId}/validate`, { method: "POST" }),
  submit: (projectId: number, body: {
    api_key?: string; inn?: string;
    business_place_id?: string; production_order_id?: string;
  }) =>
    req<SubmitResponse>(`/api/projects/${projectId}/submit`,
                        { method: "POST", body: JSON.stringify({
                            api_key: body.api_key || null,
                            inn: body.inn || "",
                            business_place_id: body.business_place_id || "",
                            production_order_id: body.production_order_id || "",
                          }) }),
  /** Re-send a project that's already in 'submitted' state, e.g. after the
   *  first send used the wrong company's credentials. Server-side guard
   *  refuses anything not currently 'submitted'. */
  resubmit: (projectId: number, body: {
    api_key?: string; inn?: string;
    business_place_id?: string; production_order_id?: string;
  }) =>
    req<SubmitResponse>(`/api/projects/${projectId}/resubmit`,
                        { method: "POST", body: JSON.stringify({
                            api_key: body.api_key || null,
                            inn: body.inn || "",
                            business_place_id: body.business_place_id || "",
                            production_order_id: body.production_order_id || "",
                          }) }),

  // Saved ASL company credentials (the INN + API key keeper)
  aslCompanies: () => req<AslCompany[]>("/api/asl-companies"),
  aslCompanyCreate: (body: { name: string; inn: string; api_key: string }) =>
    req<AslCompany>("/api/asl-companies",
      { method: "POST", body: JSON.stringify(body) }),
  aslCompanyUpdate: (id: number, body: { name?: string; inn?: string; api_key?: string }) =>
    req<AslCompany>(`/api/asl-companies/${id}`,
      { method: "PATCH", body: JSON.stringify(body) }),
  aslCompanyDelete: (id: number) =>
    req<void>(`/api/asl-companies/${id}`, { method: "DELETE" }),

  // ── Box-check module — audit a physical box against ASL's records ──
  /** Admin only — create one Quti tekshiruvi series (project). */
  boxCheckCreateProject: (body: {
    name: string; product_name: string; series_name: string;
    inn: string; api_key: string;
  }) => req<BoxCheckProjectSummary>("/api/box-check/projects",
    { method: "POST", body: JSON.stringify(body) }),
  /** Load the project + all audits under it. */
  boxCheckGetProject: (projectId: number) =>
    req<BoxCheckProjectState>(`/api/box-check/projects/${projectId}`),
  /** Admin only — rotate the project's ASL credentials (verified server-side). */
  boxCheckUpdateCredentials: (projectId: number, body: { inn: string; api_key: string }) =>
    req<BoxCheckProjectSummary>(`/api/box-check/projects/${projectId}/credentials`,
      { method: "PATCH", body: JSON.stringify(body) }),
  /** Open a new box audit under a project — scans the SSCC, ASL returns children. */
  boxCheckStart: (projectId: number, sscc: string) =>
    req<BoxCheckState>(`/api/box-check/projects/${projectId}/scan-box`,
      { method: "POST", body: JSON.stringify({ sscc }) }, 60000),
  boxCheckGet: (id: number) =>
    req<BoxCheckState>(`/api/box-check/${id}`),
  boxCheckScan: (id: number, codes: string[]) =>
    req<BoxCheckScanBatchOut>(`/api/box-check/${id}/scan`,
      { method: "POST", body: JSON.stringify({ codes }) }, 30000),
  boxCheckClose: (id: number) =>
    req<BoxCheckState>(`/api/box-check/${id}/close`, { method: "POST" }),
  boxCheckReopen: (id: number) =>
    req<BoxCheckState>(`/api/box-check/${id}/reopen`, { method: "POST" }),
  boxCheckDelete: (id: number) =>
    req<void>(`/api/box-check/${id}`, { method: "DELETE" }),

  // GTIN stock (Ostatok)
  stockVerify: (inn: string, api_key: string) =>
    req<StockVerifyResp>("/api/gtin-stock/verify",
      { method: "POST", body: JSON.stringify({ inn, api_key }) }),
  stockRegister: (body: {
    inn: string; api_key: string; gtin: string;
    package_types: string[]; statuses: string[];
    emission_types: string[]; release_methods: string[];
    product_series: string;
    /** YYYY-MM-DD. ASL caps an export at ~10MB and has NO pagination, so
     *  narrowing the emission-date window is the only way to slice a big
     *  GTIN. The page bisects on this when an export returns status ERROR. */
    emission_date_from?: string;
    emission_date_to?: string;
  }) =>
    req<StockRegisterResp>("/api/gtin-stock/register",
      { method: "POST", body: JSON.stringify(body) }),
  stockStatus: (export_id: string, api_key: string) =>
    req<StockStatusResp>(
      `/api/gtin-stock/exports/${export_id}/status?api_key=${encodeURIComponent(api_key)}`),
  stockResult: (export_id: string, api_key: string, product_series: string) =>
    req<StockResultResp>(`/api/gtin-stock/exports/${export_id}/result`,
      { method: "POST", body: JSON.stringify({ api_key, product_series }) }),
  /** 9.3 method — unpack every transport code from the export into its
   *  consumption KMs. Returns only a flat KM code list. */
  /** Step 1 of km-only: the raw code strings from a TRANSPORT-code export. */
  stockExportCodes: (export_id: string, api_key: string, product_series: string) =>
    req<{ ok: boolean; export_id: string; codes: string[];
          transport_count: number; unit_count: number; error: string }>(
      `/api/gtin-stock/exports/${export_id}/codes`,
      { method: "POST", body: JSON.stringify({ api_key, product_series }) }),
  /** Step 2 of km-only: expand a BATCH of transport codes via 9.3.
   *  Server caps the batch at 25 so one request can't hit a gateway timeout. */
  stockExpandCodes: (api_key: string, inn: string, codes: string[]) =>
    req<{ ok: boolean; km_codes: string[]; warnings: string[]; error: string }>(
      "/api/gtin-stock/expand-codes",
      { method: "POST", body: JSON.stringify({ api_key, inn, codes }) },
      120000),
  stockKmOnly: (export_id: string, api_key: string, inn: string, product_series: string) =>
    req<{ ok: boolean; export_id: string; km_codes: string[];
          row_count: number; transport_count: number;
          warnings: string[]; fetched_at: string; error: string }>(
      `/api/gtin-stock/exports/${export_id}/km-only`,
      { method: "POST", body: JSON.stringify({ api_key, inn, product_series }) }),

  // Inspector — chunked by the caller; cap each request so a stalled chunk
  // aborts and surfaces an error instead of hanging past the proxy timeout.
  inspectorLookup: (inn: string, api_key: string, codes: string[]) =>
    req<InspectorLookupResp>("/api/inspector/lookup",
      { method: "POST", body: JSON.stringify({ inn, api_key, codes }) },
      90000),

  // Custom aggregation
  customParseKm: async (file: File, validate_medicine: boolean) => {
    const fd = new FormData(); fd.append("file", file);
    const r = await fetch(`/api/custom-agg/parse-km?validate_medicine=${validate_medicine}`,
      { method: "POST", body: fd, credentials: "include" });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return (await r.json()) as KmParseResp;
  },
  customParseSscc: async (file: File) => {
    const fd = new FormData(); fd.append("file", file);
    const r = await fetch("/api/custom-agg/parse-sscc",
      { method: "POST", body: fd, credentials: "include" });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return (await r.json()) as SsccParseResp;
  },
  customModList: (inn: string, api_key: string) =>
    req<ModListResp>("/api/custom-agg/mod-list",
      { method: "POST", body: JSON.stringify({ inn, api_key }) }),
  customRun: (body: CustomAggRunBody) =>
    req<CustomAggRunResp>("/api/custom-agg/run",
      { method: "POST", body: JSON.stringify(body) }),

  // Kod qidiruv — searches submitted projects only.
  searchCodes: (codes: string[]) =>
    req<SearchResponse>("/api/search",
      { method: "POST", body: JSON.stringify({ codes }) }),
  /** Same query, delivered as an .xlsx blob. Uses fetch directly because req
   *  parses JSON and this response is a spreadsheet. */
  searchExport: async (codes: string[]): Promise<Blob> => {
    const r = await fetch("/api/search/export", {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codes }),
    });
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return r.blob();
  },
};
