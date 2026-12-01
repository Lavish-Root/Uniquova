import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { NextResponse } from "next/server";

const CONFIG_FILE = path.join(process.cwd(), "src", "data", "adminConfig.json");
const RATE_LIMIT_FILE = path.join(process.cwd(), "src", "data", ".rate_limits.json");
export const SESSION_COOKIE_NAME = "uniq_admin_session";
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface AdminConfig {
  passwordHash?: string;
  adminEmail?: string;
  sessionInvalidBefore?: number;
  lastUpdated?: string;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export async function readAdminConfig(): Promise<AdminConfig> {
  try {
    const raw = await fs.readFile(CONFIG_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function writeAdminConfig(config: AdminConfig): Promise<void> {
  await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
}

export async function getAdminEmail(): Promise<string> {
  const config = await readAdminConfig();
  if (config.adminEmail && typeof config.adminEmail === "string") {
    return config.adminEmail;
  }
  return process.env.ADMIN_EMAIL || "";
}

export function timingSafeCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf-8");
  const bufB = Buffer.from(b, "utf-8");
  if (bufA.length !== bufB.length) {
    // Keep timing uniform even on length mismatch
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyScryptHash(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Verify candidate password against persisted scrypt hash in adminConfig.json
 * or environment variable ADMIN_PASSWORD. Never uses hardcoded defaults.
 */
export async function verifyAdminPassword(candidate: string): Promise<boolean> {
  if (!candidate || typeof candidate !== "string") return false;
  const config = await readAdminConfig();

  if (config.passwordHash && typeof config.passwordHash === "string") {
    return verifyScryptHash(candidate, config.passwordHash);
  }

  const envPassword = process.env.ADMIN_PASSWORD;
  if (envPassword && typeof envPassword === "string" && envPassword.length > 0) {
    return timingSafeCompare(candidate, envPassword);
  }

  return false;
}

export function sha256(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function getSessionSecret(): string {
  const base = process.env.SESSION_SECRET || "";
  if (!base || base.length < 16) {
    return "";
  }
  return crypto.createHmac("sha256", base).update("uniquova-session-key-v1").digest("hex");
}

interface SessionPayload {
  role: "admin";
  iat: number;
  exp: number;
  jti: string;
}

export function createSessionToken(): string | null {
  const secret = getSessionSecret();
  if (!secret) return null;
  const now = Date.now();
  const payload: SessionPayload = {
    role: "admin",
    iat: now,
    exp: now + SESSION_TTL_MS,
    jti: crypto.randomUUID(),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf-8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export async function verifySessionToken(token: string | undefined | null): Promise<boolean> {
  if (!token || typeof token !== "string") return false;
  const secret = getSessionSecret();
  if (!secret) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return false;

  const expectedSig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  if (!timingSafeCompare(providedSig, expectedSig)) return false;

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf-8")) as SessionPayload;
    if (payload.role !== "admin") return false;
    if (typeof payload.exp !== "number" || Date.now() > payload.exp) return false;
    const config = await readAdminConfig();
    if (config.sessionInvalidBefore && payload.iat < config.sessionInvalidBefore) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

/**
 * CSRF protection: verify Origin/Referer matches the deployment host or allowlisted origins.
 */
export function verifyOrigin(request: Request): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }

  const origin = request.headers.get("origin");
  if (!origin) {
    // Non-browser API clients without Origin still require valid HttpOnly cookie;
    // browsers always send Origin on cross-site state-changing requests.
    return true;
  }

  const host = request.headers.get("host");
  try {
    const originUrl = new URL(origin);
    if (host && originUrl.host === host) {
      return true;
    }
    const allowedHosts = new Set([
      "uniquova.com",
      "www.uniquova.com",
      "localhost:3000",
      "127.0.0.1:3000",
    ]);
    if (process.env.NEXT_PUBLIC_SITE_URL) {
      try {
        allowedHosts.add(new URL(process.env.NEXT_PUBLIC_SITE_URL).host);
      } catch {
        // ignore invalid env URL
      }
    }
    return allowedHosts.has(originUrl.host);
  } catch {
    return false;
  }
}

export async function verifyAdminAuth(request: Request): Promise<boolean> {
  if (!verifyOrigin(request)) {
    return false;
  }
  const cookies = parseCookies(request.headers.get("cookie"));
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  return verifySessionToken(sessionToken);
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

/**
 * Extract client IP without trusting the client-controllable first entry of X-Forwarded-For.
 */
export function getClientIp(request: Request): string {
  const vercelIp = request.headers.get("x-vercel-forwarded-for");
  if (vercelIp) {
    const parts = vercelIp.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return "local";
}

const memoryRateLimits = new Map<string, RateLimitEntry>();
let rateLimitQueue: Promise<unknown> = Promise.resolve();

async function checkRedisRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSeconds: number } | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  try {
    const redisKey = `ratelimit:${key}`;
    const res = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        ["INCR", redisKey],
        ["PTTL", redisKey],
      ]),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{ result?: number }>;
    const count = Number(data?.[0]?.result ?? 1);
    let pttl = Number(data?.[1]?.result ?? -1);
    if (pttl < 0) {
      await fetch(`${url.replace(/\/$/, "")}/pexpire/${encodeURIComponent(redisKey)}/${windowMs}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
      pttl = windowMs;
    }
    if (count > maxRequests) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(pttl / 1000)) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  } catch {
    return null;
  }
}

export async function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const redisResult = await checkRedisRateLimit(key, maxRequests, windowMs);
  if (redisResult) return redisResult;

  const run = async (): Promise<{ allowed: boolean; retryAfterSeconds: number }> => {
    const now = Date.now();
    let store: Record<string, RateLimitEntry> = {};

    try {
      const raw = await fs.readFile(RATE_LIMIT_FILE, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        store = parsed;
      }
    } catch {
      store = {};
    }

    // Merge warm in-memory state so read-only filesystems still enforce limits
    for (const [k, v] of memoryRateLimits.entries()) {
      if (v.resetAt <= now) {
        memoryRateLimits.delete(k);
      } else if (!store[k] || store[k].resetAt <= now || v.count > store[k].count) {
        store[k] = v;
      }
    }

    // Prune expired entries
    for (const k of Object.keys(store)) {
      if (!store[k] || store[k].resetAt <= now) {
        delete store[k];
      }
    }

    const current = store[key];
    if (!current || current.resetAt <= now) {
      const next = { count: 1, resetAt: now + windowMs };
      store[key] = next;
      memoryRateLimits.set(key, next);
      await fs.writeFile(RATE_LIMIT_FILE, JSON.stringify(store), "utf-8").catch(() => {});
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (current.count >= maxRequests) {
      memoryRateLimits.set(key, current);
      const retryAfterSeconds = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    const updated = { count: current.count + 1, resetAt: current.resetAt };
    store[key] = updated;
    memoryRateLimits.set(key, updated);
    await fs.writeFile(RATE_LIMIT_FILE, JSON.stringify(store), "utf-8").catch(() => {});
    return { allowed: true, retryAfterSeconds: 0 };
  };

  const resultPromise = rateLimitQueue.then(run, run);
  rateLimitQueue = resultPromise.catch(() => {});
  return resultPromise;
}

export function maskIp(ip: string): string {
  if (!ip || ip === "local" || ip === "unknown") return ip;
  const parts = ip.split(".");
  if (parts.length === 4) {
    return `${parts[0]}.${parts[1]}.x.x`;
  }
  return `${ip.slice(0, 6)}...`;
}

export function logSecurityEvent(params: {
  event: string;
  status: "success" | "denied" | "rate_limited" | "error";
  ip: string;
  details?: string;
}): void {
  const record = {
    ts: new Date().toISOString(),
    event: params.event,
    status: params.status,
    ip: maskIp(params.ip),
    ...(params.details ? { details: params.details } : {}),
  };
  console.info("[SECURITY_AUDIT]", JSON.stringify(record));
}
