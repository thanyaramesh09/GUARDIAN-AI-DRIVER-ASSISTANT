import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { ZodError } from "zod";
import authRouter from "./routes/auth.js";
import { integrations } from "./routes/integrations.js";
import { resources } from "./routes/resources.js";
import { authenticated } from "./middleware/auth.js";
import { db, now, retain } from "./store.js";
import { connectWorker } from "./worker.js";
const app = express();
const server = createServer(app);
const origin = process.env.FRONTEND_ORIGIN || "http://127.0.0.1:3000";
const io = new Server(server, {
  cors: { origin, credentials: true },
  allowRequest: (req, cb) =>
    cb(null, !req.headers.origin || req.headers.origin === origin),
});
app.use(helmet());
app.use(cors({ origin, credentials: true }));
app.use(express.json({ limit: "2mb" }));
app.use((req, res, next) => {
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.headers.origin &&
    req.headers.origin !== origin
  )
    return res.status(403).json({ error: "Origin denied" });
  next();
});
app.use("/api/auth", rateLimit({ windowMs: 60000, limit: 20 }));
app.use(rateLimit({ windowMs: 60000, limit: 2400 }));
app.get("/api/status", (_req, res) => {
  db.prepare("SELECT 1").get();
  res.json({ api: "online", database: "online" });
});
app.use("/api/auth/logout", (_req, res, next) => {
  res.on("finish", () => {
    if (res.statusCode !== 200) return;
    for (const socket of io.sockets.sockets.values()) {
      if (!authenticated(socket.handshake.headers.cookie))
        socket.disconnect(true);
    }
  });
  next();
});
app.use("/api/auth", authRouter);
app.use("/api/integrations", integrations);
app.use("/api", resources(io));
app.use((_req, res) => res.status(404).json({ error: "Endpoint unavailable" }));
app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error(
      JSON.stringify({ component: "api", error: err.message, at: now() }),
    );
    res.status(err instanceof ZodError ? 400 : err.status || 500).json({
      error:
        err instanceof ZodError
          ? err.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ")
          : "Request failed",
    });
  },
);
io.use((socket, next) => {
  const user = authenticated(socket.handshake.headers.cookie);
  if (!user) return next(new Error("Sign in required"));
  socket.data.user = user;
  next();
});
io.on("connection", (socket) => {
  for (const vehicle of db
    .prepare("SELECT id FROM vehicles WHERE user_id=?")
    .all(socket.data.user) as any[])
    socket.join(vehicle.id);
  // Recheck revoked or expired credentials throughout a long-lived connection.
  const timer = setInterval(() => {
    if (!authenticated(socket.handshake.headers.cookie))
      socket.disconnect(true);
  }, 30000);
  socket.on("disconnect", () => clearInterval(timer));
});
connectWorker(io);
const port = Number(process.env.PORT || 4000);
server.once("error", (error: NodeJS.ErrnoException) => {
  console.error(
    JSON.stringify({
      service: "guardian-api",
      error: error.code,
      message:
        error.code === "EADDRINUSE"
          ? `Port ${port} is already occupied. Stop the existing GUARDIAN instance before starting another.`
          : error.message,
      at: now(),
    }),
  );
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  // Only a successfully bound API can mark old captures stopped. A duplicate
  // failed startup must not modify the running instance's monitoring sessions.
  db.prepare(
    "UPDATE monitoring_sessions SET ended_at=? WHERE ended_at IS NULL",
  ).run(now());
  retain();
  const retentionTimer = setInterval(retain, 3600000);
  retentionTimer.unref();
  console.log(JSON.stringify({ service: "guardian-api", port, at: now() }));
});
