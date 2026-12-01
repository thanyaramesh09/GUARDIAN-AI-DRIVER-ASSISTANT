import { Router } from "express";
import { z } from "zod";
import {
  db,
  id,
  now,
  ownsVehicle,
  ownedSession,
  unpack,
  persistEvent,
  retain,
} from "../store.js";
import { requireAuth } from "../middleware/auth.js";
import { enqueue, cancelSession, runtime } from "../worker.js";
import type { Server } from "socket.io";
export function resources(io: Server) {
  const r = Router();
  r.use(requireAuth);
  const vehicle = (req: any, res: any, next: any) => {
    if (!ownsVehicle(res.locals.user, req.params.vehicle))
      return res.status(404).json({ error: "Vehicle not found" });
    next();
  };
  const session = (req: any, res: any, next: any) => {
    const s = ownedSession(res.locals.user, req.params.session);
    if (!s) return res.status(404).json({ error: "Session not found" });
    res.locals.session = s;
    next();
  };
  r.get("/vehicles", (_req, res) =>
    res.json(
      db.prepare("SELECT * FROM vehicles WHERE user_id=?").all(res.locals.user),
    ),
  );
  r.get("/vehicles/:vehicle/snapshot", vehicle, (req, res) => {
    retain();
    const sessions = db
      .prepare(
        "SELECT * FROM monitoring_sessions WHERE vehicle_id=? ORDER BY started_at DESC LIMIT 100",
      )
      .all(req.params.vehicle)
      .map((row: any) => {
        const reading: any = db
          .prepare(
            "SELECT * FROM readings WHERE session_id=? ORDER BY id DESC LIMIT 1",
          )
          .get(row.id);
        const live = runtime.get(row.id);
        const stale =
          !reading || Date.now() - Date.parse(reading.observed_at) > 5000;
        return {
          ...unpack(row),
          latest:
            !row.ended_at && live?.result
              ? live.result
              : reading
                ? unpack(reading).result
                : null,
          health: row.ended_at
            ? "stopped"
            : live?.status === "unavailable"
              ? "unavailable"
              : stale
                ? "stale"
                : "receiving",
          error: live?.error,
        };
      });
    const events = db
      .prepare(
        "SELECT * FROM events WHERE vehicle_id=? ORDER BY seq DESC LIMIT 500",
      )
      .all(req.params.vehicle)
      .map(unpack);
    const unread: any = db
      .prepare(
        "SELECT COUNT(*) AS count FROM events WHERE vehicle_id=? AND status='active'",
      )
      .get(req.params.vehicle);
    res.json({
      events,
      sessions,
      unread: unread.count,
      location:
        db
          .prepare(
            "SELECT * FROM locations WHERE vehicle_id=? ORDER BY id DESC LIMIT 1",
          )
          .get(req.params.vehicle) || null,
      vehicleGps:
        db
          .prepare(
            "SELECT * FROM locations WHERE vehicle_id=? AND source='vehicle_gps' ORDER BY id DESC LIMIT 1",
          )
          .get(req.params.vehicle) || null,
      retention_days: Number(process.env.RETENTION_DAYS) || 7,
    });
  });
  r.get("/vehicles/:vehicle/events", vehicle, (req, res) => {
    const after = Math.max(0, Number(req.query.after) || 0);
    res.json(
      db
        .prepare(
          "SELECT * FROM events WHERE vehicle_id=? AND seq>? ORDER BY seq LIMIT 500",
        )
        .all(req.params.vehicle, after)
        .map(unpack),
    );
  });
  r.post("/vehicles/:vehicle/sessions", vehicle, (req, res) => {
    const input = z
      .object({
        kind: z.enum(["cabin", "road"]),
        source: z.string().min(1).max(120),
        consent: z.literal(true),
        config: z.object({
          seat: z.tuple([
            z.number().min(0).max(1),
            z.number().min(0).max(1),
            z.number().min(0.1).max(1),
            z.number().min(0.1).max(1),
          ]),
          ear_threshold: z.number().min(0.1).max(0.4).default(0.21),
          eye_closed_seconds: z.number().min(1).max(5).default(2),
          eyes_validated: z.boolean().default(false),
          eyes_obscured: z.boolean().default(false),
          calibration_mode: z.enum(["auto", "manual"]).default("auto"),
          calibration_epoch: z.number().int().min(0).default(0),
          pose_calibrated: z.boolean().default(false),
          neutral_pitch: z.number().min(-180).max(180).default(0),
          neutral_yaw: z.number().min(-180).max(180).default(0),
          pulse_low: z.number().min(30).max(80).default(45),
          pulse_high: z.number().min(100).max(220).default(140),
          pulse_anomaly_seconds: z.number().min(10).max(120).default(15),
        }),
      })
      .parse(req.body);
    if (
      input.config.seat[0] + input.config.seat[2] > 1.001 ||
      input.config.seat[1] + input.config.seat[3] > 1.001
    )
      return res
        .status(400)
        .json({ error: "Seat region exceeds frame bounds" });
    const active: any = db
      .prepare(
        "SELECT COUNT(*) AS count FROM monitoring_sessions WHERE vehicle_id=? AND ended_at IS NULL",
      )
      .get(req.params.vehicle);
    if (active.count >= 4)
      return res
        .status(409)
        .json({ error: "Stop an existing session first (maximum four)" });
    const sessionId = id();
    db.prepare(
      "INSERT INTO monitoring_sessions(id,vehicle_id,kind,source,started_at,config) VALUES(?,?,?,?,?,?)",
    ).run(
      sessionId,
      req.params.vehicle,
      input.kind,
      input.source,
      now(),
      JSON.stringify(input.config),
    );
    res.status(201).json({ id: sessionId });
  });
  r.patch("/sessions/:session/config", session, (req, res) => {
    const s = res.locals.session;
    if (s.ended_at) return res.status(409).json({ error: "Session stopped" });
    const changes = z
      .object({
        eyes_obscured: z.boolean().optional(),
        recalibrate: z.boolean().optional(),
      })
      .strict()
      .parse(req.body);
    const config = {
      ...s.config,
      ...(changes.eyes_obscured !== undefined
        ? { eyes_obscured: changes.eyes_obscured }
        : {}),
    };
    if (changes.recalibrate) {
      config.calibration_epoch = Date.now();
      config.calibration_mode = "auto";
    }
    db.prepare("UPDATE monitoring_sessions SET config=? WHERE id=?").run(
      JSON.stringify(config),
      s.id,
    );
    res.json({ config });
  });
  r.post("/sessions/:session/frames", session, (req, res) => {
    const s = res.locals.session;
    if (s.ended_at) return res.status(409).json({ error: "Session stopped" });
    const input = z
      .object({
        image: z.string().startsWith("data:image/jpeg;base64,").max(1500000),
        observed_at: z.string().datetime(),
      })
      .parse(req.body);
    const age = Date.now() - Date.parse(input.observed_at);
    if (age > 5000 || age < -1000)
      return res
        .status(422)
        .json({ error: "Stale frame or incorrect device clock" });
    const last: any = db
      .prepare(
        "SELECT observed_at FROM readings WHERE session_id=? ORDER BY id DESC LIMIT 1",
      )
      .get(s.id);
    if (last && input.observed_at <= last.observed_at)
      return res.status(409).json({ error: "Out-of-order frame" });
    if (!enqueue({ session: s, ...input }))
      return res.status(429).json({ error: "Worker busy; frame dropped" });
    res.status(202).json({ queued: true });
  });
  r.post("/sessions/:session/stop", session, (_req, res) => {
    db.prepare(
      "UPDATE monitoring_sessions SET ended_at=? WHERE id=? AND ended_at IS NULL",
    ).run(now(), res.locals.session.id);
    cancelSession(res.locals.session.id);
    res.json({ ok: true });
  });
  r.delete("/sessions/:session", session, (_req, res) => {
    cancelSession(res.locals.session.id);
    db.prepare("DELETE FROM monitoring_sessions WHERE id=?").run(
      res.locals.session.id,
    );
    res.json({ ok: true });
  });
  r.get("/sessions/:session/readings", session, (_req, res) =>
    res.json(
      db
        .prepare(
          "SELECT * FROM readings WHERE session_id=? ORDER BY id DESC LIMIT 300",
        )
        .all(res.locals.session.id)
        .map(unpack)
        .reverse(),
    ),
  );
  r.patch("/vehicles/:vehicle/events/:event", vehicle, (req, res) => {
    const input = z
      .object({ status: z.enum(["acknowledged", "resolved"]) })
      .parse(req.body);
    const old: any = db
      .prepare("SELECT * FROM events WHERE id=? AND vehicle_id=?")
      .get(req.params.event, req.params.vehicle);
    if (!old) return res.status(404).json({ error: "Event not found" });
    if (old.status === "resolved" && input.status === "acknowledged")
      return res
        .status(409)
        .json({ error: "Resolved event cannot be reopened" });
    db.prepare("UPDATE events SET status=? WHERE id=?").run(
      input.status,
      old.id,
    );
    const event = unpack(
      db.prepare("SELECT * FROM events WHERE id=?").get(old.id),
    );
    io.to(req.params.vehicle).emit("event", event);
    res.json(event);
  });
  r.post("/vehicles/:vehicle/incident", vehicle, (req, res) => {
    const input = z
      .object({ note: z.string().trim().min(5).max(2000) })
      .parse(req.body);
    const event = persistEvent({
      vehicle: req.params.vehicle,
      session: null,
      source: "manual report",
      type: "manual_incident",
      severity: "HIGH",
      observed: now(),
      rule: "Explicit user report; accident and injuries not inferred",
      measurements: {
        note: input.note,
        impact_speed: null,
        injury_severity: null,
        dispatch: "not configured",
      },
      evidence: { source: "user report" },
    });
    if (event) io.to(req.params.vehicle).emit("event", event);
    res.status(event ? 201 : 200).json(event || { cooldown: true });
  });
  r.post("/vehicles/:vehicle/route", vehicle, async (req, res, next) => {
    try {
      if (!process.env.ROUTING_URL)
        return res.status(503).json({
          error:
            "Routing service not configured; set ROUTING_URL to a trusted OSRM-compatible route endpoint",
        });
      const p = z
        .object({
          latitude: z.number().min(-90).max(90),
          longitude: z.number().min(-180).max(180),
        })
        .parse(req.body);
      const gps: any = db
        .prepare(
          "SELECT * FROM locations WHERE vehicle_id=? AND source='vehicle_gps' ORDER BY id DESC LIMIT 1",
        )
        .get(req.params.vehicle);
      if (!gps || Date.now() - Date.parse(gps.observed_at) > 10000)
        return res.status(409).json({
          error: "A fresh configured vehicle GPS fix is required for routing",
        });
      const url = `${process.env.ROUTING_URL.replace(/\/$/, "")}/${gps.longitude},${gps.latitude};${p.longitude},${p.latitude}?overview=full&geometries=geojson`;
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!response.ok)
        return res.status(502).json({ error: "Routing provider unavailable" });
      const result: any = await response.json();
      const route = result.routes?.[0];
      if (result.code !== "Ok" || !route?.geometry)
        return res.status(422).json({ error: "No route returned by provider" });
      res.json({
        geometry: route.geometry,
        source: "configured OSRM-compatible service",
        origin_timestamp: gps.observed_at,
        destination: p,
      });
    } catch (e) {
      next(e);
    }
  });
  r.post("/vehicles/:vehicle/location", vehicle, (req, res) => {
    const p = z
      .object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        accuracy: z.number().min(0).max(100000),
        observed_at: z.string().datetime(),
      })
      .parse(req.body);
    if (Math.abs(Date.now() - Date.parse(p.observed_at)) > 30000)
      return res
        .status(422)
        .json({ error: "Location stale or device clock incorrect" });
    db.prepare(
      "INSERT INTO locations(vehicle_id,observed_at,source,latitude,longitude,accuracy) VALUES(?,?,?,?,?,?)",
    ).run(
      req.params.vehicle,
      p.observed_at,
      "browser_device",
      p.latitude,
      p.longitude,
      p.accuracy,
    );
    res.json({ ok: true, source: "browser_device" });
  });
  r.get("/health", async (_req, res) => {
    let inference: any;
    try {
      const response = await fetch(
        `${process.env.INFERENCE_URL || "http://127.0.0.1:8101"}/health`,
        {
          signal: AbortSignal.timeout(2000),
          headers: { "X-Service-Token": process.env.INFERENCE_TOKEN || "" },
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      inference = await response.json();
    } catch {
      inference = { status: "unavailable" };
    }
    db.prepare("SELECT 1").get();
    res.json({
      api: "online",
      database: "online",
      inference,
      gps:
        process.env.GPS_INGEST_TOKEN && process.env.GPS_VEHICLE_ID
          ? "GPS adapter configured; see location freshness"
          : "No configured vehicle GPS adapter",
      sensors: "No contact sensors configured",
      ai: "unavailable: no AI service configured",
      camera: "See per-session health",
    });
  });
  return r;
}
