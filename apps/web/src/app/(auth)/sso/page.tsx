import type { Metadata } from "next";
import { headers } from "next/headers";
import { SsoForm } from "./sso-form";

export const metadata: Metadata = { title: "Sign in with SSO" };

export default async function SsoPage(): Promise<React.ReactElement> {
  const onCustomDomain: boolean = Boolean((await headers()).get("x-custom-host"));
  const webUrl: string = process.env.WEB_URL || "http://localhost:3000";
  return <SsoForm onCustomDomain={onCustomDomain} webUrl={webUrl} />;
}
