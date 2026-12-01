import "dotenv/config";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  launchPorts,
  busyPorts,
  launcherLock,
} from "./scripts/launcher-utils.mjs";

async function main() {
  const ports = launchPorts();
  const [frontend, backend, inference] = ports.map((entry) => entry.port);
  const url = `http://127.0.0.1:${frontend}`;
  const lock = launcherLock(
    resolve(`.runtime/guardian-${frontend}-${backend}-${inference}.lock`),
    { ports, url },
  );
  if (!lock.acquired) {
    console.log(
      `GUARDIAN is already running or starting${lock.owner?.pid ? ` (launcher PID ${lock.owner.pid})` : ""}.`,
    );
    console.log(
      `Open ${url} in your browser. You do not need a second npm run dev.`,
    );
    return;
  }
  process.once("exit", lock.release);
  const occupied = await busyPorts(ports);
  if (occupied.length) {
    console.error("GUARDIAN was not started. These ports are unavailable:");
    for (const entry of occupied)
      console.error(`  ${entry.name}: 127.0.0.1:${entry.port} (${entry.code})`);
    console.error(
      "Stop the existing app in its original terminal with Ctrl+C, then run npm run dev again.",
    );
    console.error(
      "No existing processes were killed and no partial GUARDIAN instance was started.",
    );
    lock.release();
    process.exitCode = 1;
    return;
  }
  const production = process.argv.includes("--production");
  if (production && !process.env.INFERENCE_TOKEN)
    throw new Error("Set INFERENCE_TOKEN for production startup");
  await import("./scripts/prepare-assets.mjs");
  const env = {
    ...process.env,
    PORT: String(backend),
    FRONTEND_ORIGIN: process.env.FRONTEND_ORIGIN || url,
    NEXT_PUBLIC_API_URL:
      process.env.NEXT_PUBLIC_API_URL || `http://127.0.0.1:${backend}`,
    INFERENCE_URL: process.env.INFERENCE_URL || `http://127.0.0.1:${inference}`,
    INFERENCE_TOKEN:
      process.env.INFERENCE_TOKEN || randomBytes(32).toString("hex"),
    YOLO_CONFIG_DIR: resolve(".runtime/ultralytics"),
    ...(production ? { NODE_ENV: "production" } : {}),
  };
  mkdirSync(env.YOLO_CONFIG_DIR, { recursive: true });
  const commands = [
    [
      "Frontend",
      "node",
      [
        "node_modules/next/dist/bin/next",
        production ? "start" : "dev",
        "frontend",
        "-p",
        String(frontend),
        "--hostname",
        "127.0.0.1",
      ],
    ],
    [
      "Backend",
      "node",
      production
        ? ["backend/dist/src/server.js"]
        : ["--import", "tsx", "backend/src/server.ts"],
    ],
    [
      "AI service",
      "python",
      [
        "-m",
        "uvicorn",
        "main:app",
        "--app-dir",
        "ai-services/guardian",
        "--host",
        "127.0.0.1",
        "--port",
        String(inference),
        "--limit-concurrency",
        "4",
        "--backlog",
        "16",
      ],
    ],
  ];
  const children = [];
  let stopping = false;
  function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null)
        continue;
      if (process.platform === "win32")
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      else child.kill();
    }
    process.stdin.pause();
    lock.release();
  }
  process.once("SIGINT", () => stop());
  process.once("SIGTERM", () => stop());
  process.stdin.on("data", (data) => {
    if (data.toString().trim() === "q") stop();
  });
  console.log(`Starting GUARDIAN. Open ${url} after the frontend says Ready.`);
  console.log(
    `Backend: http://127.0.0.1:${backend}/api/status | AI service: port ${inference}`,
  );
  console.log(
    "Keep this terminal open. Press Ctrl+C (or type q and Enter) to stop all services.",
  );
  for (const [name, command, args] of commands) {
    const child = spawn(command, args, { stdio: "inherit", env });
    children.push(child);
    child.once("error", (error) => {
      console.error(`${name} could not start: ${error.message}`);
      stop(1);
    });
    child.once("exit", (code, signal) => {
      if (stopping) return;
      console.error(
        `${name} stopped unexpectedly (${signal || `exit ${code}`}). Stopping the other GUARDIAN services.`,
      );
      stop(1);
    });
  }
}
main().catch((error) => {
  console.error(`GUARDIAN could not start: ${error.message}`);
  process.exitCode = 1;
});
