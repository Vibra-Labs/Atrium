const REDACTED: string = "[redacted]";

/** Path segments whose next segment is a secret (signing tokens, reset tokens, invitation ids). */
const TOKEN_ROUTE_SEGMENTS: ReadonlySet<string> = new Set([
  "sign-via-token",
  "reset-password",
  "magic-link",
  "verify-email",
  "invitations",
]);

/** Literal route words that can follow a token route segment and are not secrets. */
const LITERAL_SEGMENTS: ReadonlySet<string> = new Set(["verify"]);

/**
 * A request URL that is safe to log: every query value becomes "[redacted]"
 * (names are kept), the token segment of known token routes is redacted and
 * any fragment is dropped.
 */
export function redactUrl(url: string | undefined): string {
  if (!url) return "";
  const withoutFragment: string = url.split("#")[0];
  const queryStart: number = withoutFragment.indexOf("?");
  const path: string = queryStart === -1 ? withoutFragment : withoutFragment.slice(0, queryStart);
  const query: string | null = queryStart === -1 ? null : withoutFragment.slice(queryStart + 1);

  const segments: string[] = path.split("/");
  const redactedPath: string = segments
    .map((segment: string, i: number): string => {
      const previous: string | undefined = segments[i - 1];
      const isToken: boolean =
        previous !== undefined &&
        TOKEN_ROUTE_SEGMENTS.has(previous) &&
        segment !== "" &&
        !LITERAL_SEGMENTS.has(segment);
      return isToken ? REDACTED : segment;
    })
    .join("/");

  if (query === null) return redactedPath;
  const redactedQuery: string = query
    .split("&")
    .map((pair: string): string => {
      const eq: number = pair.indexOf("=");
      return eq === -1 ? pair : `${pair.slice(0, eq)}=${REDACTED}`;
    })
    .join("&");
  return `${redactedPath}?${redactedQuery}`;
}
