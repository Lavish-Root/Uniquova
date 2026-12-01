import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { sendOtpEmail, maskEmail } from "@/lib/email";
import {
  getAdminEmail,
  sha256,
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

    const limit = await checkRateLimit(`otp_request:${ip}`, 3, 15 * 60 * 1000);
    if (!limit.allowed) {
      logSecurityEvent({ event: "otp_request", status: "rate_limited", ip });
      return NextResponse.json(
        {
          success: false,
          message: `Too many OTP requests. Please wait ${limit.retryAfterSeconds}s before trying again.`,
        },
        { status: 429 }
      );
    }

    // Enforce 60s global cooldown between OTP dispatches
    try {
      const existingRaw = await fs.readFile(OTP_CACHE_FILE, "utf-8");
      const existing = JSON.parse(existingRaw);
      if (existing?.lastSentAt && Date.now() - Number(existing.lastSentAt) < 60 * 1000) {
        return NextResponse.json(
          { success: false, message: "Please wait 60 seconds before requesting another code." },
          { status: 429 }
        );
      }
    } catch {
      // No active OTP cache
    }

    const adminEmail = await getAdminEmail();
    if (!adminEmail) {
      return NextResponse.json(
        { success: false, message: "Admin recovery email is not configured." },
        { status: 500 }
      );
    }

    // Cryptographically secure 6-digit OTP; store only SHA-256 hash on disk
    const otp = crypto.randomInt(100000, 1000000).toString();
    const now = Date.now();
    const expiresAt = now + 5 * 60 * 1000;

    const otpData = {
      otpHash: sha256(otp),
      expiresAt,
      attempts: 0,
      lastSentAt: now,
      createdAt: new Date(now).toISOString(),
    };

    await fs.writeFile(OTP_CACHE_FILE, JSON.stringify(otpData, null, 2), "utf-8");

    const emailResult = await sendOtpEmail({
      toEmail: adminEmail,
      otp,
    });

    if (!emailResult.success) {
      logSecurityEvent({ event: "otp_request", status: "error", ip, details: "delivery_failed" });
      return NextResponse.json(
        { success: false, message: emailResult.message },
        { status: 500 }
      );
    }

    const masked = maskEmail(adminEmail);
    logSecurityEvent({ event: "otp_request", status: "success", ip, details: masked });

    return NextResponse.json({
      success: true,
      maskedEmail: masked,
      message: `A 6-digit verification code has been sent to ${masked}.`,
      expiresInSeconds: 300,
    });
  } catch {
    logSecurityEvent({ event: "otp_request", status: "error", ip });
    return NextResponse.json(
      { success: false, message: "Failed to generate verification code." },
      { status: 500 }
    );
  }
}
