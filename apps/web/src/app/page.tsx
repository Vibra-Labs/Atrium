import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { getBrandingByDomain } from "@/lib/branding";
import { signupsOpen } from "@/lib/server-api";

/** Whether this request is on a workspace's own (verified) domain. */
async function onWorkspaceDomain(): Promise<boolean> {
  const customHost: string | null = (await headers()).get("x-custom-host");
  return customHost ? Boolean(await getBrandingByDomain(customHost)) : false;
}

export default async function Home(): Promise<React.ReactElement> {
  // A workspace's clients on its own domain, or an instance closed to new accounts, have
  // no use for Atrium's own landing page and its "Get Started" link.
  const [workspaceDomain, open] = await Promise.all([onWorkspaceDomain(), signupsOpen()]);
  if (workspaceDomain || !open) redirect("/login");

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
