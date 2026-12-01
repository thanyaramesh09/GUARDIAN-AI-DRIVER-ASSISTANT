import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  openSync,
  writeFileSync,
  closeSync,
  readFileSync,
  unlinkSync,
  statSync,
} from "node:fs";
import { dirname } from "node:path";

export function launchPorts(env = process.env) {
  const entries = [
    ["Frontend", env.FRONTEND_PORT || "3000"],
    ["Backend", env.PORT || "4000"],
    ["AI service", env.INFERENCE_PORT || "8101"],
  ].map(([name, value]) => {
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535)
      throw new Error(`${name} port must be an integer from 1 to 65535`);
    return { name, port: Number(value) };
  });
  if (new Set(entries.map((entry) => entry.port)).size !== entries.length)
    throw new Error(
      "Frontend, backend and AI service must use different ports",
    );
  return entries;
}

export async function busyPorts(entries) {
  return (
    await Promise.all(
      entries.map(
        (entry) =>
          new Promise((resolve) => {
            const probe = createServer();
            probe.once("error", (error) =>
              resolve({ ...entry, code: error.code }),
            );
            probe.listen(
              { port: entry.port, host: "127.0.0.1", exclusive: true },
              () => probe.close(() => resolve(null)),
            );
          }),
      ),
    )
  ).filter(Boolean);
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

export function launcherLock(path, details) {
  mkdirSync(dirname(path), { recursive: true });
  const owner = {
    ...details,
    pid: process.pid,
    instance: randomUUID(),
    started_at: new Date().toISOString(),
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, "wx");
      try {
        writeFileSync(fd, JSON.stringify(owner));
      } finally {
        closeSync(fd);
      }
      return {
        acquired: true,
        owner,
        release() {
          try {
            if (
              JSON.parse(readFileSync(path, "utf8")).instance === owner.instance
            )
              unlinkSync(path);
          } catch {
            /* already released */
          }
        },
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        let previous;
        try {
          previous = JSON.parse(readFileSync(path, "utf8"));
        } catch {
          // Another process may be between exclusive creation and its metadata write.
          if (Date.now() - statSync(path).mtimeMs < 30000)
            return { acquired: false, owner: null };
        }
        if (previous && alive(previous.pid))
          return { acquired: false, owner: previous };
        unlinkSync(path);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  throw new Error(
    "Another GUARDIAN launcher is starting. Try again in a moment.",
  );
}
