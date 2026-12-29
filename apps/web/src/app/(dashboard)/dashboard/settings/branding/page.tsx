"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Upload, ExternalLink } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { startPreview } from "@/lib/preview-mode";
import {
  SettingsLoading,
  SettingsSection,
  dangerOutlineButton,
  secondaryButton,
} from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import { OwnerOnlyNote, useIsOwner } from "@/components/owner-only";
import { useSession } from "@/lib/session-context";
import { initials } from "@/lib/initials";
import { copyToClipboard } from "@/lib/clipboard";
import { joinLabels } from "@/lib/unsaved-changes";
import { GeneralSection } from "../general/general-section";
import { PageHeading } from "../page-heading";
import { CustomDomainSection } from "../system/custom-domain-section";
import { SaveOnEnter, useUnsavedPart } from "../unsaved-changes";
import { CompanyNameSection } from "./company-name-section";

interface Branding {
  primaryColor: string;
  logoUrl?: string;
  logoKey?: string;
  organizationId?: string;
  hideLogo?: boolean;
}

const COLOR_PRESETS = [
  { name: "Atrium teal", hex: "#006B68" },
  { name: "Cobalt", hex: "#2449C9" },
  { name: "Plum", hex: "#7A2E8E" },
  { name: "Burnt orange", hex: "#C2410C" },
  { name: "Charcoal", hex: "#1F2937" },
];

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

