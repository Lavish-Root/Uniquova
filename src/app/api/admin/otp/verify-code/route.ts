import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import {
  sha256,
  timingSafeCompare,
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

    const limit = await checkRateLimit(`otp_verify:${ip}`, 6, 15 * 60 * 1000);
    if (!limit.allowed) {
      logSecurityEvent({ event: "otp_verify", status: "rate_limited", ip });
      return NextResponse.json(
        { success: false, message: "Too many verification attempts. Please try again later." },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => null);
    const rawOtp = typeof body?.otp === "string" ? body.otp : typeof body?.code === "string" ? body.code : "";
    const normalizedOtp = rawOtp.trim();

    if (!/^\d{6}$/.test(normalizedOtp)) {
      return NextResponse.json(
        { success: false, message: "Please enter a valid 6-digit verification code." },
        { status: 400 }
      );
    }

    let otpData: {
      otpHash?: string;
      expiresAt: number;
      attempts: number;
      resetTokenHash?: string;
      resetExpiresAt?: number;
      lastSentAt?: number;
    } | null = null;

    try {
      const data = await fs.readFile(OTP_CACHE_FILE, "utf-8");
      otpData = JSON.parse(data);
    } catch {
      return NextResponse.json(
        {
          success: false,
          message: "No active verification code found. Please request a new OTP.",
        },
        { status: 400 }
      );
    }

    if (!otpData || !otpData.otpHash) {
      return NextResponse.json(
        { success: false, message: "No active verification code found." },
        { status: 400 }
      );
    }

    if (Date.now() > otpData.expiresAt) {
      await fs.unlink(OTP_CACHE_FILE).catch(() => {});
      logSecurityEvent({ event: "otp_verify", status: "denied", ip, details: "expired" });
      return NextResponse.json(
        {
          success: false,
          message: "Verification code has expired. Please request a new OTP.",
        },
        { status: 400 }
      );
    }

    otpData.attempts = (otpData.attempts || 0) + 1;
    if (otpData.attempts > 3) {
      await fs.unlink(OTP_CACHE_FILE).catch(() => {});
      logSecurityEvent({ event: "otp_verify", status: "denied", ip, details: "max_attempts" });
      return NextResponse.json(
        {
          success: false,
          message: "Too many failed attempts. Code invalidated. Please request a new OTP.",
        },
        { status: 429 }
      );
    }

    const candidateHash = sha256(normalizedOtp);
    if (!timingSafeCompare(candidateHash, otpData.otpHash)) {
      await fs.writeFile(OTP_CACHE_FILE, JSON.stringify(otpData, null, 2), "utf-8");
      const remaining = 3 - otpData.attempts;
      logSecurityEvent({ event: "otp_verify", status: "denied", ip, details: "mismatch" });
      return NextResponse.json(
        {
          success: false,
          message: `Incorrect OTP code. ${remaining > 0 ? `${remaining} attempt(s) remaining.` : "Please request a new code."}`,
        },
        { status: 400 }
      );
    }

    // Cryptographically strong single-use reset token (stored hashed on disk)
    const resetToken = crypto.randomBytes(32).toString("hex");
    otpData.resetTokenHash = sha256(resetToken);
    otpData.resetExpiresAt = Date.now() + 10 * 60 * 1000;
    delete otpData.otpHash; // OTP cannot be reused

    await fs.writeFile(OTP_CACHE_FILE, JSON.stringify(otpData, null, 2), "utf-8");
    logSecurityEvent({ event: "otp_verify", status: "success", ip });

    return NextResponse.json({
      success: true,
      resetToken,
      message: "OTP verified successfully! You may now set your new password.",
    });
  } catch {
    logSecurityEvent({ event: "otp_verify", status: "error", ip });
    return NextResponse.json(
      { success: false, message: "Internal server error during verification." },
      { status: 500 }
    );
  }
}
