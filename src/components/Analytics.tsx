"use client";

import React, { useState, useEffect } from "react";
import Script from "next/script";
import Link from "next/link";

const CONSENT_STORAGE_KEY = "uniquova_cookie_consent";

export default function Analytics() {
  const rawGaId = process.env.NEXT_PUBLIC_GA_ID || "";
  const gaId = /^(G|AW|UA)-[A-Z0-9-]+$/i.test(rawGaId) ? rawGaId : "";
  const [consent, setConsent] = useState<"accepted" | "declined" | "pending">("declined");

  useEffect(() => {
    if (!gaId) return;
    try {
      const saved = localStorage.getItem(CONSENT_STORAGE_KEY);
      if (saved === "accepted" || saved === "declined") {
        setConsent(saved);
      } else {
        setConsent("pending");
      }
    } catch {
      setConsent("declined");
    }
  }, [gaId]);

  const handleChoice = (choice: "accepted" | "declined") => {
    setConsent(choice);
    try {
      localStorage.setItem(CONSENT_STORAGE_KEY, choice);
    } catch {
      // ignore storage failures
    }
  };

  if (!gaId) {
    return null;
  }

  return (
    <>
      {consent === "accepted" && (
        <>
          <Script
            strategy="afterInteractive"
            src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`}
          />
          <Script
            id="google-analytics"
            strategy="afterInteractive"
            dangerouslySetInnerHTML={{
              __html: `
                window.dataLayer = window.dataLayer || [];
                function gtag(){dataLayer.push(arguments);}
                gtag('js', new Date());
                gtag('config', ${JSON.stringify(gaId)}, {
                  page_path: window.location.pathname,
                });
              `,
            }}
          />
        </>
      )}

      {consent === "pending" && (
        <div
          role="dialog"
          aria-label="Analytics Cookie Consent"
          className="fixed bottom-4 left-4 right-4 sm:left-6 sm:right-auto sm:max-w-md z-50 bg-white/95 backdrop-blur-md border border-purple-200 shadow-xl rounded-2xl p-4 text-xs text-dark"
        >
          <p className="leading-relaxed text-dark-muted mb-3">
            We use optional analytics cookies to understand site traffic. No tracking loads until you accept. See our{" "}
            <Link href="/privacy-policy" className="text-primary font-semibold underline">
              Privacy Policy
            </Link>
            .
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => handleChoice("declined")}
              className="px-3.5 py-1.5 rounded-lg border border-border text-dark-muted hover:text-dark font-semibold cursor-pointer"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => handleChoice("accepted")}
              className="px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary-dark text-white font-semibold cursor-pointer"
            >
              Accept Analytics
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function trackEvent(eventName: string, params?: Record<string, unknown>) {
  if (
    typeof window !== "undefined" &&
    typeof (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag === "function"
  ) {
    (window as unknown as { gtag: (...args: unknown[]) => void }).gtag("event", eventName, params);
  }
}
