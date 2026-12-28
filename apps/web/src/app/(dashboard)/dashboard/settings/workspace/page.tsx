import { redirect } from "next/navigation";

// The old General page is now split across the settings menu; keep old links working.
export default function WorkspaceRedirect(): never {
  redirect("/dashboard/settings/branding");
}
