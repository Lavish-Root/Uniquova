import { NextResponse } from "next/server";
import { z } from "zod";
import { maskEmail } from "@/lib/email";
import {
  getAdminEmail,
  verifyAdminAuth,
  verifyAdminPassword,
  readAdminConfig,
  writeAdminConfig,
  getClientIp,
  checkRateLimit,
  logSecurityEvent,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

const emailUpdateSchema = z.object({
  password: z.string().min(1).max(256),
  newEmail: z.string().trim().email("Please provide a valid email address.").max(160),
});

export async function GET(request: Request) {
  try {
    const email = await getAdminEmail();
    const isAuthed = await verifyAdminAuth(request);

    return NextResponse.json({
      success: true,
      maskedEmail: maskEmail(email),
      email: isAuthed ? email : undefined,
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to load admin email" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  try {
    const isAuthed = await verifyAdminAuth(request);
    if (!isAuthed) {
      logSecurityEvent({ event: "admin_email_update", status: "denied", ip, details: "no_session" });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Active admin session required." },
        { status: 401 }
      );
    }

    const limit = await checkRateLimit(`admin_email:${ip}`, 5, 15 * 60 * 1000);
    if (!limit.allowed) {
      logSecurityEvent({ event: "admin_email_update", status: "rate_limited", ip });
      return NextResponse.json(
        { success: false, message: "Too many attempts. Please try again later." },
        { status: 429 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = emailUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid request payload." },
        { status: 400 }
      );
    }

    const passwordValid = await verifyAdminPassword(parsed.data.password);
    if (!passwordValid) {
      logSecurityEvent({ event: "admin_email_update", status: "denied", ip, details: "bad_password" });
      return NextResponse.json(
        { success: false, message: "Incorrect password. Authorization failed." },
        { status: 401 }
      );
    }

    const currentConfig = await readAdminConfig();
    currentConfig.adminEmail = parsed.data.newEmail;
    currentConfig.lastUpdated = new Date().toISOString();
    await writeAdminConfig(currentConfig);

    logSecurityEvent({ event: "admin_email_update", status: "success", ip });
    return NextResponse.json({
      success: true,
      message: `Admin recovery email updated to ${maskEmail(parsed.data.newEmail)}.`,
      maskedEmail: maskEmail(parsed.data.newEmail),
    });
  } catch {
    logSecurityEvent({ event: "admin_email_update", status: "error", ip });
    return NextResponse.json(
      { success: false, message: "Failed to update email" },
      { status: 500 }
    );
  }
}
