import type { Metadata, MetadataRoute } from "next";
import type { BrandingData } from "./branding";

interface ThemeColorDescriptor {
  media: string;
  color: string;
}

export const ATRIUM_COLOR: string = "#006b68";
const DARK_BACKGROUND: string = "#0a0a0a";
// Home screens cut labels off at about this many characters.
const SHORT_NAME_MAX: number = 15;

const ATRIUM_ICONS: MetadataRoute.Manifest["icons"] = [
  { src: "/icon-64.png", sizes: "64x64", type: "image/png" },
  { src: "/icon.png", sizes: "512x512", type: "image/png" },
  { src: "/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
];

/**
 * A short key for what the drawn icon depends on. It goes in the icon URLs, so a new
 * logo, color or name gets a new URL instead of an icon cached for an hour.
 */
export function iconVersion(branding: BrandingData): string {
  const input: string = [branding.orgName, branding.primaryColor, branding.logoSrc, branding.hideLogo].join("|");
  let hash: number = 5381;
  for (let i: number = 0; i < input.length; i++) hash = ((hash * 33) ^ input.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

// Square PNGs drawn from the workspace's logo or initial (see app/app-icon/route.tsx).
function workspaceIcons(branding: BrandingData): MetadataRoute.Manifest["icons"] {
  const v: string = iconVersion(branding);
  return [
    { src: `/app-icon?size=192&v=${v}`, sizes: "192x192", type: "image/png" },
    { src: `/app-icon?size=512&v=${v}`, sizes: "512x512", type: "image/png" },
    { src: `/app-icon?size=512&maskable=1&v=${v}`, sizes: "512x512", type: "image/png", purpose: "maskable" },
  ];
}

function shortName(name: string): string {
  if (name.length <= SHORT_NAME_MAX) return name;
  let result: string = "";
  for (const word of name.split(/\s+/)) {
    const next: string = result ? `${result} ${word}` : word;
    if (next.length > SHORT_NAME_MAX) break;
    result = next;
  }
  return result || name.slice(0, SHORT_NAME_MAX);
}

/** The install manifest: Atrium's, or the workspace's on its own domain. */
export function buildManifest(branding: BrandingData | null): MetadataRoute.Manifest {
  const name: string = branding?.orgName || "Atrium";
  return {
    name,
    short_name: shortName(name),
    description: branding ? `Client portal for ${name}` : "Client portal for agencies and freelancers",
    // Signed-out visitors are sent to /login, clients on to /portal.
    start_url: "/dashboard",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: branding?.primaryColor || ATRIUM_COLOR,
    icons: branding ? workspaceIcons(branding) : ATRIUM_ICONS,
  };
}

/** The tab title: the workspace's name, else Atrium's, after each page's own title. */
export function pageTitle(orgName: string | null | undefined): Metadata["title"] {
  const name: string = orgName || "Atrium";
  return { default: name, template: `%s · ${name}` };
}

/** The tab icon: drawn from the workspace's brand on its own domain, else Atrium's. */
export function favicon(branding: BrandingData | null): string {
  return branding ? `/app-icon?size=192&v=${iconVersion(branding)}` : "/icon-64.png";
}

/** The Home Screen icon iOS uses, which ignores the manifest's. */
export function appleIcon(branding: BrandingData | null): string {
  return branding ? `/app-icon?size=180&v=${iconVersion(branding)}` : "/apple-touch-icon.png";
}

/**
 * Where the workspace's own uploaded logo is served on the API, with its version, or
 * null. Logos hosted elsewhere are left out so the server never fetches an arbitrary URL.
 */
export function uploadedLogoPath(branding: BrandingData): string | null {
  if (branding.hideLogo || !branding.logoSrc || !branding.orgId) return null;
  const path: string = `/api/branding/logo/${branding.orgId}`;
  const { pathname, search } = new URL(branding.logoSrc, "http://local");
  return pathname === path ? `${path}${search}` : null;
}

// Letters and digits the icon's built-in font can draw (Latin, with accents).
const DRAWABLE: RegExp = /[0-9A-Za-z\u00C0-\u024F]/u;

/** The letter drawn on an icon with no logo: the name's first drawable one, else "A". */
export function iconInitial(name: string): string {
  const first: string | undefined = Array.from(name).find((ch: string) => DRAWABLE.test(ch));
  return (first ?? "A").toUpperCase();
}

interface ImageSignature {
  type: string;
  bytes: number[];
}

const SIGNATURES: ReadonlyArray<ImageSignature> = [
  { type: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47] },
  { type: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { type: "image/gif", bytes: [0x47, 0x49, 0x46, 0x38] },
];

/**
 * The logo's image type, read from its first bytes because local storage serves
 * every file as application/octet-stream. Null for formats the icon renderer
 * draws as blank (WebP among them), so those fall back to the initial.
 */
export function logoImageType(data: Uint8Array): string | null {
  const match: ImageSignature | undefined = SIGNATURES.find((sig: ImageSignature) =>
    sig.bytes.every((byte: number, i: number) => data[i] === byte),
  );
  return match?.type ?? null;
}

/** Browser bar color: the brand color in light mode, the app background in dark mode. */
export function buildThemeColor(branding: BrandingData | null): ThemeColorDescriptor[] {
  return [
    { media: "(prefers-color-scheme: light)", color: branding?.primaryColor || ATRIUM_COLOR },
    { media: "(prefers-color-scheme: dark)", color: DARK_BACKGROUND },
  ];
}

/** iPadOS Safari asks for the desktop site as a Mac; a touch screen gives it away. */
export function isIos(userAgent: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/** Safari itself, not Chrome or Firefox for iOS or an app's built-in browser, at 16.4 or later. */
function isSafariWithWebPush(userAgent: string): boolean {
  if (/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(userAgent) || !/Safari\//.test(userAgent)) return false;
  const match: RegExpMatchArray | null = userAgent.match(/Version\/(\d+)\.(\d+)/);
  if (!match) return false;
  const major: number = Number(match[1]);
  const minor: number = Number(match[2]);
  return major > 16 || (major === 16 && minor >= 4);
}

/** iOS only offers push to apps added to the Home Screen from Safari 16.4 on. */
export function needsInstallForPush(
  userAgent: string,
  maxTouchPoints: number,
  standalone: boolean,
  hasPushManager: boolean,
): boolean {
  if (standalone || hasPushManager) return false;
  return isIos(userAgent, maxTouchPoints) && isSafariWithWebPush(userAgent);
}

/**
 * An app added to the iOS Home Screen keeps its own cookies, and email links
 * open in Safari, so a sign-in link signs in Safari rather than the app.
 */
export function linkOpensOutsideApp(userAgent: string, maxTouchPoints: number, standalone: boolean): boolean {
  return standalone && isIos(userAgent, maxTouchPoints);
}
