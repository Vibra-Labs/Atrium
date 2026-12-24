import type { Metadata } from "next";
import { getHostBranding, type BrandingData } from "@/lib/branding";
import { SignupBrandProvider } from "./signup-brand";

export const metadata: Metadata = { title: "Sign up" };

async function hostBranding(): Promise<BrandingData | null> {
  try {
    return await getHostBranding();
  } catch (err) {
    console.error("Failed to load branding for the signup page", err);
    return null;
  }
}

/** Hands the page the host's workspace, so a closed signup names it in its own color. */
export default async function SignupLayout({ children }: { children: React.ReactNode }): Promise<React.ReactElement> {
  const branding: BrandingData | null = await hostBranding();
  return (
    <SignupBrandProvider value={{ orgName: branding?.orgName ?? null, primaryColor: branding?.primaryColor ?? null }}>
      {children}
    </SignupBrandProvider>
  );
}
