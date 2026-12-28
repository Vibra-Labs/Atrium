"use client";

import { LogOut } from "lucide-react";
import { signOut } from "@/lib/sign-out";

export function SignOutButton(): React.ReactElement {
  return (
    <button
      onClick={() => void signOut()}
      className="flex items-center gap-3 w-full text-left px-3 py-2 rounded-lg hover:bg-[var(--muted)] text-sm text-[var(--muted-foreground)]"
    >
      <LogOut size={18} />
      Sign Out
    </button>
  );
}
