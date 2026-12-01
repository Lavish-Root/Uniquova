import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { z } from "zod";
import { SelectedWorkItem, DEFAULT_SELECTED_WORK } from "@/data/agencyData";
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

const DATA_FILE = path.join(process.cwd(), "src", "data", "selectedWork.json");

const selectedWorkCreateSchema = z.object({
  title: z.string().trim().min(1, "Title and Image Source URL are required.").max(160),
  src: z.string().trim().min(1, "Title and Image Source URL are required.").max(8_000_000),
  alt: z.string().trim().max(200).optional(),
  isVideo: z.boolean().optional(),
  videoSrc: safeUrlSchema.optional(),
});

const selectedWorkUpdateSchema = z.object({
  id: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(160).optional(),
  src: z.string().trim().max(8_000_000).optional(),
  alt: z.string().trim().max(200).optional(),
  isVideo: z.boolean().optional(),
  videoSrc: safeUrlSchema.optional(),
  order: z.coerce.number().int().min(0).max(1000).optional(),
});

function normalizeShowcaseImagePath(src: string): string {
  if (!src) return "/images/portfolio/apex_ecommerce.jpg";
  if (src.startsWith("data:") || src.startsWith("http://") || src.startsWith("https://")) {
    return src;
  }
  let p = src.trim();
  if (p.startsWith("opt/")) {
    const parts = p.split("/");
    const hash = parts[1] || "";
    return `/images/selected_work/${hash}_480.webp`;
  }
  if (p.includes("/images/selected_work/")) {
    return p.replace(/_\d+\.webp$/, "_480.webp");
  }
  if (!p.startsWith("/")) {
    p = "/" + p;
  }
  return p;
}

async function readSelectedWork(): Promise<SelectedWorkItem[]> {
  try {
    const data = await fs.readFile(DATA_FILE, "utf-8");
    const items = JSON.parse(data);
    if (Array.isArray(items)) {
      return items.map((i: SelectedWorkItem) => ({
        ...i,
        src: normalizeShowcaseImagePath(i.src),
      }));
    }
    return [];
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return DEFAULT_SELECTED_WORK.map((i: SelectedWorkItem) => ({
        ...i,
        src: normalizeShowcaseImagePath(i.src),
      }));
    }
    return [];
  }
}

async function writeSelectedWork(items: SelectedWorkItem[]): Promise<void> {
  await fs.writeFile(DATA_FILE, JSON.stringify(items, null, 2), "utf-8");
}

export async function GET(request: Request) {
  try {
    const items = await readSelectedWork();
    items.sort((a, b) => (a.order || 0) - (b.order || 0));
    return NextResponse.json(
      { success: true, items: slicePaginated(items, request.url, 100, 100), total: items.length },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to load selected work" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "selected_work_create", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin access required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = selectedWorkCreateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid showcase payload." },
        { status: 400 }
      );
    }

    const items = await readSelectedWork();
    const newId = `showcase-${crypto.randomUUID().slice(0, 8)}`;
    const nextOrder = items.length > 0 ? Math.max(...items.map((i) => i.order || 0)) + 1 : 1;

    const savedSrc = await saveBase64Image(parsed.data.src, "selected_work", "showcase");

    const newItem: SelectedWorkItem = {
      id: newId,
      title: parsed.data.title,
      src: normalizeShowcaseImagePath(savedSrc),
      alt: (parsed.data.alt || parsed.data.title).trim(),
      isVideo: Boolean(parsed.data.isVideo),
      videoSrc: parsed.data.videoSrc?.trim() || undefined,
      order: nextOrder,
    };

    items.push(newItem);
    await writeSelectedWork(items);
    logSecurityEvent({ event: "selected_work_create", status: "success", ip, details: newId });

    return NextResponse.json({ success: true, item: newItem, items });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to add showcase";
    return NextResponse.json({ success: false, message: msg }, { status: 400 });
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "selected_work_update", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin access required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);

    if (body && Array.isArray(body.items)) {
      const reorderSchema = z.array(z.object({ id: z.string().min(1), order: z.coerce.number().int().optional() })).max(100);
      const parsedReorder = reorderSchema.safeParse(body.items);
      if (!parsedReorder.success) {
        return NextResponse.json({ success: false, message: "Invalid reorder payload." }, { status: 400 });
      }
      const existing = await readSelectedWork();
      const orderMap = new Map(parsedReorder.data.map((it, idx) => [it.id, it.order ?? idx + 1]));
      const updated = existing.map((item) =>
        orderMap.has(item.id)
          ? { ...item, order: orderMap.get(item.id)!, src: normalizeShowcaseImagePath(item.src) }
          : item
      );
      updated.sort((a, b) => (a.order || 0) - (b.order || 0));
      await writeSelectedWork(updated);
      logSecurityEvent({ event: "selected_work_reorder", status: "success", ip });
      return NextResponse.json({ success: true, items: updated }, { headers: NO_CACHE_HEADERS });
    }

    const parsed = selectedWorkUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid showcase update payload." },
        { status: 400 }
      );
    }

    const items = await readSelectedWork();
    const index = items.findIndex((i) => i.id === parsed.data.id);
    if (index === -1) {
      return NextResponse.json({ success: false, message: "Showcase item not found." }, { status: 404 });
    }

    let updatedSrc = items[index].src;
    if (parsed.data.src !== undefined) {
      const saved = await saveBase64Image(parsed.data.src, "selected_work", "showcase");
      updatedSrc = normalizeShowcaseImagePath(saved);
    }

    items[index] = {
      ...items[index],
      title: parsed.data.title ?? items[index].title,
      src: updatedSrc,
      alt: parsed.data.alt !== undefined ? parsed.data.alt : items[index].alt,
      isVideo: parsed.data.isVideo !== undefined ? parsed.data.isVideo : items[index].isVideo,
      videoSrc: parsed.data.videoSrc !== undefined ? parsed.data.videoSrc.trim() : items[index].videoSrc,
      order: parsed.data.order !== undefined ? parsed.data.order : items[index].order,
    };

    items.sort((a, b) => (a.order || 0) - (b.order || 0));
    await writeSelectedWork(items);
    logSecurityEvent({ event: "selected_work_update", status: "success", ip, details: parsed.data.id });

    return NextResponse.json({ success: true, item: items[index], items });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to update showcase";
    return NextResponse.json({ success: false, message: msg }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "selected_work_delete", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin access required." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, message: "Showcase ID is required." }, { status: 400 });
    }

    const items = await readSelectedWork();
    const filtered = items.filter((i) => i.id !== id);
    if (filtered.length === items.length) {
      return NextResponse.json({ success: false, message: "Showcase not found." }, { status: 404 });
    }

    await writeSelectedWork(filtered);
    logSecurityEvent({ event: "selected_work_delete", status: "success", ip, details: id });
    return NextResponse.json({ success: true, message: "Showcase deleted successfully", items: filtered });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete showcase" },
      { status: 500 }
    );
  }
}
