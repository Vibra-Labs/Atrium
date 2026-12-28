import { Logger } from "@nestjs/common";

const logger = new Logger("WorkspaceWording");

/** Better Auth's error messages say "organization"; everything people see in Atrium says "workspace". */
export function workspaceWording(errorBody: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(errorBody);
  } catch {
    logger.debug("Auth error without a JSON body, passed on as it came");
    return errorBody;
  }
  if (typeof parsed !== "object" || parsed === null || !("message" in parsed) || typeof parsed.message !== "string") return errorBody;
  const message: string = parsed.message
    .replace(/\b([Aa])n organization\b/g, "$1 workspace")
    .replace(/\borganization(s?)\b/g, "workspace$1")
    .replace(/\bOrganization(s?)\b/g, "Workspace$1");
  return JSON.stringify({ ...parsed, message });
}
