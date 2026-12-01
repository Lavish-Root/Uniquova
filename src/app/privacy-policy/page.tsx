import React from "react";
import type { Metadata } from "next";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import JsonLd from "@/components/JsonLd";
import { getBreadcrumbSchema } from "@/lib/schema";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "UNIQUOVA's commitment to data protection, client confidentiality, and intellectual property safety.",
  alternates: {
    canonical: "/privacy-policy",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function PrivacyPolicyPage() {
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", url: "/" },
    { name: "Privacy Policy", url: "/privacy-policy" },
  ]);

  return (
    <main className="min-h-screen bg-white text-dark flex flex-col">
      <JsonLd data={breadcrumbSchema} />
      <Navbar />

      <section className="pt-32 pb-16 lg:pt-40 lg:pb-20 purple-mesh-bg">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <h1 className="text-4xl font-extrabold text-dark tracking-tight mb-4">
            Privacy Policy
          </h1>
          <p className="text-sm text-dark-muted">Last Updated: December 2026</p>
        </div>
      </section>

      <section className="py-16 bg-white flex-1">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 prose prose-purple text-dark-muted space-y-6">
          <p>
            At <strong>UNIQUOVA</strong> (&ldquo;we&rdquo;, &ldquo;our&rdquo;, &ldquo;us&rdquo;), we take your privacy and data security with the utmost seriousness. This Privacy Policy details our practices regarding the collection, handling, and protection of information gathered through our website and client engagements.
          </p>

          <h2 className="text-xl font-bold text-dark pt-4">1. Information We Collect</h2>
          <p>
            We collect personal information that you voluntarily provide when inquiring about our services, submitting a client testimonial, or communicating with us. This includes your name, work email address, phone number, company name, project specifications, and any optional profile image uploaded with feedback.
          </p>

          <h2 className="text-xl font-bold text-dark pt-4">2. Use of Information &amp; Service Providers</h2>
          <p>
            Collected information is solely used to prepare custom project proposals, schedule discovery calls, deliver contracted services, publish approved testimonials, and provide customer support. We never sell, rent, or lease personal information. To operate our website and communications, data may be processed by trusted infrastructure providers including <strong>Resend</strong> (transactional email delivery for project inquiries) and, strictly when you opt in via the cookie banner, <strong>Google Analytics</strong> (anonymized traffic measurement).
          </p>

          <h2 className="text-xl font-bold text-dark pt-4">3. Data Retention &amp; Protection</h2>
          <p>
            Project inquiry records are retained for up to 24 months for client follow-up and legal record-keeping unless deletion is requested earlier. Published testimonials remain displayed until modified or removed upon request. All client proprietary details and branding assets are safeguarded under strict access controls and Non-Disclosure Agreements (NDAs).
          </p>

          <h2 className="text-xl font-bold text-dark pt-4">4. Your Rights &amp; Data Deletion</h2>
          <p>
            You may request access, correction, or complete deletion of any personal data or testimonial you have submitted at any time. Verified deletion requests are processed within 7 business days across our active storage and email records. Contact us at{" "}
            <a href="mailto:privacy@uniquova.com" className="text-primary font-semibold">
              privacy@uniquova.com
            </a>{" "}
            (or via our <a href="/contact" className="text-primary font-semibold">Contact Page</a>).
          </p>
        </div>
      </section>

      <Footer />
    </main>
  );
}
