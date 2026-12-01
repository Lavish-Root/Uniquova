import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { z } from "zod";
import { FeaturedWorkItem } from "@/data/agencyData";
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

const DATA_FILE = path.join(process.cwd(), "src", "data", "featuredWork.json");

const featuredWorkSchema = z.object({
  id: z.string().trim().max(100).optional(),
  title: z.string().trim().min(1, "Title and Domain are required").max(160),
  domain: z.string().trim().min(1, "Title and Domain are required").max(100),
  tagline: z.string().trim().max(200).optional(),
  image: z.string().max(8_000_000).optional(),
  domainLink: safeUrlSchema.optional(),
  order: z.coerce.number().int().min(0).max(1000).optional(),
});

async function readFeaturedWorks(): Promise<FeaturedWorkItem[]> {
  try {
    const data = await fs.readFile(DATA_FILE, "utf-8");
    const items = JSON.parse(data);
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

async function writeFeaturedWorks(items: FeaturedWorkItem[]): Promise<void> {
  await fs.writeFile(DATA_FILE, JSON.stringify(items, null, 2), "utf-8");
}

async function upsertFeaturedWork(rawBody: unknown) {
  const parsed = featuredWorkSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, message: parsed.error.issues[0]?.message || "Title and Domain are required" },
      { status: 400 }
    );
  }

  const body = parsed.data;
  const works = await readFeaturedWorks();

  let image = body.image || "/images/selected_work/QAxA8GI2uEu8q2zketxqbeX0Rg_480.webp";
  if (image.startsWith("data:")) {
    image = await saveBase64Image(image, "portfolio", "featured_work");
  }

  const featuredId = body.id || `featured-${crypto.randomUUID().slice(0, 8)}`;
  const existingIndex = works.findIndex((w) => w.id === featuredId);

  const featuredItem: FeaturedWorkItem = {
    id: featuredId,
    title: body.title,
    domain: body.domain,
    tagline: body.tagline,
    image,
    domainLink: body.domainLink || "/our-work",
    order: typeof body.order === "number" ? body.order : works.length + 1,
  };

  if (existingIndex >= 0) {
    works[existingIndex] = featuredItem;
  } else {
    works.push(featuredItem);
  }

  await writeFeaturedWorks(works);
  return NextResponse.json({ success: true, item: featuredItem }, { headers: NO_CACHE_HEADERS });
}

export async function GET(request: Request) {
  try {
    const items = await readFeaturedWorks();
    items.sort((a, b) => (a.order || 0) - (b.order || 0));
    return NextResponse.json(
      { success: true, items: slicePaginated(items, request.url, 100, 100), total: items.length },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to load featured work" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "featured_work_create", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);
    const res = await upsertFeaturedWork(body);
    if (res.ok) logSecurityEvent({ event: "featured_work_create", status: "success", ip });
    return res;
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to save featured work";
    return NextResponse.json({ success: false, message: msg }, { status: 400, headers: NO_CACHE_HEADERS });
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "featured_work_update", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);

    if (body && Array.isArray(body.items)) {
      const reorderSchema = z.array(z.object({ id: z.string().min(1), order: z.coerce.number().int().optional() })).max(100);
      const parsed = reorderSchema.safeParse(body.items);
      if (!parsed.success) {
        return NextResponse.json({ success: false, message: "Invalid reorder payload" }, { status: 400 });
      }
      const existing = await readFeaturedWorks();
      const orderMap = new Map(parsed.data.map((it, idx) => [it.id, it.order ?? idx + 1]));
      const updated = existing.map((w) => (orderMap.has(w.id) ? { ...w, order: orderMap.get(w.id)! } : w));
      updated.sort((a, b) => (a.order || 0) - (b.order || 0));
      await writeFeaturedWorks(updated);
      logSecurityEvent({ event: "featured_work_reorder", status: "success", ip });
      return NextResponse.json({ success: true, items: updated }, { headers: NO_CACHE_HEADERS });
    }

    if (body && typeof body.id === "string") {
      const res = await upsertFeaturedWork(body);
      if (res.ok) logSecurityEvent({ event: "featured_work_update", status: "success", ip, details: body.id });
      return res;
    }

    return NextResponse.json({ success: false, message: "Invalid payload" }, { status: 400 });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to update featured work";
    return NextResponse.json({ success: false, message: msg }, { status: 400, headers: NO_CACHE_HEADERS });
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "featured_work_delete", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, message: "Showcase ID is required" }, { status: 400 });
    }

    const works = await readFeaturedWorks();
    const filtered = works.filter((w) => w.id !== id);
    if (filtered.length === works.length) {
      return NextResponse.json({ success: false, message: "Showcase card not found" }, { status: 404 });
    }

    await writeFeaturedWorks(filtered);
    logSecurityEvent({ event: "featured_work_delete", status: "success", ip, details: id });
    return NextResponse.json({ success: true, message: "Showcase card removed successfully" }, { headers: NO_CACHE_HEADERS });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete showcase" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
