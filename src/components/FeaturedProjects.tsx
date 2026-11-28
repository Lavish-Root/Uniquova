"use client";

import React, { useState, useEffect, useCallback } from "react";
import InfiniteTunnel, {
  TunnelWorkItem,
  DEFAULT_WORK_ITEMS,
} from "@/components/AnimationsAndMotion/ScrollReveals/tsx/InfiniteTunnel";
import initialFeaturedWork from "@/data/featuredWork.json";

export default function FeaturedProjects() {
  const [items, setItems] = useState<TunnelWorkItem[]>(() => {
    const seed =
      Array.isArray(initialFeaturedWork) && initialFeaturedWork.length > 0
        ? (initialFeaturedWork as TunnelWorkItem[])
        : DEFAULT_WORK_ITEMS;
    return [...seed].sort((a, b) => (a.order || 0) - (b.order || 0));
  });

  const fetchLatestFeaturedWork = useCallback(() => {
    fetch(`/api/featured-work?t=${Date.now()}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        const list = Array.isArray(data) ? data : data?.items;
        if (Array.isArray(list)) {
          const sorted = [...list].sort((a, b) => (a.order || 0) - (b.order || 0));
          setItems(sorted);
          try {
            sessionStorage.setItem("uniquova_featured_cache", JSON.stringify(sorted));
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {
        // keep current fallback
      });
  }, []);

  useEffect(() => {
    fetchLatestFeaturedWork();

    const handleCustomUpdate = () => fetchLatestFeaturedWork();
    const handleStorage = (e: StorageEvent) => {
      if (e.key === "uniquova_featured_sync") {
        fetchLatestFeaturedWork();
      }
    };
    const handleFocus = () => fetchLatestFeaturedWork();

    window.addEventListener("featuredWorkUpdated", handleCustomUpdate);
    window.addEventListener("storage", handleStorage);
    window.addEventListener("focus", handleFocus);

    return () => {
      window.removeEventListener("featuredWorkUpdated", handleCustomUpdate);
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("focus", handleFocus);
    };
  }, [fetchLatestFeaturedWork]);

  return (
    <section id="work" className="relative">
      <InfiniteTunnel items={items} />
    </section>
  );
}
