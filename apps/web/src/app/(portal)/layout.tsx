import { headers } from "next/headers";
import { DemoBanner } from "@/components/demo-banner";
import { cache, Suspense } from "react";
import type { Metadata } from "next";
import { redirect, unstable_rethrow } from "next/navigation";
import { loginRedirectPath } from "@/lib/login-redirect";
import Link from "next/link";
import { SignOutButton } from "./sign-out-button";
import { getSession } from "@/lib/auth";
import { NotificationBell, NotificationProvider } from "@/components/notification-bell";
import { DynamicFavicon } from "@/components/dynamic-favicon";
import { PreviewModeProvider } from "@/lib/preview-mode";
import { PreviewBanner } from "@/components/preview-banner";
import { ThemeToggle } from "@/components/theme-toggle";
import { serverFetch } from "@/lib/server-api";
import { twoFactorGatePage } from "@/lib/two-factor-gate";
import { logoSrc as buildLogoSrc } from "@/lib/logo-src";
import { SessionProvider } from "@/lib/session-context";
import { PortalBrandProvider } from "@/lib/portal-brand";
import { pageTitle } from "@/lib/web-app";

async function getBranding() {
  try {
    const res: Response = await serverFetch("/api/branding");
    if (!res.ok) return null;
    return res.json();
  } catch (err) {
    // cookies() throws a control-flow signal during static render; let it through.
    unstable_rethrow(err);
    console.error("Failed to load branding", err);
    return null;
  }
}

// Cached per request: the page title and the layout both need it.
const getOrg = cache(async function getOrg(): Promise<{
  id: string;
  name: string;
  role: string;
  isDemo: boolean;
} | null> {
  try {
    const res: Response = await serverFetch("/api/organization/current");
    if (!res.ok) return null;
    const org: { id?: string; name?: string; role?: string; isDemo?: boolean } = await res.json();
    if (!org?.id) return null;
    return {
      id: org.id,
      name: org.name ?? "",
      role: org.role ?? "",
      isDemo: org.isDemo === true,
    };
  } catch (err) {
    // cookies() throws a control-flow signal during static render; let it through.
    unstable_rethrow(err);
    console.error("Failed to load organization", err);
    return null;
  }
});

/**
 * On the shared domain the client's tab shows their workspace's name. On a workspace's
 * own domain the root layout already titles it by that domain, which wins: a client of
 * two workspaces may have the other one active.
 */
export async function generateMetadata(): Promise<Metadata> {
  if ((await headers()).get("x-custom-host")) return {};
  const org = await getOrg();
  return org?.name ? { title: pageTitle(org.name) } : {};
}

/**
 * Where the real app lives, for the demo banner's "Start free" link. Whether
 * this is the demo comes from /api/organization/current, not the environment:
 * DEMO_MODE is instance-wide, the API's fence is organization-scoped.
 */
function demoAppUrl(): string {
  return process.env.DEMO_APP_URL ?? "";
}

export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [session, gatePage, branding, org] = await Promise.all([
    getSession(),
    twoFactorGatePage(),
    getBranding(),
    getOrg(),
  ]);
  if (!session) {
    redirect(await loginRedirectPath());
  }
  // A session that has not passed its second factor, or staff who owe setup.
  if (gatePage) redirect(gatePage);

  const orgName: string | null = org?.name || null;
  const logoSrc: string | null = buildLogoSrc(branding, process.env.NEXT_PUBLIC_API_URL || "");

  const appUrl: string = demoAppUrl();
  const isDemo: boolean = org?.isDemo === true;

  return (
    <Suspense fallback={null}>
      <SessionProvider
        userId={session.user?.id ?? ""}
        userName={session.user?.name ?? ""}
        role={org?.role ?? ""}
        orgId={org?.id ?? ""}
        onCustomDomain={Boolean((await headers()).get("x-custom-host"))}
        isDemo={isDemo}
      >
      <NotificationProvider>
      <PreviewModeProvider>
      <PortalBrandProvider value={{ orgName: orgName || "Atrium", logoSrc, hideLogo: Boolean(branding?.hideLogo) }}>
        <div
          style={
            {
              "--primary": branding?.primaryColor || "#006b68",
            } as React.CSSProperties
          }
        >
          {logoSrc && <DynamicFavicon href={logoSrc} />}
          <PreviewBanner />
          <header className="border-b border-[var(--border)] px-4 sm:px-6 py-4 flex items-center gap-2 sm:gap-3">
            {!branding?.hideLogo && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={logoSrc || "/icon-64.png"} alt="Logo" className="h-8 w-8 object-contain shrink-0" />
            )}
            <span className="font-semibold flex-1 min-w-0 truncate">{orgName || "Atrium"}</span>
            <Link
              href="/portal"
              className="text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              Projects
            </Link>
            <Link
              href="/portal/settings"
              className="text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              Settings
            </Link>
            <NotificationBell />
            <ThemeToggle />
            <SignOutButton />
          </header>
          <main className="max-w-6xl mx-auto p-4 sm:p-6 lg:p-8">
            <DemoBanner surface="portal" isDemo={isDemo} appUrl={appUrl} />
            {children}
          </main>
          {branding?.poweredBy && (
            <footer className="py-6 text-center">
              <a
                href="https://atrium.vibralabs.co?ref=portal"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              >
                Powered by Atrium
              </a>
            </footer>
          )}
        </div>
      </PortalBrandProvider>
      </PreviewModeProvider>
      </NotificationProvider>
      </SessionProvider>
    </Suspense>
  );
}
