import { Router } from "express";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db, id, now } from "../store.js";
import { hash, requireAuth } from "../middleware/auth.js";
const router = Router();
const schema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((v) => v.toLowerCase()),
  password: z
    .string()
    .min(10)
    .max(128)
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= 72,
      "Password must use at most 72 UTF-8 bytes",
    ),
  name: z.string().trim().min(1).max(80).optional(),
});
function login(res: any, userId: string) {
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO auth_sessions VALUES(?,?,?)").run(
    hash(token),
    userId,
    new Date(Date.now() + 8 * 3600000).toISOString(),
  );
  res.cookie("guardian_session", token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    maxAge: 8 * 3600000,
    path: "/",
  });
  res.json({
    user: db.prepare("SELECT id,email,name FROM users WHERE id=?").get(userId),
  });
}
router.post("/register", async (req, res, next) => {
  try {
    const input = schema.parse(req.body);
    if (db.prepare("SELECT id FROM users WHERE email=?").get(input.email))
      return res.status(409).json({ error: "Email already registered" });
    const passwordHash = await bcrypt.hash(input.password, 12);
    const userId = id();
    db.exec("BEGIN");
    try {
      db.prepare("INSERT INTO users VALUES(?,?,?,?,?)").run(
        userId,
        input.email,
        input.name || "Driver",
        passwordHash,
        now(),
      );
      db.prepare("INSERT INTO vehicles VALUES(?,?,?)").run(
        id(),
        userId,
        "My vehicle",
      );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    login(res, userId);
  } catch (e) {
    next(e);
  }
});
router.post("/login", async (req, res, next) => {
  try {
    const input = schema.parse(req.body);
    const user: any = db
      .prepare("SELECT * FROM users WHERE email=?")
      .get(input.email);
    if (!user || !(await bcrypt.compare(input.password, user.password_hash)))
      return res.status(401).json({ error: "Invalid email or password" });
    login(res, user.id);
  } catch (e) {
    next(e);
  }
});
router.get("/me", requireAuth, (_req, res) =>
  res.json(
    db
      .prepare("SELECT id,email,name FROM users WHERE id=?")
      .get(res.locals.user),
  ),
);
router.post("/logout", requireAuth, (req, res) => {
  const token = req.headers.cookie
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith("guardian_session="))
    ?.slice(17);
  if (token)
    db.prepare("DELETE FROM auth_sessions WHERE token_hash=?").run(hash(token));
  res.clearCookie("guardian_session", { path: "/" }).json({ ok: true });
});
export default router;
