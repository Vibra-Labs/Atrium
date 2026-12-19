import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Providers } from "./providers";
import { getHostBranding, type BrandingData } from "@/lib/branding";
import { appleIcon, buildThemeColor, favicon, pageTitle } from "@/lib/web-app";
import { Trackers } from "@/components/trackers";
import { isSentryAlwaysOn, SENTRY_ENABLED_ATTRIBUTE } from "@/lib/sentry-config";
// @ts-expect-error — raw string import via webpack asset/source
import changelogRaw from "../../CHANGELOG.md";
import "./globals.css";

function latestChangelogVersion(): string {
  const match = (changelogRaw as string).match(/^## \[(.+?)\]/m);
  return match?.[1] ?? "0.0.0";
}

async function hostBranding(): Promise<BrandingData | null> {
  try {
    return await getHostBranding();
  } catch (err) {
    console.error("Failed to load branding for the page head", err);
    return null;
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const branding: BrandingData | null = await hostBranding();
  return {
    title: pageTitle(branding?.orgName),
    description: "Client portal for agencies and freelancers",
    icons: { icon: favicon(branding), apple: appleIcon(branding) },
    appleWebApp: { capable: true, title: branding?.orgName || "Atrium", statusBarStyle: "default" },
  };
}

export async function generateViewport(): Promise<Viewport> {
  return { themeColor: buildThemeColor(await hostBranding()) };
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.ReactElement> {
  // Per request, so the marker below comes from the running server's env.
  await connection();
  const sentryAttrs: Record<string, string> = isSentryAlwaysOn(process.env)
    ? { [SENTRY_ENABLED_ATTRIBUTE]: "true" }
    : {};

  return (
    <html lang="en" suppressHydrationWarning {...sentryAttrs}>
      <head>
        <Trackers />
      </head>
      <body suppressHydrationWarning>
        <Providers>{children}</Providers>
        <Link
          href="/changelog"
          className="hidden sm:block fixed bottom-3 right-3 text-[10px] font-mono text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors opacity-50 hover:opacity-100"
        >
          v{latestChangelogVersion()}
        </Link>
      </body>
    </html>
  );
}
