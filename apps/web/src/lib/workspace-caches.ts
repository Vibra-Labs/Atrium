import { clearCached } from "@/lib/cached";
import { resetPlanState } from "@/lib/plan-features";
import { resetWorkspaceCurrency } from "@/lib/app-config";

/** Forget everything cached for the active workspace; call after a soft workspace switch. */
export function resetWorkspaceCaches(): void {
  resetPlanState();
  clearCached();
  resetWorkspaceCurrency();
}
