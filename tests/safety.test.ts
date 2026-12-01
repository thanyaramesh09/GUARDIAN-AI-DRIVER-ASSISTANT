import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { io, type Socket } from "socket.io-client";
// Explicit deterministic inference fixture; these tests do not measure model accuracy.
const inference = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (
      !req.url?.startsWith("/route/") &&
      req.headers["x-service-token"] !== "integration-only"
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.url?.startsWith("/route/v1/driving/")) {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          code: "Ok",
          routes: [
            {
              geometry: {
                type: "LineString",
                coordinates: [
                  [77.59, 12.97],
                  [77.6, 12.98],
                ],
              },
            },
          ],
        }),
      );
      return;
    }
    if (req.url === "/health") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          status: "online",
          models: { fixture: { state: "test fixture only" } },
        }),
      );
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        model_version: "test-fixture-v1",
        assessment: "evaluation fixture",
        detections: [],
        events: [
          {
            type: "fixture_observation",
            severity: "MEDIUM",
            rule: "Deterministic test fixture rule",
            measurements: { duration_seconds: 3 },
          },
        ],
      }),
    );
  });
});
let backend: ChildProcess;
let fixturePort = 0;
let cookie = "";
let secondCookie = "";
let vehicle = "";
let session = "";
let event: any;
let socket: Socket;
const port = 4200 + (process.pid % 300);
const base = `http://127.0.0.1:${port}/api`;
const database = resolve(`.runtime/integration-${process.pid}.sqlite`);
let errors = "";
async function start() {
  backend = spawn(
    process.execPath,
    ["--import", "tsx", "backend/src/server.ts"],
    {
      env: {
        ...process.env,
        PORT: String(port),
        SQLITE_PATH: database,
        INFERENCE_URL: `http://127.0.0.1:${fixturePort}`,
        INFERENCE_TOKEN: "integration-only",
        GPS_INGEST_TOKEN: "gps-integration-test",
        GPS_VEHICLE_ID: vehicle,
        ROUTING_URL: `http://127.0.0.1:${fixturePort}/route/v1/driving`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  backend.stderr?.on("data", (data) => (errors += data));
  backend.stdout?.on("data", (data) => (errors += data));
  for (let n = 0; n < 400; n++) {
    try {
      if ((await fetch(`${base}/status`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`API did not start (exit ${backend.exitCode}): ${errors}`);
}
async function stop() {
  if (backend && !backend.killed) {
    const ended = new Promise((r) => backend.once("exit", r));
    backend.kill();
    await ended;
  }
}
async function request(
  path: string,
  method = "GET",
  body?: any,
  auth = cookie,
) {
  const response = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: auth },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { response, data: await response.json() };
}
async function until(check: () => Promise<any>) {
  for (let n = 0; n < 60; n++) {
    const result = await check();
    if (result) return result;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Expected state not reached");
}
beforeAll(async () => {
  mkdirSync(resolve(".runtime"), { recursive: true });
  await new Promise<void>((r) => inference.listen(0, "127.0.0.1", r));
  fixturePort = (inference.address() as any).port;
  await start();
}, 60000);
afterAll(async () => {
  socket?.disconnect();
  await stop();
  await new Promise<void>((r) => inference.close(() => r()));
  for (const suffix of ["", "-wal", "-shm"])
    rmSync(database + suffix, { force: true });
}, 15000);
describe("Operational backend / explicit inference fixture", () => {
  it("requires auth and rejects synthetic demo endpoints", async () => {
    expect((await request("/vehicles")).response.status).toBe(401);
    expect((await request("/auth/demo", "POST")).response.status).toBe(401);
  });
  it("persists password hashes and secure session cookies", async () => {
    const first = await request("/auth/register", "POST", {
      name: "Evaluation Driver",
      email: "first@example.test",
      password: "a-long-test-password",
    });
    expect(first.response.ok).toBe(true);
    const header = first.response.headers.get("set-cookie")!;
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Strict");
    cookie = header.split(";")[0];
    const second = await request("/auth/register", "POST", {
      email: "second@example.test",
      password: "another-long-password",
    });
    secondCookie = second.response.headers.get("set-cookie")!.split(";")[0];
    expect(
      (
        await request("/auth/login", "POST", {
          email: "first@example.test",
          password: "wrong-password",
        })
      ).response.status,
    ).toBe(401);
    const v = await request("/vehicles");
    vehicle = v.data[0].id;
  });
  it("isolates vehicle data and rejects cross-origin mutations", async () => {
    expect(
      (
        await request(
          `/vehicles/${vehicle}/snapshot`,
          "GET",
          undefined,
          secondCookie,
        )
      ).response.status,
    ).toBe(404);
    const response = await fetch(base + `/vehicles/${vehicle}/incident`, {
      method: "POST",
      headers: {
        Origin: "https://untrusted.test",
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ note: "Evaluation incident" }),
    });
    expect(response.status).toBe(403);
  });
  it("creates consented sessions and rejects stale frames", async () => {
    const body = {
      kind: "cabin",
      source: "explicit evaluation fixture",
      consent: true,
      config: { seat: [0, 0, 1, 1] },
    };
    expect(
      (
        await request(`/vehicles/${vehicle}/sessions`, "POST", {
          ...body,
          consent: false,
        })
      ).response.status,
    ).toBe(400);
    const s = await request(`/vehicles/${vehicle}/sessions`, "POST", body);
    session = s.data.id;
    expect(session).toBeTruthy();
    expect(
      (
        await request(`/sessions/${session}/frames`, "POST", {
          image: "data:image/jpeg;base64,AA==",
          observed_at: "2020-01-01T00:00:00.000Z",
        })
      ).response.status,
    ).toBe(422);
    expect(
      (
        await request(
          `/sessions/${session}/frames`,
          "POST",
          {
            image: "data:image/jpeg;base64,AA==",
            observed_at: new Date().toISOString(),
          },
          secondCookie,
        )
      ).response.status,
    ).toBe(404);
  });
  it("updates live calibration controls without restarting the camera and isolates access", async () => {
    expect(
      (
        await request(
          `/sessions/${session}/config`,
          "PATCH",
          { recalibrate: true },
          secondCookie,
        )
      ).response.status,
    ).toBe(404);
    const suspended = await request(`/sessions/${session}/config`, "PATCH", {
      eyes_obscured: true,
    });
    expect(suspended.response.status).toBe(200);
    expect(suspended.data.config.eyes_obscured).toBe(true);
    const calibrated = await request(`/sessions/${session}/config`, "PATCH", {
      eyes_obscured: false,
      recalibrate: true,
    });
    expect(calibrated.data.config.calibration_mode).toBe("auto");
    expect(calibrated.data.config.calibration_epoch).toBeGreaterThan(0);
    expect(
      (
        await request(`/sessions/${session}/config`, "PATCH", {
          unapproved_setting: true,
        })
      ).response.status,
    ).toBe(400);
  });
  it("delivers actual worker-created database events over authenticated sockets", async () => {
    socket = io(`http://127.0.0.1:${port}`, {
      extraHeaders: { Cookie: cookie },
      transports: ["websocket"],
      reconnection: false,
    });
    await new Promise<void>((r, j) => {
      socket.once("connect", r);
      socket.once("connect_error", j);
    });
    const delivery = new Promise<any>((r) => socket.once("event", r));
    expect(
      (
        await request(`/sessions/${session}/frames`, "POST", {
          image: "data:image/jpeg;base64,AA==",
          observed_at: new Date().toISOString(),
        })
      ).response.status,
    ).toBe(202);
    event = await delivery;
    expect(event.type).toBe("fixture_observation");
    expect(event.evidence.raw_video_retained).toBe(false);
    const snap = await request(`/vehicles/${vehicle}/snapshot`);
    expect(snap.data.events[0].id).toBe(event.id);
    expect(snap.data.unread).toBe(1);
  });
  it("deduplicates, persists acknowledgements and recovers missed events", async () => {
    await request(`/sessions/${session}/frames`, "POST", {
      image: "data:image/jpeg;base64,AA==",
      observed_at: new Date().toISOString(),
    });
    await until(async () => {
      const { data } = await request(`/sessions/${session}/readings`);
      return data.length >= 2;
    });
    expect((await request(`/vehicles/${vehicle}/events`)).data.length).toBe(1);
    expect(
      (
        await request(
          `/vehicles/${vehicle}/events/${event.id}`,
          "PATCH",
          { status: "acknowledged" },
          secondCookie,
        )
      ).response.status,
    ).toBe(404);
    await request(`/vehicles/${vehicle}/events/${event.id}`, "PATCH", {
      status: "acknowledged",
    });
    expect((await request(`/vehicles/${vehicle}/snapshot`)).data.unread).toBe(
      0,
    );
    socket.disconnect();
    const incident = await request(`/vehicles/${vehicle}/incident`, "POST", {
      note: "Explicit manual evaluation incident; no dispatch requested",
    });
    expect(incident.data.source).toBe("manual report");
    expect(
      (await request(`/vehicles/${vehicle}/events?after=${event.seq}`)).data[0]
        .id,
    ).toBe(incident.data.id);
  });
  it("labels browser location and never geolocates hazards from it", async () => {
    await request(`/vehicles/${vehicle}/location`, "POST", {
      latitude: 12.97,
      longitude: 77.59,
      accuracy: 45,
      observed_at: new Date().toISOString(),
    });
    const { data } = await request(`/vehicles/${vehicle}/snapshot`);
    expect(data.location.source).toBe("browser_device");
    expect(data.vehicleGps).toBeNull();
    expect(data.events.every((e: any) => e.location === null)).toBe(true);
  });
  it("marks stale captures without a safe result", async () => {
    await new Promise((r) => setTimeout(r, 5200));
    const { data } = await request(`/vehicles/${vehicle}/snapshot`);
    expect(data.sessions[0].health).toBe("stale");
  }, 10000);
  it("retains accounts, reports and acknowledgement through an API restart", async () => {
    await stop();
    await start();
    const { data } = await request(`/vehicles/${vehicle}/snapshot`);
    expect(
      data.events.some(
        (e: any) => e.id === event.id && e.status === "acknowledged",
      ),
    ).toBe(true);
    expect(data.sessions[0].health).toBe("stopped");
    expect(
      (
        await request("/auth/login", "POST", {
          email: "first@example.test",
          password: "a-long-test-password",
        })
      ).response.ok,
    ).toBe(true);
  }, 60000);
  it("authenticates real-GPS integration and routes only from a fresh device fix", async () => {
    expect(
      (
        await request(`/vehicles/${vehicle}/route`, "POST", {
          latitude: 12.98,
          longitude: 77.6,
        })
      ).response.status,
    ).toBe(409);
    const gps = {
      latitude: 12.97,
      longitude: 77.59,
      accuracy: 8,
      heading: 75,
      speed_mps: 10,
      observed_at: new Date().toISOString(),
    };
    const send = async (body: any, token = "gps-integration-test") =>
      fetch(base + "/integrations/gps", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Integration-Token": token,
        },
        body: JSON.stringify(body),
      });
    expect((await send(gps, "wrong-token")).status).toBe(401);
    expect(
      (await send({ ...gps, observed_at: "2020-01-01T00:00:00.000Z" })).status,
    ).toBe(422);
    expect((await send(gps)).status).toBe(201);
    expect((await send(gps)).status).toBe(409);
    const snap = await request(`/vehicles/${vehicle}/snapshot`);
    expect(snap.data.vehicleGps.source).toBe("vehicle_gps");
    expect(snap.data.vehicleGps.accuracy).toBe(8);
    expect(snap.data.vehicleGps.speed).toBe(10);
    const route = await request(`/vehicles/${vehicle}/route`, "POST", {
      latitude: 12.98,
      longitude: 77.6,
    });
    expect(route.response.status).toBe(200);
    expect(route.data.geometry.type).toBe("LineString");
  });
  it("stores GPS as the observer position rather than claiming an exact hazard location", async () => {
    const road = await request(`/vehicles/${vehicle}/sessions`, "POST", {
      kind: "road",
      source: "GPS evaluation fixture",
      consent: true,
      config: { seat: [0, 0, 1, 1] },
    });
    await request(`/sessions/${road.data.id}/frames`, "POST", {
      image: "data:image/jpeg;base64,AA==",
      observed_at: new Date().toISOString(),
    });
    const observation = await until(async () => {
      const { data } = await request(`/vehicles/${vehicle}/events`);
      return data.find((e: any) => e.session_id === road.data.id);
    });
    expect(observation.location.meaning).toContain("hazard position unknown");
    expect(observation.location.source).toBe("vehicle_gps");
    await request(`/sessions/${road.data.id}/stop`, "POST");
  });
  it("deletes session evidence and revokes logout credentials", async () => {
    await request(`/sessions/${session}`, "DELETE");
    expect(
      (await request(`/sessions/${session}/readings`)).response.status,
    ).toBe(404);
    expect(
      (await request(`/vehicles/${vehicle}/events`)).data.some(
        (e: any) => e.id === event.id,
      ),
    ).toBe(false);
    const revocationSocket = io(`http://127.0.0.1:${port}`, {
      extraHeaders: { Cookie: cookie },
      transports: ["websocket"],
      reconnection: false,
    });
    await new Promise<void>((resolve, reject) => {
      revocationSocket.once("connect", resolve);
      revocationSocket.once("connect_error", reject);
    });
    const revoked = new Promise<void>((resolve) =>
      revocationSocket.once("disconnect", () => resolve()),
    );
    await request("/auth/logout", "POST");
    await revoked;
    revocationSocket.disconnect();
    expect((await request("/auth/me")).response.status).toBe(401);
  });
});
