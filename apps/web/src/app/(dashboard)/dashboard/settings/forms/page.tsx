import { redirect } from "next/navigation";

// Form templates moved under Projects and contacts; keep old links working.
export default function FormsRedirect(): never {
  redirect("/dashboard/settings/lists/forms");
}
