import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { TestimonialItem, TESTIMONIALS_DATA } from "@/data/agencyData";
import {
  verifyAdminAuth,
  getClientIp,
  checkRateLimit,
  logSecurityEvent,
} from "@/lib/auth";
import { validateBase64Image, MAX_AVATAR_IMAGE_BYTES } from "@/lib/upload";
import {
  feedbackPostSchema,
  feedbackPutSchema,
  isSafeUrl,
  verifyBotProtection,
  slicePaginated,
} from "@/lib/validation";

export const dynamic = "force-dynamic";

const TESTIMONIALS_FILE = path.join(process.cwd(), "src", "data", "testimonials.json");
const USER_TESTIMONIALS_FILE = path.join(process.cwd(), "src", "data", "userTestimonials.json");

async function readTestimonials(): Promise<TestimonialItem[]> {
  try {
    const data = await fs.readFile(TESTIMONIALS_FILE, "utf-8");
    return JSON.parse(data);
  } catch {
    try {
      let initial: TestimonialItem[] = [...TESTIMONIALS_DATA];
      try {
        const userData = await fs.readFile(USER_TESTIMONIALS_FILE, "utf-8");
        const parsed = JSON.parse(userData);
        if (Array.isArray(parsed) && parsed.length > 0) {
          initial = [...parsed, ...initial];
        }
      } catch {
        // ignore
      }
      await fs.writeFile(TESTIMONIALS_FILE, JSON.stringify(initial, null, 2), "utf-8");
      return initial;
    } catch {
      return [...TESTIMONIALS_DATA];
    }
  }
}

async function writeTestimonials(data: TestimonialItem[]): Promise<boolean> {
  try {
    await fs.writeFile(TESTIMONIALS_FILE, JSON.stringify(data, null, 2), "utf-8");
    try {
      const userOnly = data.filter((item) => item.isUserSubmitted);
      await fs.writeFile(USER_TESTIMONIALS_FILE, JSON.stringify(userOnly, null, 2), "utf-8");
    } catch {
      // ignore secondary write error
    }
    return true;
  } catch {
    console.error("Error writing testimonials.json");
    return false;
  }
}

function stripTags(val: string): string {
  return val.replace(/[<>]/g, "").trim();
}

function sanitizeAvatar(rawAvatar: string | undefined, fallback: string): string {
  if (!rawAvatar || typeof rawAvatar !== "string") return fallback;
  const trimmed = rawAvatar.trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith("data:")) {
    // Blocks SVG/HTML, enforces <= 1MB, validates binary magic bytes
    validateBase64Image(trimmed, MAX_AVATAR_IMAGE_BYTES);
    return trimmed;
  }
  if (isSafeUrl(trimmed) && (trimmed.startsWith("https://") || trimmed.startsWith("http://") || trimmed.startsWith("/"))) {
    return trimmed;
  }
  return fallback;
}

