import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
export function openStore(
  path = process.env.SQLITE_PATH ||
    resolve(process.cwd(), "data/guardian.sqlite"),
) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
  );
  const candidates = [
    "../migrations/001_operational.sql",
    "../../migrations/001_operational.sql",
  ].map((p) => fileURLToPath(new URL(p, import.meta.url)));
  const migration = candidates.find((p) => existsSync(p));
  if (!migration) throw new Error("Operational database migration missing");
  db.exec(readFileSync(migration, "utf8"));
  return db;
}
export const db = openStore();
export const now = () => new Date().toISOString();
export const id = () => randomUUID();
export function unpack(row: any) {
  if (!row) return row;
  const result = { ...row };
  for (const key of [
    "measurements",
    "location",
    "evidence",
    "config",
    "result",
  ])
    if (typeof result[key] === "string") result[key] = JSON.parse(result[key]);
  return result;
}
export function ownsVehicle(user: string, vehicle: string) {
  return !!db
    .prepare("SELECT id FROM vehicles WHERE id=? AND user_id=?")
    .get(vehicle, user);
}
export function ownedSession(user: string, session: string) {
  return unpack(
    db
      .prepare(
        "SELECT s.* FROM monitoring_sessions s JOIN vehicles v ON v.id=s.vehicle_id WHERE s.id=? AND v.user_id=?",
      )
      .get(session, user),
  );
}
export function persistEvent(
  input: {
    vehicle: string;
    session: string | null;
    source: string;
    type: string;
    severity: string;
    observed: string;
    rule: string;
    model?: string;
    confidence?: number;
    measurements: object;
    evidence: object;
  },
  store = db,
) {
  const duplicate = store
    .prepare(
      "SELECT id FROM events WHERE session_id IS ? AND vehicle_id=? AND source=? AND type=? AND created_at>? ORDER BY seq DESC LIMIT 1",
    )
    .get(
      input.session,
      input.vehicle,
      input.source,
      input.type,
      new Date(Date.now() - 30000).toISOString(),
    );
  if (duplicate) return null;
  const location: any = store
    .prepare(
      "SELECT * FROM locations WHERE vehicle_id=? AND source='vehicle_gps' AND observed_at<=? AND observed_at>=? ORDER BY id DESC LIMIT 1",
    )
    .get(
      input.vehicle,
      input.observed,
      new Date(Date.parse(input.observed) - 10000).toISOString(),
    );
  const eventId = id();
  store
    .prepare(
      "INSERT INTO events(id,vehicle_id,session_id,source,type,severity,observed_at,created_at,rule,model_version,confidence,measurements,location,evidence) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      eventId,
      input.vehicle,
      input.session,
      input.source,
      input.type,
      input.severity,
      input.observed,
      now(),
      input.rule,
      input.model || null,
      input.confidence ?? null,
      JSON.stringify(input.measurements),
      location
        ? JSON.stringify({
            ...location,
            meaning: "observing vehicle position; hazard position unknown",
          })
        : null,
      JSON.stringify(input.evidence),
    );
  return unpack(store.prepare("SELECT * FROM events WHERE id=?").get(eventId));
}
export function retain() {
  const days = Math.max(
    1,
    Math.min(365, Number(process.env.RETENTION_DAYS) || 7),
  );
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  db.prepare("DELETE FROM events WHERE created_at<?").run(cutoff);
  db.prepare("DELETE FROM readings WHERE observed_at<?").run(cutoff);
  db.prepare("DELETE FROM locations WHERE observed_at<?").run(cutoff);
  db.prepare("DELETE FROM auth_sessions WHERE expires_at<?").run(now());
}
