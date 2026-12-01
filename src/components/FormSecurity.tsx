"use client";

import React, { useEffect, useRef } from "react";
import Link from "next/link";

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: { sitekey: string; callback: (token: string) => void; "expired-callback"?: () => void }
      ) => string;
      reset: (id: string) => void;
    };
  }
}

interface FormSecurityProps {
  honeypotValue: string;
  onHoneypotChange: (val: string) => void;
  onTurnstileToken?: (token: string) => void;
  compact?: boolean;
}

export default function FormSecurity({
  honeypotValue,
  onHoneypotChange,
  onTurnstileToken,
  compact = false,
}: FormSecurityProps) {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!siteKey || !containerRef.current || !onTurnstileToken) return;

    const renderWidget = () => {
      if (!containerRef.current || !window.turnstile || widgetIdRef.current) return;
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        callback: (token: string) => onTurnstileToken(token),
        "expired-callback": () => onTurnstileToken(""),
      });
    };

    if (window.turnstile) {
      renderWidget();
      return;
    }

    const existingScript = document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]');
    if (!existingScript) {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.onload = renderWidget;
      document.head.appendChild(script);
    } else {
      existingScript.addEventListener("load", renderWidget);
      return () => existingScript.removeEventListener("load", renderWidget);
    }
  }, [siteKey, onTurnstileToken]);

  return (
    <div className={compact ? "space-y-2" : "space-y-3"}>
      {/* Hidden anti-spam honeypot */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor="company_website_url">Website</label>
        <input
          id="company_website_url"
          name="company_website_url"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={honeypotValue}
          onChange={(e) => onHoneypotChange(e.target.value)}
        />
      </div>

      {siteKey && <div ref={containerRef} className="min-h-[65px]" />}

      <p className="text-[11px] text-dark-muted/80 leading-relaxed">
        By submitting, you agree to our{" "}
        <Link href="/privacy-policy" className="text-primary underline hover:text-primary-dark">
          Privacy Policy
        </Link>{" "}
        and{" "}
        <Link href="/terms-and-conditions" className="text-primary underline hover:text-primary-dark">
          Terms &amp; Conditions
        </Link>
        .
      </p>
    </div>
  );
}
