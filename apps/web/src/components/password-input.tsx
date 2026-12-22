"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";

/** A password field with a button that shows what was typed. */
export function PasswordInput(props: Omit<React.ComponentProps<"input">, "type" | "className">): React.ReactElement {
  const [visible, setVisible] = useState<boolean>(false);
  const Icon: typeof Eye = visible ? EyeOff : Eye;
  return (
    <div className="relative">
      <input
        {...props}
        type={visible ? "text" : "password"}
        className="w-full pl-3 pr-10 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
      />
      <button
        type="button"
        onClick={() => setVisible((v: boolean) => !v)}
        className="absolute inset-y-0 right-0 px-3 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
      >
        <Icon size={16} aria-hidden="true" />
        <span className="sr-only">{visible ? "Hide password" : "Show password"}</span>
      </button>
    </div>
  );
}
