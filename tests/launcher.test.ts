import { describe, it, expect, afterEach } from "vitest";
import { createServer } from "node:net";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  readdirSync,
  rmdirSync,
  utimesSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import {
  launchPorts,
  busyPorts,
  launcherLock,
} from "../scripts/launcher-utils.mjs";
mkdirSync(resolve(".runtime"), { recursive: true });
const directory = mkdtempSync(resolve(".runtime/launcher-tests-"));
const lockPath = join(directory, "guardian.lock");
afterEach(() => {
  for (const name of readdirSync(directory)) unlinkSync(join(directory, name));
});
import { afterAll } from "vitest";
afterAll(() => rmdirSync(directory));
describe("GUARDIAN launcher ownership and port preflight", () => {
  it("validates ports before starting any services", () => {
    expect(launchPorts({}).map((v) => v.port)).toEqual([3000, 4000, 8101]);
    expect(() => launchPorts({ PORT: "not-a-port" })).toThrow("integer");
    expect(() => launchPorts({ PORT: "3000" })).toThrow("different ports");
  });
  it("reports an occupied port without disturbing its listener", async () => {
    const listener = createServer();
    await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
    try {
      const port = (listener.address() as any).port;
      expect(await busyPorts([{ name: "Existing app", port }])).toEqual([
        { name: "Existing app", port, code: "EADDRINUSE" },
      ]);
      expect(listener.listening).toBe(true);
    } finally {
      await new Promise<void>((r) => listener.close(() => r()));
    }
  });
  it("releases successful preflight probes", async () => {
    const listener = createServer();
    await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
    const port = (listener.address() as any).port;
    await new Promise<void>((r) => listener.close(() => r()));
    expect(await busyPorts([{ name: "Free service", port }])).toEqual([]);
    const again = createServer();
    await new Promise<void>((r, j) => {
      again.once("error", j);
      again.listen(port, "127.0.0.1", r);
    });
    await new Promise<void>((r) => again.close(() => r()));
  });
  it("blocks duplicate launchers and permits restart after release", () => {
    const first = launcherLock(lockPath, { url: "http://127.0.0.1:3000" });
    expect(first.acquired).toBe(true);
    const duplicate = launcherLock(lockPath, {});
    expect(duplicate.acquired).toBe(false);
    expect(duplicate.owner.pid).toBe(process.pid);
    first.release();
    const restarted = launcherLock(lockPath, {});
    expect(restarted.acquired).toBe(true);
    restarted.release();
  });
  it("recovers the lock after its owning process has exited", () => {
    const previous = spawnSync(process.execPath, ["-e", ""]);
    expect(previous.status).toBe(0);
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: previous.pid, instance: "exited-process" }),
    );
    const current = launcherLock(lockPath, {});
    expect(current.acquired).toBe(true);
    current.release();
  });
  it("does not delete another launcher ownership record", () => {
    const original = launcherLock(lockPath, {});
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, instance: "replacement-owner" }),
    );
    original.release();
    expect(JSON.parse(readFileSync(lockPath, "utf8")).instance).toBe(
      "replacement-owner",
    );
  });
  it("treats fresh incomplete metadata as startup and recovers an abandoned empty lock", () => {
    writeFileSync(lockPath, "");
    expect(launcherLock(lockPath, {}).acquired).toBe(false);
    const old = new Date(Date.now() - 60000);
    utimesSync(lockPath, old, old);
    const recovered = launcherLock(lockPath, {});
    expect(recovered.acquired).toBe(true);
    recovered.release();
  });
});
