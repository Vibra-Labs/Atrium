import Link from "next/link";
import { redirect } from "next/navigation";
import { getHostBranding } from "@/lib/branding";
import { internalApiUrl } from "@/lib/server-api";
import type { AppConfig } from "@/lib/app-config";

/** Whether new accounts can be made here (ALLOW_SIGNUPS). Open unless the API says otherwise. */
async function signupsOpen(): Promise<boolean> {
  try {
    const res: Response = await fetch(`${internalApiUrl()}/api/health/config`, { next: { revalidate: 60 } });
    if (!res.ok) return true;
    const config: Partial<Pick<AppConfig, "signupEnabled">> = await res.json();
    return config.signupEnabled !== false;
  } catch (err) {
    console.error("Failed to load app config for the home page", err);
    return true;
  }
}

async function isBranded(): Promise<boolean> {
  try {
    return Boolean(await getHostBranding());
  } catch (err) {
    console.error("Failed to load branding for the home page", err);
    return false;
  }
}

export default async function Home(): Promise<React.ReactElement> {
  // A white-labelled workspace's clients, or an instance closed to new accounts, have
  // no use for Atrium's own landing page and its "Get Started" link.
  const [branded, open] = await Promise.all([isBranded(), signupsOpen()]);
  if (branded || !open) redirect("/login");

  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-8 p-8">
      <div className="text-center space-y-4">
        <h1 className="text-5xl font-bold tracking-tight flex items-center justify-center gap-3">
          <img src="/icon-64.png" alt="Atrium logo" width={56} height={56} />
          Atrium
        </h1>
        <p className="text-xl text-[var(--muted-foreground)] max-w-md">
          The self-hostable client portal for agencies and freelancers.
        </p>
      </div>
      <div className="flex gap-4">
        <Link
          href="/login"
          className="px-6 py-3 bg-[var(--primary)] text-white rounded-lg font-medium hover:opacity-90 transition-opacity"
        >
          Sign In
        </Link>
        <Link
          href="/signup"
          className="px-6 py-3 border border-[var(--border)] rounded-lg font-medium hover:bg-[var(--muted)] transition-colors"
        >
          Get Started
        </Link>
      </div>
    </div>
  );
}
