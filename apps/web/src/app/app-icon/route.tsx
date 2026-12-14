import { ImageResponse } from "next/og";
import { NextResponse, type NextRequest } from "next/server";
import { getHostBranding, type BrandingData } from "@/lib/branding";
import { internalApiUrl } from "@/lib/server-api";
import { ATRIUM_COLOR, iconInitial, iconVersion, logoImageType, uploadedLogoPath } from "@/lib/web-app";

const SIZES: ReadonlySet<number> = new Set([180, 192, 512]);
// Drawn icons, by size and version. Bounded, since every version ever asked for lands here.
const RENDERED: Map<string, ArrayBuffer> = new Map();
const RENDERED_MAX: number = 100;
// A versioned URL never changes what it shows.
const IMMUTABLE: string = "public, max-age=31536000, immutable";

/** The uploaded logo as a data URL, so the renderer never fetches anything itself. */
async function logoDataUrl(branding: BrandingData): Promise<string | null> {
  const path: string | null = uploadedLogoPath(branding);
  if (!path) return null;
  try {
    // The path carries the logo's version, so a cached copy is never out of date.
    const res: Response = await fetch(`${internalApiUrl()}${path}`, { next: { revalidate: 3600 } });
    if (!res.ok) return null;
    const data: Uint8Array = new Uint8Array(await res.arrayBuffer());
    const type: string | null = logoImageType(data);
    if (!type) return null;
    return `data:${type};base64,${Buffer.from(data).toString("base64")}`;
  } catch (err) {
    console.error("Failed to load the logo for the app icon", err);
    return null;
  }
}

function render(size: number, maskable: boolean, branding: BrandingData, logo: string | null): ImageResponse {
  // Maskable icons get cropped to a circle, so the mark keeps to the middle 60%.
  const inner: number = Math.round(size * (maskable ? 0.6 : 0.8));
  const color: string = branding.primaryColor || ATRIUM_COLOR;
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: logo ? "#ffffff" : color,
          color: "#ffffff",
          fontSize: Math.round(inner * 0.75),
          fontWeight: 700,
        }}
      >
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element -- rendered to PNG, not a page
          <img src={logo} alt="" width={inner} height={inner} style={{ objectFit: "contain" }} />
        ) : (
          iconInitial(branding.orgName)
        )}
      </div>
    ),
    { width: size, height: size },
  );
}

/** Draws the icon, falling back to the initial when the renderer can't decode the logo. */
async function draw(size: number, maskable: boolean, branding: BrandingData): Promise<ArrayBuffer> {
  const logo: string | null = await logoDataUrl(branding);
  try {
    // Rendering is lazy: read it here so a failure is caught.
    return await render(size, maskable, branding, logo).arrayBuffer();
  } catch (err) {
    if (!logo) throw err;
    console.error("Failed to draw the app icon from the logo", err);
    return render(size, maskable, branding, null).arrayBuffer();
  }
}

/**
 * A square Home Screen icon for the workspace whose domain this is, at /app-icon?size=&v=.
 * Only the current version is drawn; any other v is sent to it, so made-up versions
 * can't make the server draw over and over.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const params: URLSearchParams = request.nextUrl.searchParams;
  const size: number = Number(params.get("size"));
  const maskable: boolean = params.get("maskable") === "1";
  const asked: string | null = params.get("v");
  if (!SIZES.has(size)) return NextResponse.json({ message: "Unsupported size" }, { status: 400 });

  let branding: BrandingData | null;
  try {
    branding = await getHostBranding();
    // A version this server hasn't seen yet may be a logo changed within the last minute.
    if (branding && asked && asked !== iconVersion(branding)) branding = await getHostBranding(true);
  } catch (err) {
    // Not Atrium's icon in its place: an install made now would keep it.
    console.error("Failed to load branding for the app icon", err);
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }

  // Relative locations, because request.url can carry the internal host behind the proxy.
  if (!branding) {
    const atrium: string = size === 180 ? "/apple-touch-icon.png" : maskable ? "/icon-maskable.png" : "/icon.png";
    return new Response(null, { status: 307, headers: { Location: atrium } });
  }

  const version: string = iconVersion(branding);
  if (asked !== version) {
    const current: string = `/app-icon?size=${size}${maskable ? "&maskable=1" : ""}&v=${version}`;
    return new Response(null, { status: 307, headers: { Location: current, "Cache-Control": "no-store" } });
  }

  const key: string = `${size}|${maskable}|${version}`;
  let png: ArrayBuffer | undefined = RENDERED.get(key);
  if (!png) {
    png = await draw(size, maskable, branding);
    if (RENDERED.size >= RENDERED_MAX) RENDERED.delete(RENDERED.keys().next().value as string);
    RENDERED.set(key, png);
  }
  return new Response(png, { headers: { "Content-Type": "image/png", "Cache-Control": IMMUTABLE } });
}
