import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import { z } from "zod";
import {
  CompanyInfo,
  DEFAULT_COMPANY_INFO,
  DEFAULT_HERO_TRUST,
  HeroTrustConfig,
} from "@/data/agencyData";
import { verifyAdminAuth, getClientIp, logSecurityEvent } from "@/lib/auth";
import { isSafeUrl, safeUrlSchema } from "@/lib/validation";
import { saveBase64Image, MAX_AVATAR_IMAGE_BYTES } from "@/lib/upload";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
};

const COMPANY_INFO_FILE = path.join(process.cwd(), "src", "data", "companyInfo.json");

const socialLinkSchema = z.object({
  url: safeUrlSchema.optional(),
  enabled: z.boolean().optional(),
});

const heroAvatarSchema = z.object({
  avatar: z
    .string()
    .trim()
    .min(1, "Avatar image is required.")
    .max(1_500_000)
    .refine(
      (val) => val.startsWith("data:image/") || isSafeUrl(val),
      { message: "Avatar must be an uploaded image or valid http(s)/relative URL." }
    ),
  name: z.string().trim().min(1, "Client name is required.").max(40),
  alt: z.string().trim().max(160).optional().default(""),
});

const heroTrustSchema = z.object({
  clientCount: z.string().trim().min(1).max(30),
  clientLabel: z.string().trim().min(1).max(60),
  rating: z.string().trim().min(1).max(20),
  ratingLabel: z.string().trim().max(60).optional().default("(Client Rating)"),
  avatars: z.array(heroAvatarSchema).min(1, "Keep at least 1 avatar.").max(6, "Maximum 6 avatars allowed."),
});

const companyInfoUpdateSchema = z.object({
  email: z.string().trim().email().max(160).optional(),
  emailLabel: z.string().trim().max(100).optional(),
  primaryPhone: z.string().trim().max(40).optional(),
  primaryPhoneLabel: z.string().trim().max(100).optional(),
  secondaryPhone: z.string().trim().max(40).optional(),
  secondaryPhoneLabel: z.string().trim().max(100).optional(),
  whatsappNumber: z.string().trim().max(40).optional(),
  whatsappMessage: z.string().trim().max(300).optional(),
  officeName: z.string().trim().max(120).optional(),
  address: z.string().trim().max(300).optional(),
  tagline: z.string().trim().max(200).optional(),
  socialLinks: z
    .object({
      linkedin: socialLinkSchema.optional(),
      twitter: socialLinkSchema.optional(),
      instagram: socialLinkSchema.optional(),
      facebook: socialLinkSchema.optional(),
    })
    .optional(),
  heroTrust: heroTrustSchema.optional(),
});

async function readCompanyInfo(): Promise<CompanyInfo> {
  try {
    const data = await fs.readFile(COMPANY_INFO_FILE, "utf-8");
    const parsed = JSON.parse(data);
    return {
      ...DEFAULT_COMPANY_INFO,
      ...parsed,
      socialLinks: {
        linkedin: {
          url: parsed.socialLinks?.linkedin?.url ?? DEFAULT_COMPANY_INFO.socialLinks?.linkedin?.url ?? "",
          enabled:
            parsed.socialLinks?.linkedin?.enabled !== undefined
              ? Boolean(parsed.socialLinks.linkedin.enabled)
              : true,
        },
        twitter: {
          url: parsed.socialLinks?.twitter?.url ?? DEFAULT_COMPANY_INFO.socialLinks?.twitter?.url ?? "",
          enabled:
            parsed.socialLinks?.twitter?.enabled !== undefined
              ? Boolean(parsed.socialLinks.twitter.enabled)
              : true,
        },
        instagram: {
          url: parsed.socialLinks?.instagram?.url ?? DEFAULT_COMPANY_INFO.socialLinks?.instagram?.url ?? "",
          enabled:
            parsed.socialLinks?.instagram?.enabled !== undefined
              ? Boolean(parsed.socialLinks.instagram.enabled)
              : true,
        },
        facebook: {
          url: parsed.socialLinks?.facebook?.url ?? DEFAULT_COMPANY_INFO.socialLinks?.facebook?.url ?? "",
          enabled:
            parsed.socialLinks?.facebook?.enabled !== undefined
              ? Boolean(parsed.socialLinks.facebook.enabled)
              : true,
        },
      },
      heroTrust: {
        clientCount: parsed.heroTrust?.clientCount || DEFAULT_HERO_TRUST.clientCount,
        clientLabel: parsed.heroTrust?.clientLabel || DEFAULT_HERO_TRUST.clientLabel,
        rating: parsed.heroTrust?.rating || DEFAULT_HERO_TRUST.rating,
        ratingLabel: parsed.heroTrust?.ratingLabel !== undefined ? parsed.heroTrust.ratingLabel : DEFAULT_HERO_TRUST.ratingLabel,
        avatars:
          Array.isArray(parsed.heroTrust?.avatars) && parsed.heroTrust.avatars.length > 0
            ? parsed.heroTrust.avatars
            : DEFAULT_HERO_TRUST.avatars,
      },
    };
  } catch {
    return DEFAULT_COMPANY_INFO;
  }
}

async function writeCompanyInfo(info: CompanyInfo): Promise<void> {
  await fs.writeFile(COMPANY_INFO_FILE, JSON.stringify(info, null, 2), "utf-8");
}

