import React from "react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import AdminClient from "@/components/AdminClient";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";

export const metadata: Metadata = {
  title: "UNIQUOVA Gateway | System Operations",
  description: "Internal project and portfolio operations gateway.",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const initialAuthenticated = await verifySessionToken(token);

  return <AdminClient initialAuthenticated={initialAuthenticated} />;
}
