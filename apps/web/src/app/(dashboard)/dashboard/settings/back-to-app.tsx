"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { DASHBOARD_PATH, loadBackHref } from "@/lib/last-dashboard-page";
import { useSession } from "@/lib/session-context";

export function BackToApp({ className }: { className: string }): React.ReactElement {
  const { orgId } = useSession();
  const [href, setHref] = useState<string>(DASHBOARD_PATH);
  // Read after mount: the server can't see this tab's storage.
  useEffect(() => setHref(loadBackHref(orgId)), [orgId]);

  return (
    <Link href={href} className={className}>
      <ChevronLeft size={18} className="shrink-0" />
      Back to app
    </Link>
  );
}
