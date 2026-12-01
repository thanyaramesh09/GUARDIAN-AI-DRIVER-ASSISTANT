import { spawnSync } from "node:child_process";
if (!process.env.npm_execpath)
  throw new Error("Run this script through npm run build");
for (const workspace of ["frontend", "backend"]) {
  const result = spawnSync(
    process.execPath,
    [process.env.npm_execpath, "run", "build", "-w", workspace],
    { stdio: "inherit", env: process.env },
  );
  if (result.error || result.status !== 0) {
    if (result.error) console.error(result.error);
    process.exit(result.status || 1);
  }
}
