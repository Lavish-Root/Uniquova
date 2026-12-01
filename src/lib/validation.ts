import { z } from "zod";

export function escapeHtml(input: string): string {
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export const safeUrlSchema = z
  .string()
  .max(500)
  .refine((val) => isSafeUrl(val), { message: "URL must be a relative path or http(s) URL." });

export function parsePagination(url: string, defaultLimit = 100, maxLimit = 100) {
  const { searchParams } = new URL(url);
  const rawPage = Number(searchParams.get("page") || "1");
  const rawLimit = searchParams.get("limit");
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const parsedLimit = rawLimit !== null ? Number(rawLimit) : defaultLimit;
  const limit =
    Number.isFinite(parsedLimit) && parsedLimit >= 1
      ? Math.min(Math.floor(parsedLimit), maxLimit)
      : defaultLimit;
  return { page, limit, start: (page - 1) * limit, hasLimitParam: rawLimit !== null };
}

export function slicePaginated<T>(items: T[], url: string, defaultLimit = 100, maxLimit = 100): T[] {
  const { start, limit } = parsePagination(url, defaultLimit, maxLimit);
  return items.slice(start, start + limit);
}

/**
 * Verify honeypot and optional Cloudflare Turnstile CAPTCHA token on public forms.
 */
export async function verifyBotProtection(
  body: Record<string, unknown>,
  ip: string
): Promise<{ ok: boolean; error?: string }> {
  // Reject automated bots filling hidden honeypot fields
  if (typeof body._hp === "string" && body._hp.trim().length > 0) {
    return { ok: false, error: "Bot submission rejected." };
  }

  const secretKey = process.env.TURNSTILE_SECRET_KEY;
  if (!secretKey) {
    return { ok: true };
  }

  const token = typeof body.cfTurnstileToken === "string" ? body.cfTurnstileToken.trim() : "";
  if (!token) {
    return { ok: false, error: "Please complete the verification check before submitting." };
  }

  try {
    const formData = new URLSearchParams();
    formData.append("secret", secretKey);
    formData.append("response", token);
    if (ip && ip !== "local") {
      formData.append("remoteip", ip);
    }

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: formData,
    });
    const data = (await res.json()) as { success?: boolean };
    if (!data.success) {
      return { ok: false, error: "Verification check failed. Please try again." };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "Unable to verify submission right now. Please try again." };
  }
}

export const contactPostSchema = z.object({
  name: z.string().trim().min(2, "Please enter your full name.").max(120),
  email: z.string().trim().email("Please provide a valid business email address.").max(160),
  phone: z.string().trim().max(40).optional().default(""),
  company: z.string().trim().max(120).optional().default("Direct Client"),
  service: z.string().trim().min(2, "Please select the service required.").max(120),
  description: z
    .string()
    .trim()
    .min(10, "Please describe your project requirements in at least 10 characters.")
    .max(3000),
  source: z.enum(["contact_modal", "contact_page", "direct"]).optional().default("contact_modal"),
  _hp: z.string().optional(),
  cfTurnstileToken: z.string().optional(),
});

export const whatsappCtaSchema = z.object({
  source: z.literal("whatsapp_cta"),
  name: z.string().trim().max(120).optional(),
  email: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(40).optional(),
  company: z.string().trim().max(120).optional(),
  service: z.string().trim().max(120).optional(),
  description: z.string().trim().max(500).optional(),
  _hp: z.string().optional(),
});

export const contactPatchSchema = z.object({
  id: z.string().trim().min(1).max(80),
  status: z.enum(["new", "contacted", "in_progress", "closed"]).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const feedbackPostSchema = z.object({
  name: z.string().trim().min(2, "Please enter a valid client name.").max(100),
  company: z.string().trim().max(100).optional(),
  role: z.string().trim().max(100).optional(),
  service: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(100).optional(),
  rating: z.coerce.number().min(1).max(5).optional().default(5),
  quote: z
    .string()
    .trim()
    .min(10, "Please provide detailed feedback (at least 10 characters).")
    .max(1500),
  avatar: z.string().max(1_500_000).optional(),
  platform: z.enum(["linkedin", "twitter", "verified"]).optional(),
  isUserSubmitted: z.boolean().optional(),
  _hp: z.string().optional(),
  cfTurnstileToken: z.string().optional(),
});

export const feedbackPutSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(2).max(100).optional(),
  company: z.string().trim().max(100).optional(),
  role: z.string().trim().max(100).optional(),
  service: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(100).optional(),
  rating: z.coerce.number().min(1).max(5).optional(),
  quote: z.string().trim().min(10).max(1500).optional(),
  avatar: z.string().max(1_500_000).optional(),
  platform: z.enum(["linkedin", "twitter", "verified"]).optional(),
  isUserSubmitted: z.boolean().optional(),
});
