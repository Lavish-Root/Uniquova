import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { z } from "zod";
import { CapabilityItem } from "@/data/agencyData";
import { verifyAdminAuth, getClientIp, logSecurityEvent } from "@/lib/auth";
import { slicePaginated } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
};

const CAPABILITIES_FILE = path.join(process.cwd(), "src", "data", "capabilities.json");

const capabilityCreateSchema = z.object({
  name: z.string().trim().min(1, "Capability / service name is required.").max(120),
  category: z.string().trim().min(1, "Category tag is required.").max(100),
  track: z.union([z.literal(1), z.literal(2)]).optional(),
  iconKey: z.string().trim().max(60).optional(),
  order: z.coerce.number().int().min(0).max(1000).optional(),
  active: z.boolean().optional(),
});

const capabilityUpdateSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(120).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  track: z.union([z.literal(1), z.literal(2)]).optional(),
  iconKey: z.string().trim().max(60).optional(),
  order: z.coerce.number().int().min(0).max(1000).optional(),
  active: z.boolean().optional(),
});

async function readCapabilities(): Promise<CapabilityItem[]> {
  try {
    const data = await fs.readFile(CAPABILITIES_FILE, "utf-8");
    return JSON.parse(data);
  } catch {
    return [];
  }
}

async function writeCapabilities(items: CapabilityItem[]): Promise<void> {
  await fs.writeFile(CAPABILITIES_FILE, JSON.stringify(items, null, 2), "utf-8");
}

export async function GET(request: Request) {
  try {
    const capabilities = await readCapabilities();
    capabilities.sort((a, b) => {
      if (a.track !== b.track) return a.track - b.track;
      return (a.order || 0) - (b.order || 0);
    });
    return NextResponse.json(
      {
        success: true,
        capabilities: slicePaginated(capabilities, request.url, 100, 100),
        total: capabilities.length,
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to fetch capabilities" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "capabilities_create", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin authentication required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = capabilityCreateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid capability payload." },
        { status: 400 }
      );
    }

    const capabilities = await readCapabilities();
    const targetTrack = parsed.data.track === 2 ? 2 : 1;
    const itemsInTrack = capabilities.filter((c) => c.track === targetTrack);
    const nextOrder = parsed.data.order !== undefined ? parsed.data.order : itemsInTrack.length + 1;

    const newCapability: CapabilityItem = {
      id: `cap_${crypto.randomUUID().slice(0, 8)}`,
      name: parsed.data.name,
      category: parsed.data.category,
      track: targetTrack,
      iconKey: (parsed.data.iconKey || "sparkles").toLowerCase(),
      order: nextOrder,
      active: parsed.data.active !== undefined ? parsed.data.active : true,
      createdAt: new Date().toISOString(),
    };

    capabilities.push(newCapability);
    await writeCapabilities(capabilities);
    logSecurityEvent({ event: "capabilities_create", status: "success", ip, details: newCapability.id });

    return NextResponse.json({
      success: true,
      message: `Capability "${newCapability.name}" added successfully!`,
      capability: newCapability,
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to save capability" },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "capabilities_update", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin authentication required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = capabilityUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid capability payload." },
        { status: 400 }
      );
    }

    const capabilities = await readCapabilities();
    const index = capabilities.findIndex((c) => c.id === parsed.data.id);
    if (index === -1) {
      return NextResponse.json({ success: false, message: "Capability not found." }, { status: 404 });
    }

    if (parsed.data.name !== undefined) capabilities[index].name = parsed.data.name;
    if (parsed.data.category !== undefined) capabilities[index].category = parsed.data.category;
    if (parsed.data.track !== undefined) capabilities[index].track = parsed.data.track === 2 ? 2 : 1;
    if (parsed.data.iconKey !== undefined) capabilities[index].iconKey = parsed.data.iconKey.toLowerCase();
    if (parsed.data.order !== undefined) capabilities[index].order = parsed.data.order;
    if (parsed.data.active !== undefined) capabilities[index].active = parsed.data.active;

    await writeCapabilities(capabilities);
    logSecurityEvent({ event: "capabilities_update", status: "success", ip, details: parsed.data.id });

    return NextResponse.json({
      success: true,
      message: `Capability "${capabilities[index].name}" updated successfully!`,
      capability: capabilities[index],
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to update capability" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "capabilities_delete", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin authentication required." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json(
        { success: false, message: "Capability ID parameter is required." },
        { status: 400 }
      );
    }

    const capabilities = await readCapabilities();
    const filtered = capabilities.filter((c) => c.id !== id);
    if (filtered.length === capabilities.length) {
      return NextResponse.json({ success: false, message: "Capability not found." }, { status: 404 });
    }

    await writeCapabilities(filtered);
    logSecurityEvent({ event: "capabilities_delete", status: "success", ip, details: id });

    return NextResponse.json({
      success: true,
      message: "Capability removed successfully.",
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete capability" },
      { status: 500 }
    );
  }
}
