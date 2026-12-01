import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { z } from "zod";
import { FounderStory, BrandWorkItem } from "@/data/agencyData";
import { verifyAdminAuth, getClientIp, logSecurityEvent } from "@/lib/auth";
import { saveBase64Image } from "@/lib/upload";
import { safeUrlSchema, slicePaginated } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
};

const DATA_FILE = path.join(process.cwd(), "src", "data", "trustedFounders.json");

const metricSchema = z.object({ label: z.string().max(80), value: z.string().max(80) });

const workItemSchema = z.object({
  id: z.string().max(100).optional(),
  companyName: z.string().max(120).optional(),
  category: z.string().max(100).optional(),
  title: z.string().max(160).optional(),
  image: z.string().max(8_000_000).optional(),
  caption: z.string().max(200).optional(),
  quote: z.string().max(1000).optional(),
  founderName: z.string().max(120).optional(),
  founderRole: z.string().max(120).optional(),
  metrics: z.array(metricSchema).max(10).optional(),
  summary: z.string().max(1000).optional(),
  projectLink: safeUrlSchema.optional(),
});

const founderCreateSchema = z.object({
  companyName: z.string().trim().max(120).optional(),
  companyCategory: z.string().trim().max(120).optional(),
  logoType: z.enum(["megahr", "913", "ruuster", "euroteam", "needle", "outset", "custom"]).optional(),
  customLogoUrl: z.string().max(8_000_000).optional(),
  hideCompanyName: z.boolean().optional(),
  quote: z.string().trim().min(1, "Founder Name and Quote are required.").max(1000),
  founderName: z.string().trim().min(1, "Founder Name and Quote are required.").max(120),
  founderRole: z.string().trim().max(120).optional(),
  founderAvatar: z.string().max(8_000_000).optional(),
  projectLink: safeUrlSchema.optional(),
  accentColor: z.string().trim().max(30).optional(),
  metrics: z.array(metricSchema).max(10).optional(),
  caseStudySummary: z.string().trim().max(1000).optional(),
  workImages: z.array(workItemSchema).max(30).optional(),
});

const founderUpdateSchema = founderCreateSchema.partial().extend({
  id: z.string().trim().min(1, "Story ID is required for update.").max(100),
  order: z.coerce.number().int().min(0).max(1000).optional(),
  featured: z.boolean().optional(),
});