export async function GET(request: Request) {
  try {
    const testimonials = await readTestimonials();
    return NextResponse.json({
      success: true,
      testimonials: slicePaginated(testimonials, request.url, 100, 100),
      total: testimonials.length,
    });
  } catch {
    return NextResponse.json(
      { success: false, error: "Failed to load testimonials." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);

  try {
    const isAdmin = await verifyAdminAuth(request);

    if (!isAdmin) {
      const limit = await checkRateLimit(`feedback_submit:${ip}`, 5, 15 * 60 * 1000);
      if (!limit.allowed) {
        logSecurityEvent({ event: "feedback_submit", status: "rate_limited", ip });
        return NextResponse.json(
          { success: false, error: `Too many submissions. Please wait ${limit.retryAfterSeconds}s.` },
          { status: 429 }
        );
      }
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "Invalid request payload." }, { status: 400 });
    }

    if (!isAdmin) {
      const botCheck = await verifyBotProtection(body, ip);
      if (!botCheck.ok) {
        logSecurityEvent({ event: "feedback_submit", status: "denied", ip, details: "bot_check" });
        return NextResponse.json(
          { success: false, error: botCheck.error || "Verification failed." },
          { status: 400 }
        );
      }
    }

    const parsed = feedbackPostSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid feedback data." },
        { status: 400 }
      );
    }

    const cleanName = stripTags(parsed.data.name);
    const cleanCompany = stripTags(parsed.data.company || "Verified Client");
    const cleanRole = stripTags(parsed.data.role || "Client");
    const cleanService = stripTags(parsed.data.tag || parsed.data.service || "Digital Services");
    const cleanQuote = stripTags(parsed.data.quote);
    const numericRating = Math.min(5, Math.max(1, Math.round(parsed.data.rating)));

    const defaultAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(
      cleanName
    )}&background=7545F5&color=fff&bold=true`;

    let safeAvatar: string;
    try {
      safeAvatar = sanitizeAvatar(parsed.data.avatar, defaultAvatar);
    } catch (err) {
      return NextResponse.json(
        { success: false, error: err instanceof Error ? err.message : "Invalid avatar image." },
        { status: 400 }
      );
    }

    const shortId = crypto.randomUUID().slice(0, 8);
    const newTestimonial: TestimonialItem = {
      id: isAdmin ? `review_${shortId}` : `client_${shortId}`,
      name: cleanName,
      handle: `@${cleanName.toLowerCase().replace(/[^a-z0-9]/g, "_")}`,
      role: cleanRole,
      company: cleanCompany,
      avatar: safeAvatar,
      quote: cleanQuote,
      rating: numericRating,
      tag: cleanService,
      platform: isAdmin ? parsed.data.platform || "verified" : "verified",
      createdAt: new Date().toISOString(),
      isUserSubmitted: isAdmin ? Boolean(parsed.data.isUserSubmitted) : true,
    };

    const currentList = await readTestimonials();
    currentList.unshift(newTestimonial);
    await writeTestimonials(currentList);

    if (isAdmin) {
      logSecurityEvent({ event: "feedback_create", status: "success", ip, details: newTestimonial.id });
    }

    return NextResponse.json({
      success: true,
      message: isAdmin ? "New review added successfully!" : "Testimonial verified and published successfully!",
      testimonial: newTestimonial,
    });
  } catch {
    console.error("API Feedback Submission Error");
    return NextResponse.json(
      { success: false, error: "Internal server error processing feedback." },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  try {
    const isAuthorized = await verifyAdminAuth(request);
    if (!isAuthorized) {
      logSecurityEvent({ event: "feedback_update", status: "denied", ip });
      return NextResponse.json(
        { success: false, error: "Unauthorized. Valid admin credentials required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = feedbackPutSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid update payload." },
        { status: 400 }
      );
    }

    const currentList = await readTestimonials();
    const index = currentList.findIndex((item) => item.id === parsed.data.id);
    if (index === -1) {
      return NextResponse.json({ success: false, error: "Testimonial not found." }, { status: 404 });
    }

    const existing = currentList[index];
    const cleanName = parsed.data.name ? stripTags(parsed.data.name) : existing.name;
    const cleanCompany = parsed.data.company !== undefined ? stripTags(parsed.data.company) : existing.company;
    const cleanRole = parsed.data.role !== undefined ? stripTags(parsed.data.role) : existing.role;
    const cleanService =
      parsed.data.tag || parsed.data.service
        ? stripTags(parsed.data.tag || parsed.data.service || existing.tag)
        : existing.tag;
    const cleanQuote = parsed.data.quote ? stripTags(parsed.data.quote) : existing.quote;
    const numericRating =
      parsed.data.rating !== undefined ? Math.min(5, Math.max(1, Math.round(parsed.data.rating))) : existing.rating;

    let safeAvatar = existing.avatar;
    if (parsed.data.avatar !== undefined) {
      try {
        safeAvatar = sanitizeAvatar(parsed.data.avatar, existing.avatar);
      } catch (err) {
        return NextResponse.json(
          { success: false, error: err instanceof Error ? err.message : "Invalid avatar image." },
          { status: 400 }
        );
      }
    }

    currentList[index] = {
      ...existing,
      name: cleanName,
      handle: `@${cleanName.toLowerCase().replace(/[^a-z0-9]/g, "_")}`,
      company: cleanCompany,
      role: cleanRole,
      tag: cleanService,
      quote: cleanQuote,
      rating: numericRating,
      avatar: safeAvatar,
      platform: parsed.data.platform || existing.platform || "verified",
      isUserSubmitted:
        parsed.data.isUserSubmitted !== undefined ? parsed.data.isUserSubmitted : existing.isUserSubmitted,
    };

    await writeTestimonials(currentList);
    logSecurityEvent({ event: "feedback_update", status: "success", ip, details: parsed.data.id });

    return NextResponse.json({
      success: true,
      message: "Testimonial updated successfully!",
      testimonial: currentList[index],
    });
  } catch {
    return NextResponse.json(
      { success: false, error: "Internal server error updating testimonial." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  try {
    const isAuthorized = await verifyAdminAuth(request);
    if (!isAuthorized) {
      logSecurityEvent({ event: "feedback_delete", status: "denied", ip });
      return NextResponse.json(
        { success: false, error: "Unauthorized. Valid admin credentials required." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    let id = searchParams.get("id");

    if (!id) {
      try {
        const body = await request.json();
        id = typeof body?.id === "string" ? body.id : null;
      } catch {
        // no body
      }
    }

    if (!id) {
      return NextResponse.json(
        { success: false, error: "Review ID parameter is required." },
        { status: 400 }
      );
    }

    const currentList = await readTestimonials();
    const filtered = currentList.filter((item) => item.id !== id);
    if (filtered.length === currentList.length) {
      return NextResponse.json(
        { success: false, error: "Testimonial with specified ID was not found." },
        { status: 404 }
      );
    }

    await writeTestimonials(filtered);
    logSecurityEvent({ event: "feedback_delete", status: "success", ip, details: id });

    return NextResponse.json({
      success: true,
      message: "Review successfully deleted and removed from website testimonials.",
      deletedId: id,
      remainingCount: filtered.length,
    });
  } catch {
    return NextResponse.json(
      { success: false, error: "Internal server error deleting testimonial." },
      { status: 500 }
    );
  }
}
