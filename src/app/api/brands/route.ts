import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { z } from "zod";
import { BrandPartnerItem } from "@/data/agencyData";
import { verifyAdminAuth, getClientIp, logSecurityEvent } from "@/lib/auth";
import { safeUrlSchema, slicePaginated } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
};

const BRANDS_FILE = path.join(process.cwd(), "src", "data", "brands.json");

const brandCreateSchema = z.object({
  name: z.string().trim().min(1, "Brand name is required.").max(120),
  logoUrl: safeUrlSchema.refine((v) => v.trim().length > 0, {
    message: "Brand logo URL or image upload is required.",
  }),
  alt: z.string().trim().max(200).optional(),
  websiteUrl: safeUrlSchema.optional(),
  order: z.coerce.number().int().min(0).max(1000).optional(),
  active: z.boolean().optional(),
});

const brandUpdateSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(120).optional(),
  logoUrl: safeUrlSchema.optional(),
  alt: z.string().trim().max(200).optional(),
  websiteUrl: safeUrlSchema.optional(),
  order: z.coerce.number().int().min(0).max(1000).optional(),
  active: z.boolean().optional(),
});

async function readBrands(): Promise<BrandPartnerItem[]> {
  try {
    const data = await fs.readFile(BRANDS_FILE, "utf-8");
    return JSON.parse(data);
  } catch {
    return [];
  }
}

async function writeBrands(brands: BrandPartnerItem[]): Promise<void> {
  await fs.writeFile(BRANDS_FILE, JSON.stringify(brands, null, 2), "utf-8");
}

export async function GET(request: Request) {
  try {
    const brands = await readBrands();
    brands.sort((a, b) => (a.order || 0) - (b.order || 0));
    return NextResponse.json(
      { success: true, brands: slicePaginated(brands, request.url, 100, 100), total: brands.length },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to fetch brands" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "brands_create", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin authentication required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = brandCreateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid brand payload." },
        { status: 400 }
      );
    }

    const brands = await readBrands();
    const nextOrder = parsed.data.order !== undefined ? parsed.data.order : brands.length + 1;

    const newBrand: BrandPartnerItem = {
      id: `brand_${crypto.randomUUID().slice(0, 8)}`,
      name: parsed.data.name,
      logoUrl: parsed.data.logoUrl.trim(),
      alt: parsed.data.alt?.trim() || `${parsed.data.name} — Trusted Partner of UNIQUOVA`,
      websiteUrl: parsed.data.websiteUrl?.trim() || "",
      order: nextOrder,
      active: parsed.data.active !== undefined ? parsed.data.active : true,
      createdAt: new Date().toISOString(),
    };

    brands.push(newBrand);
    await writeBrands(brands);
    logSecurityEvent({ event: "brands_create", status: "success", ip, details: newBrand.id });

    return NextResponse.json({
      success: true,
      message: "Brand partner added successfully",
      brand: newBrand,
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to create brand" },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "brands_update", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin authentication required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = brandUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid brand payload." },
        { status: 400 }
      );
    }

    const brands = await readBrands();
    const index = brands.findIndex((b) => b.id === parsed.data.id);
    if (index === -1) {
      return NextResponse.json({ success: false, message: "Brand not found." }, { status: 404 });
    }

    brands[index] = {
      ...brands[index],
      name: parsed.data.name ?? brands[index].name,
      logoUrl: parsed.data.logoUrl !== undefined ? parsed.data.logoUrl.trim() : brands[index].logoUrl,
      alt: parsed.data.alt !== undefined ? parsed.data.alt.trim() : brands[index].alt,
      websiteUrl: parsed.data.websiteUrl !== undefined ? parsed.data.websiteUrl.trim() : brands[index].websiteUrl,
      order: parsed.data.order !== undefined ? parsed.data.order : brands[index].order,
      active: parsed.data.active !== undefined ? parsed.data.active : brands[index].active,
    };

    await writeBrands(brands);
    logSecurityEvent({ event: "brands_update", status: "success", ip, details: parsed.data.id });

    return NextResponse.json({
      success: true,
      message: "Brand partner updated successfully",
      brand: brands[index],
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to update brand" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "brands_delete", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Admin authentication required." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json(
        { success: false, message: "Brand ID query parameter is required." },
        { status: 400 }
      );
    }

    const brands = await readBrands();
    const filtered = brands.filter((b) => b.id !== id);
    if (filtered.length === brands.length) {
      return NextResponse.json({ success: false, message: "Brand not found." }, { status: 404 });
    }

    await writeBrands(filtered);
    logSecurityEvent({ event: "brands_delete", status: "success", ip, details: id });

    return NextResponse.json({
      success: true,
      message: "Brand deleted successfully",
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete brand" },
      { status: 500 }
    );
  }
}
