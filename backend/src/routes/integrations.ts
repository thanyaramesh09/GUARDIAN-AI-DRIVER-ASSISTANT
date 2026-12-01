import { Router } from "express";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db } from "../store.js";

export const integrations = Router();
integrations.post("/gps", (req, res) => {
  const configured = process.env.GPS_INGEST_TOKEN;
  const vehicle = process.env.GPS_VEHICLE_ID;
  if (!configured || !vehicle)
    return res
      .status(503)
      .json({ error: "Vehicle GPS integration not configured" });
  const supplied = req.header("X-Integration-Token") || "";
  const a = Buffer.from(configured),
    b = Buffer.from(supplied);
  if (a.length !== b.length || !timingSafeEqual(a, b))
    return res
      .status(401)
      .json({ error: "GPS integration authentication failed" });
  const p = z
    .object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      accuracy: z.number().min(0).max(100000),
      observed_at: z.string().datetime(),
      heading: z.number().min(0).max(360).nullable().optional(),
      speed_mps: z.number().min(0).max(150).nullable().optional(),
    })
    .parse(req.body);
  if (Math.abs(Date.now() - Date.parse(p.observed_at)) > 10000)
    return res
      .status(422)
      .json({ error: "Vehicle GPS timestamp stale or device clock incorrect" });
  if (!db.prepare("SELECT id FROM vehicles WHERE id=?").get(vehicle))
    return res
      .status(503)
      .json({ error: "Configured GPS vehicle does not exist" });
  const last: any = db
    .prepare(
      "SELECT observed_at FROM locations WHERE vehicle_id=? AND source='vehicle_gps' ORDER BY id DESC LIMIT 1",
    )
    .get(vehicle);
  if (last && p.observed_at <= last.observed_at)
    return res.status(409).json({ error: "Out-of-order GPS reading" });
  db.prepare(
    "INSERT INTO locations(vehicle_id,observed_at,source,latitude,longitude,accuracy,heading,speed) VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    vehicle,
    p.observed_at,
    "vehicle_gps",
    p.latitude,
    p.longitude,
    p.accuracy,
    p.heading ?? null,
    p.speed_mps ?? null,
  );
  res
    .status(201)
    .json({ stored: true, source: "vehicle_gps", vehicle_id: vehicle });
});
