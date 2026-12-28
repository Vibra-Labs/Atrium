import { Suspense } from "react";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect, unstable_rethrow } from "next/navigation";
import { loginRedirectPath } from "@/lib/login-redirect";
import { SignOutButton } from "./sign-out-button";
import { SidebarNav } from "./sidebar-nav";
import { DashboardSidebar } from "./dashboard-sidebar";
import { LastPageTracker } from "./last-page-tracker";
import { SideMenuProvider } from "./side-menu";
import { SettingsMenuProvider } from "./dashboard/settings/settings-menu";
import { EmailVerificationBanner } from "./email-verification-banner";
import { TrialBanner } from "./trial-banner";
import { DemoBanner } from "@/components/demo-banner";
import { PasskeyPromptBanner } from "./passkey-prompt-banner";
import { PlanOfferHost } from "@/components/plan-offers/plan-offer-host";
import { PlainHttpNotice } from "./plain-http-notice";
import { TimezoneSync } from "./timezone-sync";
import { TelemetryConsentBanner } from "@/components/telemetry-consent-banner";
import type { GettingStarted, SidebarItem } from "@atrium/shared";
import { checklistShowing } from "./dashboard/getting-started";
import { MobileNav } from "./mobile-nav";
import { WorkspaceMenu, type SwitchableOrg } from "@/components/workspace-menu";
import { NotificationBell, NotificationProvider } from "@/components/notification-bell";
import { GlobalSearch } from "@/components/global-search";
import { DynamicFavicon } from "@/components/dynamic-favicon";
import { ThemeToggle } from "@/components/theme-toggle";
import { DEFAULT_BRANDING } from "@atrium/shared";
import { billingEnabled, serverFetch } from "@/lib/server-api";
import { twoFactorGatePage } from "@/lib/two-factor-gate";
import { logoSrc as buildLogoSrc } from "@/lib/logo-src";
import { SessionProvider } from "@/lib/session-context";
import { initials } from "@/lib/initials";
import { isSentryAlwaysOn } from "@/lib/sentry-config";

async function getSession() {
  try {
    const res: Response = await serverFetch("/api/auth/get-session");
    if (!res.ok) return null;
    return res.json();
  } catch (err) {
    // cookies() throws a control-flow signal during static render; let it through.
    unstable_rethrow(err);
    console.error("Failed to load session", err);
    return null;
  }
}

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

/** Owner-only workspace settings; null on any failure (including non-owners). */
async function getSettings(): Promise<{
  timezone?: string | null;
  emailProvider?: string | null;
  serverEmailConfigured?: boolean;
  telemetryEnabled?: boolean | null;
  insecureCookies?: boolean;
  plainHttpNoticeDismissed?: boolean;
} | null> {
  try {
    const res: Response = await serverFetch("/api/settings");
    if (!res.ok) return null;
    return res.json();
  } catch (err) {
    // cookies() throws a control-flow signal during static render; let it through.
    unstable_rethrow(err);
    console.error("Failed to load workspace settings", err);
    return null;
  }
}

async function getActiveOrg(): Promise<{
  id: string;
  name: string;
  role: string;
  isDemo: boolean;
  canCreateWorkspace: boolean;
} | null> {
  try {
    const res: Response = await serverFetch("/api/organization/current");
    if (!res.ok) return null;
    const org: { id?: string; name: string; role?: string; isDemo?: boolean; canCreateWorkspace?: boolean } = await res.json();
    if (!org?.id) return null;
    return {
      id: org.id,
      name: org.name,
      role: org.role ?? "",
      isDemo: org.isDemo === true,
      canCreateWorkspace: org.canCreateWorkspace === true,
    };
  } catch (err) {
    // cookies() throws a control-flow signal during Next's static render
    // pass; that must propagate, not be logged as a failure.
    unstable_rethrow(err);
    console.error("Failed to load the active workspace", err);
    return null;
  }
}

// Every workspace this user is a member of, for the workspace menu.
async function getOrgs(): Promise<SwitchableOrg[]> {
  try {
    const res: Response = await serverFetch("/api/auth/organization/list");
    if (!res.ok) return [];
    const orgs = await res.json();
    return Array.isArray(orgs) ? orgs : [];
  } catch (err) {
    unstable_rethrow(err);
    console.error("Failed to load workspaces", err);
    return [];
  }
}

