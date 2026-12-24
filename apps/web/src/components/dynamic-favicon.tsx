"use client";

import { useEffect } from "react";

/**
 * Shows `href` as the tab icon and returns how to undo it, so leaving a workspace with a
 * logo (say, switching to one without) puts the page's own icon back.
 */
export function showIcon(doc: Document, href: string): () => void {
  let link: HTMLLinkElement | null = doc.querySelector<HTMLLinkElement>("link[rel='icon']");
  if (!link) {
    link = doc.createElement("link");
    link.rel = "icon";
    doc.head.appendChild(link);
  }
  const previous: string | null = link.getAttribute("href");
  link.setAttribute("href", href);
  const shown: HTMLLinkElement = link;
  return () => {
    if (previous !== null) shown.setAttribute("href", previous);
  };
}

export function DynamicFavicon({ href }: { href: string }) {
  useEffect(() => showIcon(document, href), [href]);

  return null;
}
