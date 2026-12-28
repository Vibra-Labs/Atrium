import { mayLeave } from "@/lib/unsaved-changes";

const API_URL: string = process.env.NEXT_PUBLIC_API_URL || "";

/** Ends the session and goes to the login page, asking first if a settings page has unsaved changes. */
export async function signOut(): Promise<void> {
  if (!(await mayLeave())) return;
  try {
    await fetch(`${API_URL}/api/auth/sign-out`, { method: "POST", credentials: "include" });
    window.location.href = "/login";
  } catch (err) {
    console.error("Failed to sign out", err);
  }
}
