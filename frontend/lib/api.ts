export const API = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4000";
export async function api(path: string, init: RequestInit = {}) {
  const response = await fetch(`${API}/api${path}`, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...init.headers },
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(data.error || `HTTP ${response.status}`), {
      status: response.status,
    });
  return data;
}
export type SafetyEvent = {
  id: string;
  seq: number;
  session_id: string | null;
  source: string;
  type: string;
  severity: string;
  observed_at: string;
  created_at: string;
  status: string;
  rule: string;
  model_version: string | null;
  confidence: number | null;
  measurements: Record<string, unknown>;
  location: any;
  evidence: any;
};
export type Snapshot = {
  events: SafetyEvent[];
  sessions: any[];
  unread: number;
  location: any;
  vehicleGps: any;
  retention_days: number;
};
export const time = (value?: string | null) =>
  value ? new Date(value).toLocaleString() : "Unavailable";
