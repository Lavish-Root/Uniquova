import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import {
  sha256,
  timingSafeCompare,
  hashPassword,
  readAdminConfig,
  writeAdminConfig,
  createSessionToken,
  setSessionCookie,
  getClientIp,
  checkRateLimit,
  logSecurityEvent,
  verifyOrigin,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

const OTP_CACHE_FILE = path.join(process.cwd(), "src", "data", ".otp_cache.json");

export async function POST(request: Request) {
  const ip = getClientIp(request);

  try {
    if (!verifyOrigin(request)) {
      return NextResponse.json({ success: false, message: "Forbidden origin." }, { status: 403 });
    }

    const limit = await checkRateLimit(`otp_set_pw:${ip}`, 5, 15 * 60 * 1000);
    if (!limit.allowed) {
      logSecurityEvent({ event: "password_reset", status: "rate_limited", ip });
      return NextResponse.json(
        { success: false, message: "Too many attempts. Please try again later." },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => null);
    const resetToken = body?.resetToken;
    const newPassword = body?.newPassword;

    if (!resetToken || typeof resetToken !== "string" || resetToken.length > 256) {
      return NextResponse.json(
        { success: false, message: "Valid reset authorization token is required." },
        { status: 400 }
      );
    }

    const trimmedPassword = typeof newPassword === "string" ? newPassword.trim() : "";
    if (
      !trimmedPassword ||
      trimmedPassword.length < 12 ||
      trimmedPassword.length > 128 ||
      !/[A-Za-z]/.test(trimmedPassword) ||
      !/[0-9]/.test(trimmedPassword)
    ) {
      return NextResponse.json(
        {
          success: false,
          message: "New password must be 12–128 characters and include both letters and numbers.",
        },
        { status: 400 }
      );
    }

    let otpData: {
      resetTokenHash?: string;
      resetExpiresAt?: number;
    } | null = null;

    try {
      const data = await fs.readFile(OTP_CACHE_FILE, "utf-8");
      otpData = JSON.parse(data);
    } catch {
      return NextResponse.json(
        {
          success: false,
          message: "Authorization expired. Please verify with OTP again.",
        },
        { status: 401 }
      );
    }

    if (!otpData || !otpData.resetTokenHash || !timingSafeCompare(sha256(resetToken), otpData.resetTokenHash)) {
      logSecurityEvent({ event: "password_reset", status: "denied", ip, details: "invalid_token" });
      return NextResponse.json(
        { success: false, message: "Invalid or unauthorized reset token." },
        { status: 401 }
      );
    }

    if (!otpData.resetExpiresAt || Date.now() > otpData.resetExpiresAt) {
      await fs.unlink(OTP_CACHE_FILE).catch(() => { });
      logSecurityEvent({ event: "password_reset", status: "denied", ip, details: "expired_token" });
      return NextResponse.json(
        { success: false, message: "Reset token has expired. Please verify OTP again." },
        { status: 401 }
      );
    }

    const currentConfig = await readAdminConfig();
    const updatedConfig = {
      adminEmail: currentConfig.adminEmail || process.env.ADMIN_EMAIL || "",
      passwordHash: hashPassword(trimmedPassword),
      sessionInvalidBefore: Date.now(),
      lastUpdated: new Date().toISOString(),
    };

    await writeAdminConfig(updatedConfig);
    await fs.unlink(OTP_CACHE_FILE).catch(() => { });

    logSecurityEvent({ event: "password_reset", status: "success", ip });

    const sessionToken = createSessionToken();
    const response = NextResponse.json({
      success: true,
      message: "Admin password updated successfully!",
    });
    if (sessionToken) {
      setSessionCookie(response, sessionToken);
    }
    return response;
  } catch {
    logSecurityEvent({ event: "password_reset", status: "error", ip });
    return NextResponse.json(
      { success: false, message: "Internal server error updating password." },
      { status: 500 }
    );
  }
}
