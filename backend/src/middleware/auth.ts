import type { NextFunction, Request, Response } from "express";
import { createHash } from "node:crypto";
import { db, now } from "../store.js";
export const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export function authenticated(cookie = ""): string | null {
  const token = cookie
    .split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith("guardian_session="))
    ?.slice(17);
  if (!token) return null;
  const session: any = db
    .prepare(
      "SELECT user_id FROM auth_sessions WHERE token_hash=? AND expires_at>?",
    )
    .get(hash(token), now());
  return session?.user_id || null;
}
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = authenticated(req.headers.cookie);
  if (!user) return res.status(401).json({ error: "Sign in required" });
  res.locals.user = user;
  next();
}
