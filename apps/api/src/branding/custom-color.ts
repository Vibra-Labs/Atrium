import { DEFAULT_BRANDING } from "@atrium/shared";

/** Colours a workspace has without choosing one: the current default and the schema's old one. */
const DEFAULT_COLORS: string[] = [DEFAULT_BRANDING.primaryColor, "#2563eb"].map((c: string) => c.toLowerCase());

/** Whether the workspace chose this color, rather than keeping the one it was created with. */
export function isCustomPrimaryColor(color: string | null | undefined): boolean {
  return !!color && !DEFAULT_COLORS.includes(color.toLowerCase());
}
