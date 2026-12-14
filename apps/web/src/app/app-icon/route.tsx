import { ImageResponse } from "next/og";
import { NextResponse, type NextRequest } from "next/server";
import { getHostBranding, visitorHeaders, type BrandingData } from "@/lib/branding";
import { internalApiUrl } from "@/lib/server-api";
import { ATRIUM_COLOR, logoImageType, uploadedLogoPath } from "@/lib/web-app";

const SIZES: ReadonlySet<number> = new Set([180, 192, 512]);

/** The uploaded logo as a data URL, so the renderer never fetches anything itself. */
async function logoDataUrl(branding: BrandingData): Promise<string | null> {
  const path: string | null = uploadedLogoPath(branding);
  if (!path) return null;
  try {
    // Fresh, with the visitor's IP so the API rate-limits them, not this server.
    const res: Response = await fetch(`${internalApiUrl()}${path}`, { cache: "no-store", headers: await visitorHeaders() });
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
  const initial: string = (branding.orgName.trim()[0] ?? "A").toUpperCase();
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
          initial
        )}
      </div>
    ),
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=3600" } },
  );
}

/** A square Home Screen icon for the workspace whose domain this is. */
export async function GET(request: NextRequest): Promise<Response> {
  const size: number = Number(request.nextUrl.searchParams.get("size"));
  const maskable: boolean = request.nextUrl.searchParams.get("maskable") === "1";
  if (!SIZES.has(size)) return NextResponse.json({ message: "Unsupported size" }, { status: 400 });

  // Relative, because request.url can carry the internal host behind the proxy.
  const fallback: Response = new Response(null, {
    status: 307,
    headers: { Location: size === 180 ? "/apple-touch-icon.png" : "/icon.png" },
  });

  let branding: BrandingData | null = null;
  try {
    // Fresh: icons are fetched on install, often right after a logo change.
    branding = await getHostBranding(true);
  } catch (err) {
    console.error("Failed to load branding for the app icon", err);
  }
  if (!branding) return fallback;

  const logo: string | null = await logoDataUrl(branding);
  try {
    const image: ImageResponse = render(size, maskable, branding, logo);
    // Rendering is lazy: read it here so a logo the renderer can't decode falls back to the initial.
    return new Response(await image.arrayBuffer(), { headers: image.headers });
  } catch (err) {
    console.error("Failed to draw the app icon from the logo", err);
    return logo ? render(size, maskable, branding, null) : fallback;
  }
}
