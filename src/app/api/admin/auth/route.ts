import { NextResponse } from "next/server";
import {
  verifyAdminPassword,
  verifyAdminAuth,
  createSessionToken,
  setSessionCookie,
  clearSessionCookie,
  getClientIp,
  checkRateLimit,
  logSecurityEvent,
  readAdminConfig,
  writeAdminConfig,
  verifyOrigin,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authenticated = await verifyAdminAuth(request);
  return NextResponse.json({ success: true, authenticated });
}

export async function POST(request: Request) {
  const ip = getClientIp(request);

  try {
    if (!verifyOrigin(request)) {
      logSecurityEvent({ event: "admin_login", status: "denied", ip, details: "origin_mismatch" });
      return NextResponse.json({ success: false, message: "Forbidden origin." }, { status: 403 });
    }

    const limit = await checkRateLimit(`admin_login:${ip}`, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      logSecurityEvent({ event: "admin_login", status: "rate_limited", ip });
      return NextResponse.json(
        {
          success: false,
          message: `Too many login attempts. Please wait ${limit.retryAfterSeconds}s before trying again.`,
        },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => null);
    const password = body?.password;

    if (!password || typeof password !== "string" || password.length > 256) {
      return NextResponse.json(
        { success: false, message: "Password is required" },
        { status: 400 }
      );
    }

    const isValid = await verifyAdminPassword(password);
    if (!isValid) {
      logSecurityEvent({ event: "admin_login", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Incorrect admin password. Access denied." },
        { status: 401 }
      );
    }

    const token = createSessionToken();
    if (!token) {
      logSecurityEvent({ event: "admin_login", status: "error", ip, details: "missing_secret" });
      return NextResponse.json(
        { success: false, message: "Server session secret is not configured." },
        { status: 500 }
      );
    }

    logSecurityEvent({ event: "admin_login", status: "success", ip });
    const response = NextResponse.json({
      success: true,
      message: "Gateway authentication successful",
    });
    setSessionCookie(response, token);
    return response;
  } catch {
    logSecurityEvent({ event: "admin_login", status: "error", ip });
    return NextResponse.json(
      { success: false, message: "Internal server error" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  if (!verifyOrigin(request)) {
    return NextResponse.json({ success: false, message: "Forbidden origin." }, { status: 403 });
  }

  const isAuthed = await verifyAdminAuth(request);
  if (isAuthed) {
    const config = await readAdminConfig();
    config.sessionInvalidBefore = Date.now();
    await writeAdminConfig(config).catch(() => {});
    logSecurityEvent({ event: "admin_logout", status: "success", ip });
  }

  const response = NextResponse.json({ success: true, message: "Session ended." });
  clearSessionCookie(response);
  return response;
}