/** Side menu items hidden in this workspace; null on any failure, which shows them all. */
async function getHiddenMenuItems(): Promise<SidebarItem[] | null> {
  try {
    const res: Response = await serverFetch("/api/sidebar-menu");
    if (!res.ok) return null;
    const menu = (await res.json()) as { hidden: SidebarItem[] };
    return menu.hidden;
  } catch (err) {
    unstable_rethrow(err);
    console.error("Failed to load the side menu", err);
    return null;
  }
}

/** True only when the list loaded and was empty, so an API hiccup never sends someone to create one. */
async function confirmedNoWorkspace(): Promise<boolean> {
  try {
    const res: Response = await serverFetch("/api/auth/organization/list");
    if (!res.ok) return false;
    const orgs: unknown = await res.json();
    return Array.isArray(orgs) && orgs.length === 0;
  } catch (err) {
    unstable_rethrow(err);
    console.error("Failed to check for workspaces", err);
    return false;
  }
}

async function getSetupStatus() {
  try {
    const res: Response = await serverFetch("/api/setup/status");
    if (!res.ok) return null;
    return res.json() as Promise<{ completed: boolean }>;
  } catch (err) {
    // cookies() throws a control-flow signal during static render; let it through.
    unstable_rethrow(err);
    console.error("Failed to load setup status", err);
    return null;
  }
}

/** The getting-started checklist is still on the dashboard; false on any failure. */
async function getChecklistShowing(): Promise<boolean> {
  try {
    const [progressRes, layoutRes]: Response[] = await Promise.all([
      serverFetch("/api/getting-started"),
      serverFetch("/api/dashboard-layout"),
    ]);
    if (!progressRes.ok || !layoutRes.ok) return false;
    const progress = (await progressRes.json()) as GettingStarted;
    const layout = (await layoutRes.json()) as { hidden: string[] };
    return checklistShowing(progress, layout.hidden);
  } catch (err) {
    unstable_rethrow(err);
    console.error("Failed to load the getting-started checklist", err);
    return false;
  }
}

/**
 * Where the real app lives, for the demo banner's "Start free" link. Read per
 * request rather than at build time, so one build serves both hosts.
 *
 * Whether this *is* the demo is not read from the environment: DEMO_MODE is
 * instance-wide while the API's fence is organization-scoped, so the answer
 * comes from /api/organization/current, which knows which workspace this is.
 */
