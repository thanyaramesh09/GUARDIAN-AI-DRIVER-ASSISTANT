import { mkdirSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const destination = fileURLToPath(
  new URL("../frontend/public/vendor/", import.meta.url),
);
mkdirSync(destination, { recursive: true });
copyFileSync(
  fileURLToPath(
    new URL(
      "../node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs",
      import.meta.url,
    ),
  ),
  destination + "maplibre-gl-worker.mjs",
);
