import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { z } from "zod";
import { CoreServiceItem, ServiceTag } from "@/data/agencyData";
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

const DATA_FILE = path.join(process.cwd(), "src", "data", "coreServices.json");

const serviceTagSchema = z.object({
  label: z.string().trim().max(80),
  image: z.string().max(8_000_000).optional(),
});

const coreServiceSchema = z.object({
  id: z.string().trim().max(100).optional(),
  slug: z.string().trim().max(100).optional(),
  domain: z.string().trim().min(1, "Domain and Title are required").max(100),
  title: z.string().trim().min(1, "Domain and Title are required").max(160),
  defaultImage: z.string().max(8_000_000).optional(),
  link: safeUrlSchema.optional(),
  order: z.coerce.number().int().min(0).max(1000).optional(),
  tags: z.array(serviceTagSchema).max(20).optional(),
});

async function readServices(): Promise<CoreServiceItem[]> {
  try {
    const data = await fs.readFile(DATA_FILE, "utf-8");
    const items = JSON.parse(data);
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

async function writeServices(items: CoreServiceItem[]): Promise<void> {
  await fs.writeFile(DATA_FILE, JSON.stringify(items, null, 2), "utf-8");
}

async function upsertService(rawBody: unknown) {
  const parsed = coreServiceSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, message: parsed.error.issues[0]?.message || "Domain and Title are required" },
      { status: 400 }
    );
  }

  const body = parsed.data;
  const services = await readServices();

  let defaultImage = body.defaultImage || "/images/services/web_dev_bg.jpg";
  if (defaultImage.startsWith("data:")) {
    defaultImage = await saveBase64Image(defaultImage, "services", "service_default");
  }

  const processedTags: ServiceTag[] = [];
  if (Array.isArray(body.tags)) {
    for (let i = 0; i < body.tags.length; i++) {
      const tag = body.tags[i];
      let tagImg = tag.image || defaultImage;
      if (tagImg.startsWith("data:")) {
        tagImg = await saveBase64Image(tagImg, "services", `tag_${i}`);
      }
      processedTags.push({
        label: tag.label,
        image: tagImg,
      });
    }
  }

  const serviceId = body.id || `service-${crypto.randomUUID().slice(0, 8)}`;
  const existingIndex = services.findIndex((s) => s.id === serviceId);

  const serviceItem: CoreServiceItem = {
    id: serviceId,
    slug: body.slug || serviceId.replace(/[^a-z0-9-]/gi, "").toLowerCase(),
    domain: body.domain,
    title: body.title,
    defaultImage,
    link: body.link || `/services/${body.slug || serviceId}`,
    order: typeof body.order === "number" ? body.order : services.length + 1,
    tags: processedTags,
  };

  if (existingIndex >= 0) {
    services[existingIndex] = serviceItem;
  } else {
    services.push(serviceItem);
  }

  await writeServices(services);
  return NextResponse.json({ success: true, service: serviceItem }, { headers: NO_CACHE_HEADERS });
}

export async function GET(request: Request) {
  try {
    const items = await readServices();
    items.sort((a, b) => (a.order || 0) - (b.order || 0));
    return NextResponse.json(
      { success: true, services: slicePaginated(items, request.url, 100, 100), total: items.length },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to load services" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "core_services_create", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);
    const res = await upsertService(body);
    if (res.ok) logSecurityEvent({ event: "core_services_create", status: "success", ip });
    return res;
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to save core service";
    return NextResponse.json({ success: false, message: msg }, { status: 400, headers: NO_CACHE_HEADERS });
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "core_services_update", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);

    if (body && Array.isArray(body.services)) {
      const reorderSchema = z.array(coreServiceSchema.extend({ id: z.string().min(1) })).max(50);
      const parsedList = reorderSchema.safeParse(body.services);
      if (!parsedList.success) {
        return NextResponse.json({ success: false, message: "Invalid services reorder payload" }, { status: 400 });
      }
      const existing = await readServices();
      const orderMap = new Map(parsedList.data.map((item, idx) => [item.id, item.order ?? idx + 1]));
      const updated = existing.map((s) => (orderMap.has(s.id) ? { ...s, order: orderMap.get(s.id)! } : s));
      updated.sort((a, b) => (a.order || 0) - (b.order || 0));
      await writeServices(updated);
      logSecurityEvent({ event: "core_services_reorder", status: "success", ip });
      return NextResponse.json({ success: true, services: updated }, { headers: NO_CACHE_HEADERS });
    }

    if (body && typeof body.id === "string") {
      const res = await upsertService(body);
      if (res.ok) logSecurityEvent({ event: "core_services_update", status: "success", ip, details: body.id });
      return res;
    }

    return NextResponse.json({ success: false, message: "Invalid payload" }, { status: 400 });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to update service";
    return NextResponse.json({ success: false, message: msg }, { status: 400, headers: NO_CACHE_HEADERS });
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  if (!(await verifyAdminAuth(request))) {
    logSecurityEvent({ event: "core_services_delete", status: "denied", ip });
    return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, message: "Service ID is required" }, { status: 400 });
    }

    const services = await readServices();
    const filtered = services.filter((s) => s.id !== id);
    if (filtered.length === services.length) {
      return NextResponse.json({ success: false, message: "Service not found" }, { status: 404 });
    }

    await writeServices(filtered);
    logSecurityEvent({ event: "core_services_delete", status: "success", ip, details: id });
    return NextResponse.json({ success: true, message: "Service removed successfully" }, { headers: NO_CACHE_HEADERS });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete service" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