function demoAppUrl(): string {
  return process.env.DEMO_APP_URL ?? "";
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // One round: setup status and settings are owner-only, so non-owners
  // just ignore those results.
  const [session, gatePage, branding, activeOrg, orgs, setupStatus, settings, billing, hiddenMenuItems] = await Promise.all([
    getSession(),
    twoFactorGatePage(),
    getBranding(),
    getActiveOrg(),
    getOrgs(),
    getSetupStatus(),
    getSettings(),
    billingEnabled(),
    getHiddenMenuItems(),
  ]);
  const orgName = activeOrg?.name || null;
  const role: string = activeOrg?.role ?? "";

  if (!session) {
    redirect(await loginRedirectPath());
  }
  // A session that has not passed its second factor, or staff who owe setup.
  if (gatePage) redirect(gatePage);

  // Signed in, but in no workspace yet: a Google signup that hasn't named one.
  if (!activeOrg && orgs.length === 0 && (await confirmedNoWorkspace())) redirect("/create-workspace");

  // Clients (members) should use the portal, not the dashboard
  if (role === "member") {
    redirect("/portal");
  }

  // Redirect owners to setup wizard if setup is not completed
  let telemetryEnabled: boolean | null = null;
  let askTelemetry: boolean = false;
  let timezoneMissing: boolean = false;
  const isHostedDeployment: boolean = isSentryAlwaysOn(process.env);
  if (role === "owner") {
    if (setupStatus && !setupStatus.completed) {
      redirect("/setup");
    }
    telemetryEnabled = isHostedDeployment ? true : (settings?.telemetryEnabled ?? null);
    // One ask at a time: the crash-report question waits until the checklist is done or dismissed.
    // Fetched only while the question is still open, which is rare (self-hosted, undecided).
    askTelemetry = telemetryEnabled === null && !(await getChecklistShowing());
    timezoneMissing = settings !== null && !settings.timezone;
  }

  const logoSrc: string | null = buildLogoSrc(branding, process.env.NEXT_PUBLIC_API_URL || "");

  const appUrl: string = demoAppUrl();
  const isDemo: boolean = activeOrg?.isDemo === true;

  return (
    <SessionProvider
      userId={session.user?.id ?? ""}
      userName={session.user?.name ?? ""}
      role={role}
      orgId={activeOrg?.id ?? ""}
      onCustomDomain={Boolean((await headers()).get("x-custom-host"))}
      isDemo={isDemo}
    >
    <NotificationProvider>
    <SideMenuProvider start={hiddenMenuItems}>
    <SettingsMenuProvider
      start={{
        billingEnabled: billing,
        emailMissing: settings !== null && !settings.emailProvider && !settings.serverEmailConfigured,
      }}
    >
    <Suspense fallback={null}>
      <LastPageTracker />
    </Suspense>
    <div
      className="min-h-screen flex"
      style={
        {
          "--primary": branding?.primaryColor || DEFAULT_BRANDING.primaryColor,
        } as React.CSSProperties
      }
    >
      {logoSrc && <DynamicFavicon href={logoSrc} />}
      {/* Desktop sidebar - hidden on mobile */}
      <DashboardSidebar>
        <div className="flex items-center mb-6">
          <WorkspaceMenu
            orgs={orgs}
            activeOrgId={activeOrg?.id || null}
            orgName={orgName}
            logoSrc={logoSrc}
            hideLogo={branding?.hideLogo}
            showSettings
            canCustomize={role === "owner"}
            canCreate={activeOrg?.canCreateWorkspace === true}
          />
        </div>
        <SidebarNav />
        <div className="mt-auto pt-4 border-t border-[var(--border)] space-y-1">
          <Link
            href="/dashboard/settings/account"
            className="flex items-center gap-2.5 p-2 rounded-xl hover:bg-[var(--muted)] transition-colors group"
            title="Account settings"
          >
            <div className="w-8 h-8 rounded-full bg-[var(--muted)] text-[var(--foreground)] border border-[var(--border)] flex items-center justify-center font-semibold text-xs shrink-0 overflow-hidden">
              {session.user?.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={session.user.image} alt="" className="w-full h-full object-cover" />
              ) : (
                initials(session.user?.name, "U")
              )}
            </div>
            <div className="flex-1 min-w-0 text-left">
              <p className="text-xs font-semibold text-[var(--foreground)] truncate group-hover:text-[var(--primary)] transition-colors">
                {session.user?.name || "My Account"}
              </p>
              <p className="text-[11px] text-[var(--muted-foreground)] capitalize truncate">
                {role || "Member"}
              </p>
            </div>
          </Link>
          <SignOutButton />
        </div>
      </DashboardSidebar>

      {/* Mobile nav */}
      <MobileNav
        logoSrc={logoSrc}
        orgName={orgName}
        hideLogo={branding?.hideLogo}
        orgs={orgs}
        activeOrgId={activeOrg?.id || null}
        canCreateWorkspace={activeOrg?.canCreateWorkspace === true}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Global actions live here rather than in the sidebar, so the org
            name gets the full sidebar width. Desktop only — MobileNav
            carries its own copy of these. */}
        <header className="hidden md:flex items-center justify-end gap-1 px-6 lg:px-8 pt-4">
          <GlobalSearch iconOnly />
          <NotificationBell />
          <ThemeToggle />
        </header>

        {/* pt-[4.5rem] on mobile = h-14 navbar (3.5rem) + 1rem spacing */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-md:pt-[4.5rem] md:pt-4">
          {!session.user?.emailVerified && (
            <EmailVerificationBanner email={session.user?.email} />
          )}
          <DemoBanner surface="dashboard" isDemo={isDemo} appUrl={appUrl} />
          {role === "owner" && <TrialBanner />}
          {/* Not in the demo: it would attach a stranger's device credential to
              a shared account, and /auth/passkey is refused there anyway. */}
          {!isDemo && <PasskeyPromptBanner />}
          {/* Nor an upsell: the demo workspace is already Pro, and its call to
              action goes to billing, which the demo refuses. */}
          {role === "owner" && !isDemo && <PlanOfferHost />}
          {role === "owner" && settings?.insecureCookies && !settings.plainHttpNoticeDismissed && (
            <PlainHttpNotice />
          )}
          {/* Belt and braces with the seeded timezone: this writes to /settings,
              which the demo refuses, and a visitor's zone must not stick to a
              workspace everyone shares. */}
          {timezoneMissing && !isDemo && <TimezoneSync />}
          {role === "owner" && askTelemetry && (
            <TelemetryConsentBanner isDemo={isDemo} />
          )}
          {children}
        </main>
      </div>
    </div>
    </SettingsMenuProvider>
    </SideMenuProvider>
    </NotificationProvider>
    </SessionProvider>
  );
}
