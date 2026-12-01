import type { Server } from "socket.io";
import { db, now, persistEvent } from "./store.js";
type Job = { session: any; image: string; observed_at: string; queued: number };
const pending = new Map<string, Job>();
export const runtime = new Map<string, any>();
let working = false;
const lastStored = new Map<string, number>();
let io: Server;
export function connectWorker(server: Server) {
  io = server;
}
export function cancelSession(session: string) {
  pending.delete(session);
  runtime.delete(session);
  lastStored.delete(session);
}
export function enqueue(job: Omit<Job, "queued">) {
  if (pending.size >= 8 && !pending.has(job.session.id)) return false;
  // Latest-frame mailbox: replace pending work rather than growing video latency.
  pending.set(job.session.id, { ...job, queued: Date.now() });
  void drain();
  return true;
}
async function drain() {
  if (working) return;
  working = true;
  try {
    while (pending.size) {
      const [key, job] = pending.entries().next().value!;
      pending.delete(key);
      const started = Date.now();
      if (started - Date.parse(job.observed_at) > 5000) continue;
      try {
        const response = await fetch(
          `${process.env.INFERENCE_URL || "http://127.0.0.1:8101"}/process`,
          {
            method: "POST",
            signal: AbortSignal.timeout(8000),
            headers: {
              "Content-Type": "application/json",
              "X-Service-Token": process.env.INFERENCE_TOKEN || "",
            },
            body: JSON.stringify({
              session_id: key,
              kind: job.session.kind,
              image: job.image,
              observed_at: job.observed_at,
              config: job.session.config,
            }),
          },
        );
        if (!response.ok) throw new Error(`Inference HTTP ${response.status}`);
        const result: any = await response.json();
        if (
          !db
            .prepare(
              "SELECT id FROM monitoring_sessions WHERE id=? AND ended_at IS NULL",
            )
            .get(key)
        )
          continue;
        // Discard delayed results; a disconnected source cannot remain normal.
        const latency = Date.now() - Date.parse(job.observed_at);
        if (latency > 5000)
          throw new Error("Frame delayed beyond 5 seconds; result discarded");
        const sample = {
          ...result,
          observed_at: job.observed_at,
          completed_at: now(),
          latency_ms: latency,
          inference_ms: Date.now() - started,
          queue_ms: started - job.queued,
        };
        // Emit every processed frame, but store historical physiology at 2Hz.
        // Events keep their exact evidence timestamp and are always persisted.
        if (
          Date.now() - (lastStored.get(key) || 0) >= 500 ||
          result.events?.length
        ) {
          db.prepare(
            "INSERT INTO readings(session_id,observed_at,result) VALUES(?,?,?)",
          ).run(key, job.observed_at, JSON.stringify(sample));
          db.prepare(
            "DELETE FROM readings WHERE session_id=? AND id NOT IN (SELECT id FROM readings WHERE session_id=? ORDER BY id DESC LIMIT 300)",
          ).run(key, key);
          lastStored.set(key, Date.now());
        }
        runtime.set(key, {
          status: "receiving",
          updated_at: now(),
          result: sample,
        });
        for (const candidate of result.events || []) {
          const event = persistEvent({
            vehicle: job.session.vehicle_id,
            session: key,
            source: job.session.source,
            type: candidate.type,
            severity: candidate.severity,
            observed: candidate.observed_at || job.observed_at,
            rule: candidate.rule,
            model: result.model_version,
            confidence: candidate.confidence,
            measurements: candidate.measurements || {},
            evidence: {
              frame_timestamp: candidate.observed_at || job.observed_at,
              face_frame_timestamp: job.observed_at,
              detection_frame_timestamp: result.detection_timestamp ?? null,
              boxes: result.detections || [],
              raw_video_retained: false,
            },
          });
          if (event) io?.to(job.session.vehicle_id).emit("event", event);
        }
        io?.to(job.session.vehicle_id).emit("reading", {
          session_id: key,
          ...sample,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Inference failed";
        runtime.set(key, {
          status: "unavailable",
          updated_at: now(),
          error: message,
        });
        io?.to(job.session.vehicle_id).emit("component", {
          session_id: key,
          status: "unavailable",
          error: message,
        });
        console.error(
          JSON.stringify({
            component: "inference",
            session: key,
            error: message,
            at: now(),
          }),
        );
      }
    }
  } finally {
    working = false;
  }
}