async function readFounders(): Promise<FounderStory[]> {
  try {
    const data = await fs.readFile(DATA_FILE, "utf-8");
    const items = JSON.parse(data);
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

async function writeFounders(items: FounderStory[]): Promise<void> {
  await fs.writeFile(DATA_FILE, JSON.stringify(items, null, 2), "utf-8");
}

function distributeWorkImages(workImages: BrandWorkItem[]) {
  if (!Array.isArray(workImages) || workImages.length === 0) {
    return { col1: [], col2: [] };
  }
  const col1 = workImages.filter((_, i) => i % 2 === 0);
  const col2 = workImages.filter((_, i) => i % 2 !== 0);
  return {
    col1: col1.length > 0 ? col1 : workImages,
    col2: col2.length > 0 ? col2 : workImages,
  };
}

export async function GET(request: Request) {
  try {
    const items = await readFounders();
    items.sort((a, b) => (a.order || 0) - (b.order || 0));
    return NextResponse.json(
      { success: true, stories: slicePaginated(items, request.url, 100, 100), total: items.length },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to load founder stories" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "founders_create", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin access required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = founderCreateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid founder story payload." },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const items = await readFounders();
    const newId = `founder-${crypto.randomUUID().slice(0, 8)}`;
    const nextOrder = items.length > 0 ? Math.max(...items.map((i) => i.order || 0)) + 1 : 1;

    const savedAvatar = d.founderAvatar
      ? await saveBase64Image(d.founderAvatar, "trusted_founders", "avatar")
      : "/images/team/team-1.jpg";

    const savedCustomLogo = d.customLogoUrl
      ? await saveBase64Image(d.customLogoUrl, "trusted_founders", "logo")
      : undefined;

    const processedWorkImages: BrandWorkItem[] = [];
    if (Array.isArray(d.workImages)) {
      for (let i = 0; i < d.workImages.length; i++) {
        const w = d.workImages[i];
        const savedImg = w.image
          ? await saveBase64Image(w.image, "trusted_founders", "deliverable")
          : "/images/portfolio/apex_ecommerce.jpg";
        processedWorkImages.push({
          id: w.id || `work-${crypto.randomUUID().slice(0, 8)}-${i}`,
          companyName: w.companyName || d.companyName || "",
          category: w.category || "Deliverable",
          title: w.title || `${d.companyName || "Brand"} Showcase ${i + 1}`,
          image: savedImg,
          caption: w.caption || w.title || "Showcase",
          quote: w.quote || d.quote,
          founderName: w.founderName || d.founderName,
          founderRole: w.founderRole || d.founderRole || "Founder & CEO",
          metrics: w.metrics || [],
          summary: w.summary || "",
          projectLink: w.projectLink || d.projectLink || "/our-work",
        });
      }
    }

    const { col1, col2 } = distributeWorkImages(processedWorkImages);

    const newStory: FounderStory = {
      id: newId,
      companyName: d.companyName || "",
      companyCategory: d.companyCategory || "AI Brand Transformation",
      logoType: d.logoType || "outset",
      customLogoUrl: savedCustomLogo,
      hideCompanyName: !!d.hideCompanyName,
      quote: d.quote,
      founderName: d.founderName,
      founderRole: d.founderRole || "Founder & CEO",
      founderAvatar: savedAvatar,
      projectLink: d.projectLink?.trim() || "/our-work",
      accentColor: d.accentColor || "#7545F5",
      metrics: d.metrics || [],
      caseStudySummary: d.caseStudySummary || "",
      workImages: processedWorkImages,
      col1Items: col1,
      col2Items: col2,
      order: nextOrder,
      featured: true,
    };

    items.push(newStory);
    await writeFounders(items);
    logSecurityEvent({ event: "founders_create", status: "success", ip, details: newId });

    return NextResponse.json({
      success: true,
      story: newStory,
      message: "Founder story created successfully.",
    });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to create founder story";
    return NextResponse.json({ success: false, message: msg }, { status: 400 });
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "founders_update", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin access required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);

    if (body && body.action === "reorder" && Array.isArray(body.orders)) {
      const reorderSchema = z.array(z.object({ id: z.string().min(1), order: z.coerce.number().int() })).max(100);
      const parsedReorder = reorderSchema.safeParse(body.orders);
      if (!parsedReorder.success) {
        return NextResponse.json({ success: false, message: "Invalid reorder payload." }, { status: 400 });
      }
      const items = await readFounders();
      for (const ord of parsedReorder.data) {
        const item = items.find((i) => i.id === ord.id);
        if (item) item.order = ord.order;
      }
      items.sort((a, b) => (a.order || 0) - (b.order || 0));
      await writeFounders(items);
      logSecurityEvent({ event: "founders_reorder", status: "success", ip });
      return NextResponse.json({ success: true, message: "Stories reordered successfully." });
    }

    const parsed = founderUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid founder update payload." },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const items = await readFounders();
    const index = items.findIndex((i) => i.id === d.id);
    if (index === -1) {
      return NextResponse.json({ success: false, message: "Founder story not found." }, { status: 404 });
    }

    const existing = items[index];
    let savedAvatar = existing.founderAvatar;
    if (d.founderAvatar && d.founderAvatar !== existing.founderAvatar) {
      savedAvatar = await saveBase64Image(d.founderAvatar, "trusted_founders", "avatar");
    }

    let savedCustomLogo = existing.customLogoUrl;
    if (d.customLogoUrl !== undefined && d.customLogoUrl !== existing.customLogoUrl) {
      savedCustomLogo = d.customLogoUrl
        ? await saveBase64Image(d.customLogoUrl, "trusted_founders", "logo")
        : undefined;
    }

    let processedWorkImages = existing.workImages;
    if (Array.isArray(d.workImages)) {
      processedWorkImages = [];
      for (let i = 0; i < d.workImages.length; i++) {
        const w = d.workImages[i];
        let savedImg = w.image;
        if (w.image && w.image.startsWith("data:")) {
          savedImg = await saveBase64Image(w.image, "trusted_founders", "deliverable");
        }
        processedWorkImages.push({
          id: w.id || `work-${crypto.randomUUID().slice(0, 8)}-${i}`,
          companyName: w.companyName || d.companyName || existing.companyName || "",
          category: w.category || "Deliverable",
          title: w.title || `${d.companyName || existing.companyName} Showcase ${i + 1}`,
          image: savedImg || "/images/portfolio/apex_ecommerce.jpg",
          caption: w.caption || w.title || "Showcase",
          quote: w.quote || d.quote || existing.quote,
          founderName: w.founderName || d.founderName || existing.founderName,
          founderRole: w.founderRole || d.founderRole || existing.founderRole,
          metrics: w.metrics || [],
          summary: w.summary || "",
          projectLink: w.projectLink || d.projectLink || existing.projectLink || "/our-work",
        });
      }
    }

    const { col1, col2 } = distributeWorkImages(processedWorkImages);

    items[index] = {
      ...existing,
      companyName: d.companyName ?? existing.companyName,
      companyCategory: d.companyCategory ?? existing.companyCategory,
      logoType: d.logoType ?? existing.logoType,
      customLogoUrl: savedCustomLogo,
      hideCompanyName: d.hideCompanyName !== undefined ? !!d.hideCompanyName : existing.hideCompanyName,
      quote: d.quote ?? existing.quote,
      founderName: d.founderName ?? existing.founderName,
      founderRole: d.founderRole ?? existing.founderRole,
      founderAvatar: savedAvatar,
      projectLink: d.projectLink !== undefined ? d.projectLink.trim() : existing.projectLink,
      accentColor: d.accentColor ?? existing.accentColor,
      metrics: d.metrics ?? existing.metrics,
      caseStudySummary: d.caseStudySummary ?? existing.caseStudySummary,
      workImages: processedWorkImages,
      col1Items: col1,
      col2Items: col2,
      order: d.order !== undefined ? d.order : existing.order,
      featured: d.featured !== undefined ? d.featured : existing.featured,
    };

    await writeFounders(items);
    logSecurityEvent({ event: "founders_update", status: "success", ip, details: d.id });

    return NextResponse.json({
      success: true,
      story: items[index],
      message: "Founder story updated successfully.",
    });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to update founder story";
    return NextResponse.json({ success: false, message: msg }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "founders_delete", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin access required." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const queryId = searchParams.get("id");

    let id = queryId;
    if (!id) {
      try {
        const body = await request.json();
        id = typeof body?.id === "string" ? body.id : null;
      } catch {
        // no json body
      }
    }

    if (!id) {
      return NextResponse.json({ success: false, message: "Story ID is required." }, { status: 400 });
    }

    const items = await readFounders();
    const filtered = items.filter((i) => i.id !== id);
    if (filtered.length === items.length) {
      return NextResponse.json({ success: false, message: "Founder story not found." }, { status: 404 });
    }

    await writeFounders(filtered);
    logSecurityEvent({ event: "founders_delete", status: "success", ip, details: id });

    return NextResponse.json({
      success: true,
      message: "Founder story deleted successfully.",
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete founder story" },
      { status: 500 }
    );
  }
}
