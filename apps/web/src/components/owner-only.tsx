"use client";

import { useSession } from "@/lib/session-context";

/** Whether to offer what the API lets only the workspace owner change. */
export function useIsOwner(): boolean {
  return useSession().role === "owner";
}

export function OwnerOnlyNote({ children }: { children: React.ReactNode }): React.ReactElement {
  return <p className="text-sm text-[var(--muted-foreground)]">{children}</p>;
}

/** A page whose settings only the owner can save: admins see the same fields, read-only. */
export function OwnerOnly({ children }: { children: React.ReactNode }): React.ReactElement {
  const isOwner: boolean = useIsOwner();
  if (isOwner) return <>{children}</>;
  return (
    <fieldset disabled className="min-w-0 space-y-8">
      <OwnerOnlyNote>Only the owner can change these settings.</OwnerOnlyNote>
      {children}
    </fieldset>
  );
}
