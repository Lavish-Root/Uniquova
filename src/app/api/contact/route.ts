import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { sendLeadNotificationEmail } from "@/lib/email";
import { ClientQuery } from "@/data/agencyData";
import {
  verifyAdminAuth,
  getAdminEmail,
  getClientIp,
  checkRateLimit,
  logSecurityEvent,
} from "@/lib/auth";
import {
  contactPostSchema,
  whatsappCtaSchema,
  contactPatchSchema,
  verifyBotProtection,
  slicePaginated,
} from "@/lib/validation";

export const dynamic = "force-dynamic";

const QUERIES_FILE = path.join(process.cwd(), "src", "data", "queries.json");

async function readQueries(): Promise<ClientQuery[]> {
  try {
    const data = await fs.readFile(QUERIES_FILE, "utf-8");
    return JSON.parse(data);
  } catch {
    return [];
  }
}

async function writeQueries(queries: ClientQuery[]): Promise<void> {
  await fs.writeFile(QUERIES_FILE, JSON.stringify(queries, null, 2), "utf-8");
}

function stripTags(val: string): string {
  return val.replace(/[<>]/g, "").trim();
}

export async function GET(request: Request) {
  const ip = getClientIp(request);
  try {
    const isAuthorized = await verifyAdminAuth(request);
    if (!isAuthorized) {
      logSecurityEvent({ event: "queries_read", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Valid admin credentials required." },
        { status: 401 }
      );
    }

    const queries = await readQueries();
    return NextResponse.json({
      success: true,
      queries: slicePaginated(queries, request.url, 100, 100),
      total: queries.length,
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to load queries." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);

  try {
    const limit = await checkRateLimit(`contact_submit:${ip}`, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      logSecurityEvent({ event: "contact_submit", status: "rate_limited", ip });
      return NextResponse.json(
        { error: `Too many requests. Please try again in ${limit.retryAfterSeconds}s.` },
        { status: 429 }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
    }

    // Special handler for WhatsApp CTA click tracking
    if (body.source === "whatsapp_cta") {
      if (typeof body._hp === "string" && body._hp.trim().length > 0) {
        return NextResponse.json({ error: "Bot submission rejected." }, { status: 400 });
      }
      const parsedWa = whatsappCtaSchema.safeParse(body);
      if (!parsedWa.success) {
        return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
      }
      const leadId = `WA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const newQuery: ClientQuery = {
        id: leadId,
        name: stripTags(parsedWa.data.name || "WhatsApp Chat Visitor"),
        email: stripTags(parsedWa.data.email || "whatsapp.lead@uniquova.com"),
        phone: stripTags(parsedWa.data.phone || "Pending conversation"),
        company: stripTags(parsedWa.data.company || "Direct WhatsApp Inquirer"),
        service: stripTags(parsedWa.data.service || "WhatsApp Direct Consultation"),
        description: stripTags(
          parsedWa.data.description ||
            "Client clicked 'Chat on WhatsApp' from 'Have an Idea? Let's Make It Happen' CTA banner."
        ),
        source: "whatsapp_cta",
        status: "new",
        notes: "Initiated via WhatsApp button.",
        receivedAt: new Date().toISOString(),
      };

      const queries = await readQueries();
      queries.unshift(newQuery);
      await writeQueries(queries);

      return NextResponse.json(
        { success: true, leadId, message: "WhatsApp inquiry registered successfully." },
        { status: 200 }
      );
    }

    const botCheck = await verifyBotProtection(body, ip);
    if (!botCheck.ok) {
      logSecurityEvent({ event: "contact_submit", status: "denied", ip, details: "bot_check" });
      return NextResponse.json({ error: botCheck.error || "Verification failed." }, { status: 400 });
    }

    const parsed = contactPostSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Invalid inquiry data." },
        { status: 400 }
      );
    }

    const leadId = `UQ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const cleanName = stripTags(parsed.data.name);
    const cleanEmail = parsed.data.email.trim();
    const cleanPhone = stripTags(parsed.data.phone || "");
    const cleanCompany = stripTags(parsed.data.company || "Direct Client");
    const cleanService = stripTags(parsed.data.service);
    const cleanDescription = stripTags(parsed.data.description);

    const newQuery: ClientQuery = {
      id: leadId,
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone || undefined,
      company: cleanCompany,
      service: cleanService,
      description: cleanDescription,
      source: parsed.data.source,
      status: "new",
      notes: "",
      receivedAt: new Date().toISOString(),
    };

    const queries = await readQueries();
    queries.unshift(newQuery);
    await writeQueries(queries);

    getAdminEmail()
      .then((adminEmail) => {
        if (!adminEmail) return;
        return sendLeadNotificationEmail({
          toEmail: adminEmail,
          lead: {
            id: leadId,
            name: cleanName,
            email: cleanEmail,
            phone: cleanPhone,
            company: cleanCompany,
            service: cleanService,
            description: cleanDescription,
            source: newQuery.source,
          },
        });
      })
      .catch(() => console.error("Error dispatching lead notification email"));

    return NextResponse.json(
      {
        success: true,
        message: "Thank you! Your project inquiry has been received. Our strategy team will reach out within 24 hours.",
        leadId,
      },
      { status: 200 }
    );
  } catch {
    console.error("Contact API error");
    return NextResponse.json(
      { error: "An unexpected error occurred while submitting. Please try again or reach out on WhatsApp." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  const ip = getClientIp(request);
  try {
    const isAuthorized = await verifyAdminAuth(request);
    if (!isAuthorized) {
      logSecurityEvent({ event: "queries_update", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Valid admin credentials required." },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = contactPatchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0]?.message || "Invalid update payload." },
        { status: 400 }
      );
    }

    const queries = await readQueries();
    const index = queries.findIndex((q) => q.id === parsed.data.id);
    if (index === -1) {
      return NextResponse.json({ success: false, message: "Query not found." }, { status: 404 });
    }

    if (parsed.data.status) {
      queries[index].status = parsed.data.status;
    }
    if (parsed.data.notes !== undefined) {
      queries[index].notes = parsed.data.notes;
    }

    await writeQueries(queries);
    logSecurityEvent({ event: "queries_update", status: "success", ip, details: parsed.data.id });

    return NextResponse.json({
      success: true,
      message: "Query updated successfully.",
      query: queries[index],
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to update query." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const ip = getClientIp(request);
  try {
    const isAuthorized = await verifyAdminAuth(request);
    if (!isAuthorized) {
      logSecurityEvent({ event: "queries_delete", status: "denied", ip });
      return NextResponse.json(
        { success: false, message: "Unauthorized. Valid admin credentials required." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json(
        { success: false, message: "Query ID is required for deletion." },
        { status: 400 }
      );
    }

    const queries = await readQueries();
    const filtered = queries.filter((q) => q.id !== id);
    if (queries.length === filtered.length) {
      return NextResponse.json({ success: false, message: "Query not found." }, { status: 404 });
    }

    await writeQueries(filtered);
    logSecurityEvent({ event: "queries_delete", status: "success", ip, details: id });

    return NextResponse.json({
      success: true,
      message: "Query deleted successfully.",
      deletedId: id,
    });
  } catch {
    return NextResponse.json(
      { success: false, message: "Failed to delete query." },
      { status: 500 }
    );
  }
}