export async function GET() {
  try {
    const companyInfo = await readCompanyInfo();
    return NextResponse.json({ success: true, companyInfo }, { headers: NO_CACHE_HEADERS });
  } catch {
    return NextResponse.json(
      {
        success: false,
        message: "Failed to fetch company info",
        companyInfo: DEFAULT_COMPANY_INFO,
      },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  return handleUpdate(request);
}

export async function PUT(request: Request) {
  return handleUpdate(request);
}

async function handleUpdate(request: Request) {
  const ip = getClientIp(request);
  const isAuthorized = await verifyAdminAuth(request);
  if (!isAuthorized) {
    logSecurityEvent({ event: "company_info_update", status: "denied", ip });
    return NextResponse.json(
      { success: false, message: "Unauthorized. Admin authentication required." },
      { status: 401 }
    );
  }

  try {
    const rawBody = await request.json().catch(() => null);
    const parsed = companyInfoUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid company information payload." },
        { status: 400, headers: NO_CACHE_HEADERS }
      );
    }

    const body = parsed.data;
    const existing = await readCompanyInfo();

    let nextHeroTrust: HeroTrustConfig = existing.heroTrust || DEFAULT_HERO_TRUST;
    if (body.heroTrust) {
      try {
        const processedAvatars = await Promise.all(
          body.heroTrust.avatars.map(async (item, index) => ({
            avatar: await saveBase64Image(item.avatar, "hero", `client_${index + 1}`, MAX_AVATAR_IMAGE_BYTES),
            name: item.name,
            alt: item.alt || `${item.name} — UNIQUOVA Client Partner`,
          }))
        );
        nextHeroTrust = {
          clientCount: body.heroTrust.clientCount,
          clientLabel: body.heroTrust.clientLabel,
          rating: body.heroTrust.rating,
          ratingLabel: body.heroTrust.ratingLabel ?? DEFAULT_HERO_TRUST.ratingLabel,
          avatars: processedAvatars,
        };
      } catch (uploadErr) {
        return NextResponse.json(
          {
            success: false,
            message: uploadErr instanceof Error ? uploadErr.message : "Invalid avatar image upload.",
          },
          { status: 400, headers: NO_CACHE_HEADERS }
        );
      }
    }

    const updated: CompanyInfo = {
      email: body.email || existing.email,
      emailLabel: body.emailLabel !== undefined ? body.emailLabel : existing.emailLabel || "Inquiries & RFPs",
      primaryPhone: body.primaryPhone || existing.primaryPhone,
      primaryPhoneLabel:
        body.primaryPhoneLabel !== undefined
          ? body.primaryPhoneLabel
          : existing.primaryPhoneLabel || "Mon – Fri, 9am – 6pm IST",
      secondaryPhone: body.secondaryPhone !== undefined ? body.secondaryPhone : existing.secondaryPhone,
      secondaryPhoneLabel:
        body.secondaryPhoneLabel !== undefined
          ? body.secondaryPhoneLabel
          : existing.secondaryPhoneLabel || "Mon – Sat, 9:30 AM – 7:00 PM IST",
      whatsappNumber: body.whatsappNumber || existing.whatsappNumber,
      whatsappMessage: body.whatsappMessage !== undefined ? body.whatsappMessage : existing.whatsappMessage,
      officeName: body.officeName || existing.officeName,
      address: body.address || existing.address,
      tagline: body.tagline || existing.tagline,
      heroTrust: nextHeroTrust,
      socialLinks: {
        linkedin: {
          url: body.socialLinks?.linkedin?.url ?? existing.socialLinks?.linkedin?.url ?? "https://linkedin.com",
          enabled:
            body.socialLinks?.linkedin?.enabled !== undefined
              ? body.socialLinks.linkedin.enabled
              : existing.socialLinks?.linkedin?.enabled ?? true,
        },
        twitter: {
          url: body.socialLinks?.twitter?.url ?? existing.socialLinks?.twitter?.url ?? "https://twitter.com",
          enabled:
            body.socialLinks?.twitter?.enabled !== undefined
              ? body.socialLinks.twitter.enabled
              : existing.socialLinks?.twitter?.enabled ?? true,
        },
        instagram: {
          url: body.socialLinks?.instagram?.url ?? existing.socialLinks?.instagram?.url ?? "https://instagram.com",
          enabled:
            body.socialLinks?.instagram?.enabled !== undefined
              ? body.socialLinks.instagram.enabled
              : existing.socialLinks?.instagram?.enabled ?? true,
        },
        facebook: {
          url: body.socialLinks?.facebook?.url ?? existing.socialLinks?.facebook?.url ?? "https://facebook.com",
          enabled:
            body.socialLinks?.facebook?.enabled !== undefined
              ? body.socialLinks.facebook.enabled
              : existing.socialLinks?.facebook?.enabled ?? true,
        },
      },
      lastUpdated: new Date().toISOString(),
    };

    await writeCompanyInfo(updated);
    logSecurityEvent({ event: "company_info_update", status: "success", ip });

    return NextResponse.json(
      {
        success: true,
        message: "Company contact information & brand tagline updated successfully!",
        companyInfo: updated,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to update company information" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
