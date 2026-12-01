import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { z } from "zod";
import { ProjectItem } from "@/data/agencyData";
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

const PROJECTS_FILE = path.join(process.cwd(), "src", "data", "projects.json");

const metricSchema = z.object({
  label: z.string().trim().max(80),
  value: z.string().trim().max(80),
});

const projectCreateSchema = z.object({
  title: z.string().trim().min(1, "Title, category, client, and description are required.").max(180),
  serviceCategory: z.string().trim().min(1, "Title, category, client, and description are required.").max(100),
  client: z.string().trim().min(1, "Title, category, client, and description are required.").max(120),
  description: z.string().trim().min(1, "Title, category, client, and description are required.").max(5000),
  vercelUrl: safeUrlSchema.optional(),
  githubUrl: safeUrlSchema.optional(),
  mediaType: z.enum(["image", "video"]).optional(),
  mediaUrl: z.string().max(8_000_000).optional(),
  technologies: z.array(z.string().trim().max(60)).max(30).optional(),
  impact: z.string().trim().max(300).optional(),
  metrics: z.array(metricSchema).max(10).optional(),
  featured: z.boolean().optional(),
  gallery: z.union([z.array(z.string().max(8_000_000)).max(30), z.string().max(2_000_000)]).optional(),
});

const projectUpdateSchema = projectCreateSchema.partial().extend({
  id: z.string().trim().min(1, "Project ID is required for update.").max(100),
});

async function readProjects(): Promise<ProjectItem[]> {
  try {
    const data = await fs.readFile(PROJECTS_FILE, "utf-8");
    return JSON.parse(data);
  } catch {
    return [];
  }
}

async function writeProjects(projects: ProjectItem[]): Promise<void> {
  await fs.writeFile(PROJECTS_FILE, JSON.stringify(projects, null, 2), "utf-8");
}

export async function GET(request: Request) {
  try {
    const projects = await readProjects();
    return NextResponse.json(
      { success: true, projects: slicePaginated(projects, request.url, 100, 100), total: projects.length },
      { headers: NO_CACHE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to load projects" },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "projects_create", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Valid admin credentials required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = projectCreateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid project payload." },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const galleryArray = Array.isArray(data.gallery)
      ? data.gallery.filter(Boolean)
      : typeof data.gallery === "string"
        ? data.gallery
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

    const processedMediaUrl = await saveBase64Image(
      data.mediaUrl || "/images/services/web_dev_bg.jpg",
      "portfolio",
      "media"
    );

    const processedGallery = await Promise.all(
      (galleryArray.length > 0 ? galleryArray : [processedMediaUrl]).map((img, idx) =>
        saveBase64Image(img, "portfolio", `deliverable_${String(idx + 1).padStart(2, "0")}`)
      )
    );

    const newProject: ProjectItem = {
      id: `proj_${crypto.randomUUID().slice(0, 8)}`,
      title: data.title,
      serviceCategory: data.serviceCategory,
      client: data.client,
      description: data.description,
      vercelUrl: data.vercelUrl?.trim() || "",
      githubUrl: data.githubUrl?.trim() || "",
      mediaType: data.mediaType === "video" ? "video" : "image",
      mediaUrl: processedMediaUrl,
      technologies: data.technologies || [],
      impact: data.impact || "Proven Business Growth",
      metrics: data.metrics || [],
      featured: Boolean(data.featured),
      gallery: processedGallery,
      createdAt: new Date().toISOString(),
    };

    const projects = await readProjects();
    projects.unshift(newProject);
    await writeProjects(projects);
    logSecurityEvent({ event: "projects_create", status: "success", ip, details: newProject.id });

    return NextResponse.json({
      success: true,
      message: "Project published successfully",
      project: newProject,
    });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to add project";
    return NextResponse.json({ success: false, message: msg }, { status: 400 });
  }
}

export async function PUT(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "projects_update", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Valid admin credentials required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = projectUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid update payload." },
        { status: 400 }
      );
    }

    const { id, ...updates } = parsed.data;
    const projects = await readProjects();
    const index = projects.findIndex((p) => p.id === id);
    if (index === -1) {
      return NextResponse.json({ success: false, message: "Project not found." }, { status: 404 });
    }

    const existing = projects[index];
    const processedMediaUrl = updates.mediaUrl
      ? await saveBase64Image(updates.mediaUrl, "portfolio", "media")
      : existing.mediaUrl;

    let processedGallery = existing.gallery;
    if (updates.gallery !== undefined) {
      const rawArr = Array.isArray(updates.gallery)
        ? updates.gallery.filter(Boolean)
        : updates.gallery
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean);
      processedGallery = await Promise.all(
        rawArr.map((img, idx) =>
          saveBase64Image(img, "portfolio", `deliverable_${String(idx + 1).padStart(2, "0")}`)
        )
      );
    }

    projects[index] = {
      ...existing,
      title: updates.title ?? existing.title,
      serviceCategory: updates.serviceCategory ?? existing.serviceCategory,
      client: updates.client ?? existing.client,
      description: updates.description ?? existing.description,
      vercelUrl: updates.vercelUrl !== undefined ? updates.vercelUrl.trim() : existing.vercelUrl,
      githubUrl: updates.githubUrl !== undefined ? updates.githubUrl.trim() : existing.githubUrl,
      mediaType: updates.mediaType ?? existing.mediaType,
      mediaUrl: processedMediaUrl,
      technologies: updates.technologies ?? existing.technologies,
      impact: updates.impact ?? existing.impact,
      metrics: updates.metrics ?? existing.metrics,
      featured: updates.featured !== undefined ? updates.featured : existing.featured,
      gallery: processedGallery,
      id,
    };

    await writeProjects(projects);
    logSecurityEvent({ event: "projects_update", status: "success", ip, details: id });

    return NextResponse.json({
      success: true,
      message: "Project updated successfully",
      project: projects[index],
    });
  } catch (err) {
    const msg = err instanceof Error && err.message.includes("image") ? err.message : "Failed to update project";
    return NextResponse.json({ success: false, message: msg }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  try {
    if (!(await verifyAdminAuth(request))) {
      logSecurityEvent({ event: "projects_delete", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Valid admin credentials required." },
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
        { success: false, message: "Project ID is required for deletion." },
        { status: 400 }
      );
    }

    const projects = await readProjects();
    const filtered = projects.filter((p) => p.id !== id);
    if (filtered.length === projects.length) {
      return NextResponse.json(
        { success: false, message: "Project not found or already deleted." },
        { status: 404 }
      );
    }

    await writeProjects(filtered);
    logSecurityEvent({ event: "projects_delete", status: "success", ip, details: id });

    return NextResponse.json({
      success: true,
      message: "Project removed successfully",
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete project" },
      { status: 500 }
    );
  }
}
