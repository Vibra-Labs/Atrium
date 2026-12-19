import type { Metadata } from "next";
import Link from "next/link";
import { buildBrandingStyle, getHostBranding, type BrandingData } from "@/lib/branding";
import { signupsOpen } from "@/lib/server-api";
import { signupsClosedMessage } from "@/lib/signups";

export const metadata: Metadata = { title: "Sign up" };

async function hostBranding(): Promise<BrandingData | null> {
  try {
    return await getHostBranding();
  } catch (err) {
    console.error("Failed to load branding for the signup page", err);
    return null;
  }
}

/** With signups off (ALLOW_SIGNUPS=false), says so in the workspace's name and color. */
export default async function SignupLayout({ children }: { children: React.ReactNode }): Promise<React.ReactNode> {
  if (await signupsOpen()) return children;
  const branding: BrandingData | null = await hostBranding();
  return (
    <div style={buildBrandingStyle(branding)} className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6 text-center">
        <h1 className="text-2xl font-bold">Signups are disabled</h1>
        <p className="text-[var(--muted-foreground)]">{signupsClosedMessage(branding?.orgName)}</p>
        <Link
          href="/login"
          className="inline-block py-2 px-4 bg-[var(--primary)] text-white rounded-lg font-medium hover:opacity-90 transition-opacity"
        >
          Go to sign in
        </Link>
      </div>
    </div>
  );
}
