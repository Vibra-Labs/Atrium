import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getBrandingByDomain } from "@/lib/branding";

/** A workspace's own domain is for its clients: no Atrium signup there. */
export default async function SignupLayout({ children }: { children: React.ReactNode }): Promise<React.ReactNode> {
  const customHost: string | null = (await headers()).get("x-custom-host");
  if (customHost && (await getBrandingByDomain(customHost))) redirect("/login");
  return children;
}
