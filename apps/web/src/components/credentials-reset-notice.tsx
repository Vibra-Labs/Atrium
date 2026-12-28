"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { X } from "lucide-react";

/** Query flag the API adds to the verify-email redirect when it removed the account's earlier sign-in methods. */
export const CREDENTIALS_RESET_PARAM: string = "credentialsReset";
const STORAGE_KEY: string = "atrium:credentials-reset";

/** Where this person can set a password: the portal or dashboard settings page, or null off those surfaces. */
export function passwordSettingsHref(pathname: string | null): string | null {
  if (!pathname) return null;
  if (pathname === "/portal" || pathname.startsWith("/portal/")) return "/portal/settings";
  if (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) return "/dashboard/settings/security";
  return null;
}

function writeFlag(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(STORAGE_KEY, "1");
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch (err) {
    console.error("Could not store the credentials-reset notice", err);
  }
}

function readFlag(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === "1";
  } catch (err) {
    console.error("Could not read the credentials-reset notice", err);
    return false;
  }
}

export function CredentialsResetBanner({
  href,
  onDismiss,
}: {
  href: string;
  onDismiss: () => void;
}): React.ReactElement {
  return (
    <div
      role="status"
      className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-lg rounded-lg border border-[var(--border)] bg-[var(--background)] p-4 shadow-lg flex items-start gap-3"
    >
      <p className="text-sm flex-1">
        Your email is confirmed and you&apos;re signed in here. For your security, sign-in methods set up before
        confirmation were removed — set a password in{" "}
        <Link href={href} onClick={onDismiss} className="font-medium underline">
          {href === "/portal/settings" ? "Settings" : "Settings → Sign-in and security"}
        </Link>{" "}
        to sign in on other devices.
      </p>
      <button onClick={onDismiss} aria-label="Dismiss" className="shrink-0 hover:opacity-70">
        <X size={16} />
      </button>
    </div>
  );
}

/**
 * One-time notice after a confirmation link opened on another device removed
 * the account's earlier sign-in methods. The link may land on a page that
 * redirects again (accept-invite), so the flag is kept in session storage
 * until a dashboard or portal page shows it; the query param is removed at once.
 */
export function CredentialsResetNotice(): React.ReactElement | null {
  const router = useRouter();
  const pathname: string | null = usePathname();
  const [show, setShow] = useState<boolean>(false);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get(CREDENTIALS_RESET_PARAM) === "1") {
      url.searchParams.delete(CREDENTIALS_RESET_PARAM);
      writeFlag(true);
      router.replace(`${url.pathname}${url.search}${url.hash}`);
    }
    if (passwordSettingsHref(url.pathname) && readFlag()) {
      writeFlag(false); // shown once
      setShow(true);
    }
  }, [router, pathname]);

  const href: string | null = passwordSettingsHref(pathname);
  if (!show || !href) return null;
  return <CredentialsResetBanner href={href} onDismiss={() => setShow(false)} />;
}
