import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import { z } from "zod";
import { IndustryItem } from "@/data/agencyData";
import { verifyAdminAuth, getClientIp, logSecurityEvent } from "@/lib/auth";
import { saveBase64Image } from "@/lib/upload";
import { slicePaginated } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
};

const DATA_FILE = path.join(process.cwd(), "src", "data", "industries.json");

const industrySchema = z.object({
  id: z.string().trim().min(1, "Sector ID and Title are required").max(100),
  title: z.string().trim().min(1, "Sector ID and Title are required").max(160),
  tag: z.string().trim().max(100).optional(),
  icon: z.string().trim().max(60).optional(),
  image: z.string().max(8_000_000).optional(),
  order: z.coerce.number().int().min(0).max(1000).optional(),
  accent: z
    .object({
      bg: z.string().max(200),
      border: z.string().max(200),
      badge: z.string().max(200),
      badgeText: z.string().max(200),
      glow: z.string().max(100),
    })
    .optional(),
  description: z.string().max(2000).optional(),
  solutions: z.array(z.string().max(300)).max(20).optional(),
  metrics: z.array(z.object({ label: z.string().max(80), value: z.string().max(80) })).max(10).optional(),
  floatingBadges: z
    .array(z.object({ text: z.string().max(100), sub: z.string().max(100).optional() }))
    .max(10)
    .optional(),
  whyUniquova: z.array(z.string().max(300)).max(15).optional(),
});

async function readIndustries(): Promise<IndustryItem[]> {
  try {
    const data = await fs.readFile(DATA_FILE, "utf-8");
    const items = JSON.parse(data);
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

async function writeIndustries(items: IndustryItem[]): Promise<void> {
  await fs.writeFile(DATA_FILE, JSON.stringify(items, null, 2), "utf-8");
}

async function upsertIndustry(rawBody: unknown) {
  const parsed = industrySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, message: parsed.error.issues[0]?.message || "Sector ID and Title are required" },
      { status: 400 }
    );
  }

  const body = parsed.data;
  const industries = await readIndustries();

  let image = body.image || "/images/industries/ecommerce.jpg";
  if (image.startsWith("data:")) {
    image = await saveBase64Image(image, "industries", "industry_cover");
  }

  const industryId = body.id;
  const existingIndex = industries.findIndex((i) => i.id === industryId);

  const industryItem: IndustryItem = {
    id: industryId,
    title: body.title,
    tag: body.tag || "Specialized Sector",
    icon: body.icon || "ShoppingBag",
    image,
    order: typeof body.order === "number" ? body.order : industries.length + 1,
    accent: body.accent || {
      bg: "from-emerald-500/10 via-purple-500/5 to-transparent",
      border: "border-emerald-500/20",
      badge: "bg-emerald-50 text-emerald-700 border-emerald-200",
      badgeText: "text-emerald-600",
      glow: "rgba(16, 185, 129, 0.15)",
    },
    description: body.description || "",
    solutions: body.solutions || [],
    metrics: body.metrics || [],
    floatingBadges: body.floatingBadges || [],
    whyUniquova: body.whyUniquova || [],
  };

  if (existingIndex >= 0) {
    industries[existingIndex] = industryItem;
  } else {
    industries.push(industryItem);
  }

  await writeIndustries(industries);
  return NextResponse.json({ success: true, industry: industryItem }, { headers: NO_CACHE_HEADERS });
}

export async function GET(request: Request) {
  try {
    const items = await readIndustries();
    items.sort((a, b) => (a.order || 0) - (b.order || 0));
    return NextResponse.json(
      { success: true, industries: slicePaginated(items, request.url, 100, 100), total: items.length },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to load industries" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "industries_create", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);
    const res = await upsertIndustry(body);
    if (res.ok) logSecurityEvent({ event: "industries_create", status: "success", ip });
    return res;
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to save industry";
    return NextResponse.json({ success: false, message: msg }, { status: 400, headers: NO_CACHE_HEADERS });
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "industries_update", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);

    if (body && Array.isArray(body.industries)) {
      const reorderSchema = z.array(z.object({ id: z.string().min(1), order: z.coerce.number().int().optional() })).max(100);
      const parsed = reorderSchema.safeParse(body.industries);
      if (!parsed.success) {
        return NextResponse.json({ success: false, message: "Invalid reorder payload" }, { status: 400 });
      }
      const existing = await readIndustries();
      const orderMap = new Map(parsed.data.map((it, idx) => [it.id, it.order ?? idx + 1]));
      const updated = existing.map((ind) => (orderMap.has(ind.id) ? { ...ind, order: orderMap.get(ind.id)! } : ind));
      updated.sort((a, b) => (a.order || 0) - (b.order || 0));
      await writeIndustries(updated);
      logSecurityEvent({ event: "industries_reorder", status: "success", ip });
      return NextResponse.json({ success: true, industries: updated }, { headers: NO_CACHE_HEADERS });
    }

    if (body && typeof body.id === "string") {
      const res = await upsertIndustry(body);
      if (res.ok) logSecurityEvent({ event: "industries_update", status: "success", ip, details: body.id });
      return res;
    }

    return NextResponse.json({ success: false, message: "Invalid payload" }, { status: 400 });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to update industry";
    return NextResponse.json({ success: false, message: msg }, { status: 400, headers: NO_CACHE_HEADERS });
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "industries_delete", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, message: "Industry ID is required" }, { status: 400 });
    }

    const industries = await readIndustries();
    const filtered = industries.filter((i) => i.id !== id);
    if (filtered.length === industries.length) {
      return NextResponse.json({ success: false, message: "Industry not found" }, { status: 404 });
    }

    await writeIndustries(filtered);
    logSecurityEvent({ event: "industries_delete", status: "success", ip, details: id });
    return NextResponse.json({ success: true, message: "Industry removed successfully" }, { headers: NO_CACHE_HEADERS });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete industry" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