function getContrastColor(hexcolor: string): "black" | "white" {
  const cleanHex = hexcolor.replace("#", "");
  if (cleanHex.length !== 6) return "white";
  const r = parseInt(cleanHex.substring(0, 2), 16);
  const g = parseInt(cleanHex.substring(2, 4), 16);
  const b = parseInt(cleanHex.substring(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 150 ? "black" : "white";
}

export default function BrandingSettingsPage(): React.ReactElement {
  const router = useRouter();
  const { userId, userName } = useSession();
  const isOwner: boolean = useIsOwner();
  const { success, error: showError } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  // Saved state
  const [initialColor, setInitialColor] = useState("#006B68");
  const [initialHideLogo, setInitialHideLogo] = useState(false);
  const [branding, setBranding] = useState<Branding>({ primaryColor: "#006B68" });
  const [orgName, setOrgName] = useState("Your Studio");
  const [orgSlug, setOrgSlug] = useState("");
  // Read after mount so the server render and the first browser render match.
  const [origin, setOrigin] = useState("");
  const [loginLinkCopied, setLoginLinkCopied] = useState(false);

  // Working state
  const [currentColor, setCurrentColor] = useState("#006B68");
  const [hideLogo, setHideLogo] = useState(false);
  // Shown in the preview's address bar; kept in sync by the Custom domain section below.
  const [portalDomain, setPortalDomain] = useState<string | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [loading, setLoading] = useState(true);
  const [cacheBust, setCacheBust] = useState(() => Date.now());

  useEffect(() => {
    Promise.all([
      apiFetch<Branding>("/branding").catch((): Branding => ({ primaryColor: "#006B68" })),
      apiFetch<{ name?: string; slug?: string | null }>("/organization/current").catch(() => null),
    ])
      .then(([bData, orgData]) => {
        const color = bData.primaryColor || "#006B68";
        setBranding(bData);
        setInitialColor(color);
        setCurrentColor(color);
        setInitialHideLogo(bData.hideLogo ?? false);
        setHideLogo(bData.hideLogo ?? false);
        if (orgData?.name) setOrgName(orgData.name);
        if (orgData?.slug) setOrgSlug(orgData.slug);
        setOrigin(window.location.origin);
        setLoading(false);
      })
      .catch((err) => {
        console.error("Failed to load branding settings", err);
        showError(err instanceof Error ? err.message : "Failed to load branding");
        setLoading(false);
      });
  }, [showError]);

  // One request holds both, so they are saved as one part.
  const colorChanged: boolean = currentColor.toLowerCase() !== initialColor.toLowerCase();
  const hideLogoChanged: boolean = hideLogo !== initialHideLogo;

  const save = async (): Promise<void> => {
    if (!/^#[0-9a-f]{6}$/i.test(currentColor)) throw new Error("Enter a color like #006B68");
    await apiFetch("/branding", {
      method: "PUT",
      body: JSON.stringify({ primaryColor: currentColor, hideLogo }),
    });
    setInitialColor(currentColor);
    setInitialHideLogo(hideLogo);
    router.refresh(); // the sidebar and buttons use both
  };

  useUnsavedPart({
    dirty: colorChanged || hideLogoChanged,
    label: joinLabels([...(hideLogoChanged ? ["logo visibility"] : []), ...(colorChanged ? ["brand color"] : [])]),
    save,
    discard: () => {
      setCurrentColor(initialColor);
      setHideLogo(initialHideLogo);
    },
  });

  const contrastMode = getContrastColor(currentColor);

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingLogo(true);
    try {
      const formData = new FormData();
      formData.append("logo", file);

      const updated = await apiFetch<Branding>("/branding/logo", {
        method: "POST",
        body: formData,
      });
      setBranding((prev) => ({ ...prev, ...updated }));
      setCacheBust(Date.now());
      success("Logo updated");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to upload logo");
    } finally {
      setUploadingLogo(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleLogoRemove = async () => {
    try {
      const updated = await apiFetch<Branding>("/branding/logo", {
        method: "DELETE",
      });
      setBranding((prev) => ({ ...prev, ...updated, logoUrl: undefined, logoKey: undefined }));
      setCacheBust(Date.now());
      success("Logo removed");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to remove logo");
    }
  };

  const logoSrc = branding.logoKey
    ? `${API_URL}/api/branding/logo/${branding.organizationId}?v=${cacheBust}`
    : branding.logoUrl || null;

  const orgInitials = initials(orgName, "AT");

  const heading: React.ReactElement = (
    <PageHeading title="Company and branding" intro="Your company's details, and how your client portal looks." />
  );
  if (loading) {
    return (
      <div>
        {heading}
        <SettingsLoading className="h-96" />
      </div>
    );
  }

  return (
    <div>
      {heading}
      {/* Controls left, live preview right */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
        <div className="min-w-0 lg:col-span-7 space-y-8">
          <SettingsSection>
            <CompanyNameSection onChange={setOrgName} />
            <GeneralSection part="timezone" />
          </SettingsSection>

          <SettingsSection title="Logo" intro="PNG, JPEG, GIF or WebP, square, at least 256 px, up to 5 MB. Also used as the portal favicon.">
            <div className="flex items-center gap-4 flex-wrap">
              <div
                className="w-16 h-16 rounded-2xl flex items-center justify-center font-bold text-xl overflow-hidden shrink-0 border border-[var(--border)] transition-colors shadow-sm"
                style={{
                  backgroundColor: logoSrc ? "transparent" : currentColor,
                  color: contrastMode,
                }}
              >
                {logoSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={logoSrc} alt="Agency logo" className="w-full h-full object-contain" />
                ) : (
                  orgInitials
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <label className={`${secondaryButton} cursor-pointer hover:bg-[var(--muted)] focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--primary)]`}>
                  <Upload size={16} />
                  <span>{uploadingLogo ? "Uploading..." : "Upload new"}</span>
                  <input
                    type="file"
                    ref={fileRef}
                    onChange={handleLogoUpload}
                    accept="image/png,image/jpeg,image/gif,image/webp"
                    className="sr-only"
                    disabled={uploadingLogo}
                  />
                </label>
                {logoSrc && (
                  <button
                    type="button"
                    onClick={handleLogoRemove}
                    className={dangerOutlineButton}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
            <label className="flex w-fit cursor-pointer items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={hideLogo}
                onChange={(e) => setHideLogo(e.target.checked)}
              />
              Hide logo in the sidebar and portal header
            </label>
          </SettingsSection>

          <SettingsSection title="Brand color">
            <div className="flex items-center gap-2.5 flex-wrap">
              {COLOR_PRESETS.map((preset) => {
                const isSelected = currentColor.toLowerCase() === preset.hex.toLowerCase();
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    onClick={() => setCurrentColor(preset.hex)}
                    aria-label={preset.name}
                    className={`w-9 h-9 rounded-full transition-transform hover:scale-105 relative flex items-center justify-center ${
                      isSelected ? "ring-2 ring-offset-2 ring-[var(--foreground)] shadow-sm scale-105" : ""
                    }`}
                    style={{ backgroundColor: preset.hex }}
                  >
                    {isSelected && (
                      <Check
                        size={15}
                        className={getContrastColor(preset.hex) === "white" ? "text-white" : "text-black"}
                      />
                    )}
                  </button>
                );
              })}

              <span className="mx-1 hidden h-6 w-px bg-[var(--border)] sm:block" />

              {/* Custom Hex input */}
              <SaveOnEnter>
                <input
                  type="text"
                  aria-label="Brand color code"
                  value={currentColor}
                  onChange={(e) => setCurrentColor(e.target.value)}
                  placeholder="#006B68"
                  maxLength={7}
                  className="w-28 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono uppercase"
                />
              </SaveOnEnter>
            </div>

            <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 pt-1">
              <Check size={14} className="shrink-0" />
              <span>
                {contrastMode === "white"
                  ? "White text reads clearly on this color. We pick white for you."
                  : "Black text reads clearly on this color. We pick black for you."}
              </span>
            </p>
          </SettingsSection>

          <SettingsSection title="Custom domain" intro="Open your client portal at your own web address.">
            {isOwner ? (
              <CustomDomainSection onSavedDomainChange={setPortalDomain} />
            ) : (
              <OwnerOnlyNote>Only the owner can see and change the custom domain.</OwnerOnlyNote>
            )}
          </SettingsSection>

          {orgSlug && (
            <SettingsSection
              title="Branded login link"
              intro="Share this with your team and clients for a sign-in page with your logo and color."
            >
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all text-xs text-[var(--muted-foreground)]">
                  {origin}/login/{orgSlug}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    if (!(await copyToClipboard(`${origin}/login/${orgSlug}`))) {
                      showError("Could not copy link");
                      return;
                    }
                    setLoginLinkCopied(true);
                    setTimeout(() => setLoginLinkCopied(false), 2000);
                  }}
                  className={secondaryButton}
                >
                  {loginLinkCopied ? <Check size={16} /> : <Copy size={16} />}
                  {loginLinkCopied ? "Copied" : "Copy"}
                </button>
              </div>
            </SettingsSection>
          )}
        </div>

        {/* Right Column (5 cols): Live Client Portal Preview */}
        <div className="lg:col-span-5 space-y-3 lg:sticky lg:top-6">
          <p className="text-sm font-medium">Preview: what clients see</p>

          {/* Browser Window Mock */}
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--background)] overflow-hidden shadow-lg">
            {/* Browser top chrome */}
            <div className="flex items-center gap-2 px-3.5 py-2.5 bg-[var(--muted)]/70 border-b border-[var(--border)]">
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-400/80" />
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400/80" />
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400/80" />
              </div>
              <div className="flex-1 ml-2 px-2.5 py-1 rounded-md bg-[var(--background)] border border-[var(--border)] text-[11px] text-[var(--muted-foreground)] truncate text-center">
                {portalDomain || "portal.yourstudio.com"}
              </div>
            </div>

            {/* Portal Header inside Preview */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)] bg-[var(--background)]">
              <div className="flex items-center gap-2">
                {!hideLogo && (
                  <span
                    data-testid="preview-logo"
                    className="w-6 h-6 rounded-lg flex items-center justify-center font-bold text-[10px] overflow-hidden"
                    style={{
                      backgroundColor: logoSrc ? "transparent" : currentColor,
                      color: contrastMode,
                    }}
                  >
                    {logoSrc ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={logoSrc} alt="" className="w-full h-full object-contain" />
                    ) : (
                      orgInitials
                    )}
                  </span>
                )}
                <span className="text-xs font-bold text-[var(--foreground)] truncate max-w-[120px]">
                  {orgName || "Your company"}
                </span>
              </div>
              <span className="w-6 h-6 rounded-full bg-[var(--muted)] border border-[var(--border)]" />
            </div>

            {/* Portal Body Mock */}
            <div className="p-4 bg-[var(--muted)]/20 space-y-3 text-xs">
              {/* Project card */}
              <div className="p-3.5 rounded-xl bg-[var(--background)] border border-[var(--border)] space-y-2 shadow-sm">
                <p className="font-bold text-xs text-[var(--foreground)]">Website redesign</p>
                <div className="grid grid-cols-4 gap-1 pt-1">
                  <span className="h-1 rounded-full" style={{ backgroundColor: currentColor }} />
                  <span className="h-1 rounded-full" style={{ backgroundColor: currentColor }} />
                  <span className="h-1 rounded-full" style={{ backgroundColor: currentColor }} />
                  <span className="h-1 rounded-full bg-[var(--muted)]" />
                </div>
              </div>

              {/* Actionable review deliverable card */}
              <div
                className="p-3.5 rounded-xl bg-[var(--background)] space-y-2.5 shadow-sm"
                style={{ border: `2px solid ${currentColor}` }}
              >
                <p className="text-[10px] font-bold uppercase tracking-wider" style={{ color: currentColor }}>
                  Needs your review
                </p>
                <p className="font-semibold text-xs text-[var(--foreground)]">
                  Homepage designs, version 2
                </p>
                <div className="pt-0.5">
                  <span
                    className="inline-block px-3 py-1.5 rounded-lg text-xs font-semibold shadow-sm"
                    style={{
                      backgroundColor: currentColor,
                      color: contrastMode,
                    }}
                  >
                    Approve
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Full preview link */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() =>
                startPreview(
                  userId || "",
                  userName || "Client Preview",
                  "client@preview.local",
                  "/dashboard/settings/branding",
                  "/portal",
                )
              }
              className="inline-flex items-center gap-1.5 text-sm text-[var(--primary)] hover:underline"
            >
              <span>Open the full portal preview</span>
              <ExternalLink size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
