"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { invalidate } from "@/lib/cached";
import { useIsOwner } from "@/components/owner-only";
import { useToast } from "@/components/toast";
import { Field, SettingsLoading, SettingsSection, inputClass, secondaryButton, sectionClass } from "@/components/settings-ui";
import { Send } from "lucide-react";
import { enableSentry } from "@/lib/sentry";
import { useAppConfig } from "@/lib/app-config";
import { SMTP_DEFAULT_PORTS } from "@atrium/shared";
import type { SmtpSecurity } from "@atrium/shared";
import { SaveOnEnter, useUnsavedPart } from "../unsaved-changes";

interface SystemSettings {
  emailProvider: string | null;
  emailFrom: string | null;
  resendApiKey: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpUser: string | null;
  smtpPass: string | null;
  smtpSecurity: SmtpSecurity;
  maxFileSizeMb: number;
  setupCompleted: boolean;
  telemetryEnabled: boolean | null;
  timezone: string | null;
}

const defaultSettings: SystemSettings = {
  emailProvider: null,
  emailFrom: null,
  resendApiKey: null,
  smtpHost: null,
  smtpPort: null,
  smtpUser: null,
  smtpPass: null,
  smtpSecurity: "starttls",
  maxFileSizeMb: 50,
  setupCompleted: false,
  telemetryEnabled: null,
  timezone: null,
};

const SMTP_SECURITY_OPTIONS: { value: SmtpSecurity; label: string }[] = [
  { value: "starttls", label: "STARTTLS (587)" },
  { value: "tls", label: "SSL/TLS (465)" },
  { value: "none", label: "None (25)" },
];

/** The port in use: the one typed, or the usual port of the chosen security mode. */
function smtpPort(settings: SystemSettings): number {
  return settings.smtpPort ?? SMTP_DEFAULT_PORTS[settings.smtpSecurity];
}

/** Picking a security mode moves the port to that mode's usual one, unless the port was changed by hand. */
function withSmtpSecurity(settings: SystemSettings, smtpSecurity: SmtpSecurity): SystemSettings {
  const wasUsual: boolean = settings.smtpPort === null || settings.smtpPort === SMTP_DEFAULT_PORTS[settings.smtpSecurity];
  return { ...settings, smtpSecurity, smtpPort: wasUsual ? SMTP_DEFAULT_PORTS[smtpSecurity] : settings.smtpPort };
}

function timezoneOptions(browserZone: string): string[] {
  const zones: string[] = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const withUtc: string[] = zones.includes("UTC") ? zones : ["UTC", ...zones];
  return !browserZone || withUtc.includes(browserZone) ? withUtc : [browserZone, ...withUtc];
}

/** Which settings to show; each part saves only its own fields. */
export type GeneralPart = "email" | "timezone" | "advanced";

const PART_LABELS: Record<GeneralPart, string> = {
  email: "email settings",
  timezone: "timezone",
  advanced: "maximum file size",
};

/** What saving a part sends. The API key and password only go along when a new one was typed. */
function payloadFor(part: GeneralPart, settings: SystemSettings, newApiKey: string, newSmtpPass: string): Record<string, unknown> {
  if (part === "timezone") return { timezone: settings.timezone };
  if (part === "advanced") return { maxFileSizeMb: settings.maxFileSizeMb };
  return {
    emailProvider: settings.emailProvider,
    emailFrom: settings.emailFrom || null,
    smtpHost: settings.smtpHost || null,
    smtpPort: settings.emailProvider === "smtp" ? smtpPort(settings) : settings.smtpPort,
    smtpUser: settings.smtpUser || null,
    smtpSecurity: settings.smtpSecurity,
    ...(newApiKey && { resendApiKey: newApiKey }),
    ...(newSmtpPass && { smtpPass: newSmtpPass }),
  };
}

export function GeneralSection({ part }: { part: GeneralPart }): React.ReactElement {
  const [saved, setSaved] = useState<SystemSettings>(defaultSettings);
  const [settings, setSettings] = useState<SystemSettings>(defaultSettings);
  const [newApiKey, setNewApiKey] = useState<string>("");
  const [newSmtpPass, setNewSmtpPass] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [testingEmail, setTestingEmail] = useState<boolean>(false);
  const { success, error: showError } = useToast();
  const isOwner: boolean = useIsOwner();
  // On the hosted service Atrium already sends every workspace's email, so its own settings are optional and tucked away.
  const hosted: boolean = useAppConfig()?.billingEnabled === true;
  const [ownEmailOpen, setOwnEmailOpen] = useState<boolean>(false);
  // Read on the client only: during server rendering this would be the server's zone.
  const [browserZone, setBrowserZone] = useState<string>("");
  useEffect(() => setBrowserZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);

  useEffect(() => {
    apiFetch<SystemSettings>("/settings")
      .then((data) => {
        setSaved(data);
        setSettings(data);
        // A workspace that already has its own email settings sees them without opening anything.
        setOwnEmailOpen(!!data.emailProvider);
      })
      .catch((err) => {
        console.error("Failed to load settings", err);
        showError(err instanceof Error ? err.message : "Failed to load settings");
      })
      .finally(() => setLoading(false));
  }, [showError]);

  const payload: Record<string, unknown> = payloadFor(part, settings, newApiKey, newSmtpPass);
  const dirty: boolean = JSON.stringify(payload) !== JSON.stringify(payloadFor(part, saved, "", ""));

  const save = async (): Promise<void> => {
    const updated = await apiFetch<SystemSettings>("/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    setSaved(updated);
    // Anything typed while this was saving stays, still unsaved.
    setSettings((current) => (current === settings ? updated : current));
    setNewApiKey((current) => (current === newApiKey ? "" : current));
    setNewSmtpPass((current) => (current === newSmtpPass ? "" : current));
    // The menu shows whether email is set up.
    invalidate("/settings");
  };

  useUnsavedPart({
    dirty,
    label: PART_LABELS[part],
    save,
    discard: () => {
      setSettings(saved);
      setNewApiKey("");
      setNewSmtpPass("");
    },
  });

  const handleTelemetryToggle = async (enabled: boolean): Promise<void> => {
    const previous: boolean | null = settings.telemetryEnabled;
    setSettings((prev) => ({ ...prev, telemetryEnabled: enabled })); // show the click at once; undone if the save fails
    try {
      await apiFetch<SystemSettings>("/settings", {
        method: "PATCH",
        body: JSON.stringify({ telemetryEnabled: enabled }),
      });
      if (enabled) enableSentry();
      success(enabled ? "Error reporting turned on" : "Error reporting turned off");
    } catch (err) {
      console.error("Failed to change error reporting", err);
      setSettings((prev) => ({ ...prev, telemetryEnabled: previous }));
      showError(err instanceof Error ? err.message : "Failed to save setting");
    }
  };

  const handleTestEmail = async (): Promise<void> => {
    setTestingEmail(true);
    try {
      const result = await apiFetch<{ success: boolean; message: string }>(
        "/settings/test-email",
        { method: "POST" },
      );
      if (result.success) {
        success(result.message);
      } else {
        showError(result.message);
      }
    } catch (err) {
      console.error("Failed to send test email", err);
      showError(err instanceof Error ? err.message : "Failed to send test email");
    } finally {
      setTestingEmail(false);
    }
  };

  if (loading) {
    return (
      <section className={sectionClass}>
        <SettingsLoading className={part === "email" ? "h-44" : "h-20"} />
      </section>
    );
  }

  if (part === "timezone") {
    return (
      <Field
        id="workspace-timezone"
        label="Timezone"
        hint={
          <>
            The Monday digest and Friday update reminder go out in this timezone. Not set means UTC.
            {!isOwner && " Only the owner can change the timezone."}
            {isOwner && browserZone && settings.timezone !== browserZone && (
              <>
                {" "}
                <button
                  type="button"
                  onClick={() => setSettings({ ...settings, timezone: browserZone })}
                  className="text-[var(--primary)] hover:underline"
                >
                  Use {browserZone.replace(/_/g, " ")}
                </button>
              </>
            )}
          </>
        }
      >
        <select
          id="workspace-timezone"
          disabled={!isOwner}
          value={settings.timezone ?? ""}
          onChange={(e) => setSettings({ ...settings, timezone: e.target.value || null })}
          className={inputClass}
        >
          <option value="">Not set</option>
          {timezoneOptions(browserZone).map((zone) => (
            <option key={zone} value={zone}>
              {zone.replace(/_/g, " ")}
            </option>
          ))}
        </select>
      </Field>
    );
  }

  if (part === "advanced") {
    return (
      <>
        <SettingsSection title="Files">
          <Field id="max-file-size" label={`Maximum file size: ${settings.maxFileSizeMb} MB`}>
            <input
              id="max-file-size"
              type="range"
              min={1}
              max={500}
              value={settings.maxFileSizeMb}
              onChange={(e) => setSettings({ ...settings, maxFileSizeMb: parseInt(e.target.value, 10) })}
              style={{ "--filled": (settings.maxFileSizeMb - 1) / 499 } as React.CSSProperties}
              className="block w-full"
            />
            <div className="mt-1 flex justify-between text-xs text-[var(--muted-foreground)]">
              <span>1 MB</span>
              <span>500 MB</span>
            </div>
          </Field>
        </SettingsSection>
        <SettingsSection
          title="Error reporting"
          intro="Share anonymous crash reports and error data with the Atrium team to help fix bugs and improve the product. No personal data or client information is ever included."
        >
          <label className="flex w-fit cursor-pointer items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={settings.telemetryEnabled === true}
              onChange={(e) => void handleTelemetryToggle(e.target.checked)}
            />
            Enable anonymous error reporting
          </label>
        </SettingsSection>
      </>
    );
  }

  const emailFields: React.ReactElement = (
    <SaveOnEnter>
      <Field id="email-provider" label="Email provider">
        <select
          id="email-provider"
          value={settings.emailProvider ?? ""}
          onChange={(e) => setSettings({ ...settings, emailProvider: e.target.value || null })}
          className={inputClass}
        >
          <option value="">None (disabled)</option>
          <option value="resend">Resend</option>
          <option value="smtp">SMTP</option>
        </select>
      </Field>

      <Field id="email-from" label="From email" hint="The sender address for outgoing emails.">
        <input
          id="email-from"
          type="email"
          placeholder="noreply@example.com"
          value={settings.emailFrom ?? ""}
          onChange={(e) => setSettings({ ...settings, emailFrom: e.target.value })}
          className={inputClass}
        />
      </Field>

      {settings.emailProvider === "resend" && (
        <Field
          id="resend-api-key"
          label="Resend API key"
          hint={saved.resendApiKey && !newApiKey && "An API key is already configured. Enter a new value to replace it."}
        >
          <input
            id="resend-api-key"
            type="password"
            autoComplete="off"
            placeholder={saved.resendApiKey ? "Enter new key to replace" : "re_xxxxxxxx"}
            value={newApiKey}
            onChange={(e) => setNewApiKey(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}

      {settings.emailProvider === "smtp" && (
        <>
          <Field id="smtp-host" label="SMTP host">
            <input
              id="smtp-host"
              type="text"
              placeholder="smtp.example.com"
              value={settings.smtpHost ?? ""}
              onChange={(e) => setSettings({ ...settings, smtpHost: e.target.value })}
              className={inputClass}
            />
          </Field>
          <div>
            <div className="grid grid-cols-2 gap-3">
              <Field id="smtp-security" label="Security">
                <select
                  id="smtp-security"
                  value={settings.smtpSecurity}
                  onChange={(e) => setSettings(withSmtpSecurity(settings, e.target.value as SmtpSecurity))}
                  className={inputClass}
                >
                  {SMTP_SECURITY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </Field>
              <Field id="smtp-port" label="Port">
                <input
                  id="smtp-port"
                  type="number"
                  value={smtpPort(settings)}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      smtpPort: e.target.value ? parseInt(e.target.value, 10) : null,
                    })
                  }
                  className={inputClass}
                />
              </Field>
            </div>
            <p className="mt-2 text-xs text-[var(--muted-foreground)]">
              Most providers use STARTTLS on port 587 or SSL/TLS on port 465. Change the port if yours differs.
            </p>
          </div>
          <Field id="smtp-user" label="Username">
            <input
              id="smtp-user"
              type="text"
              autoComplete="off"
              placeholder="SMTP username"
              value={settings.smtpUser ?? ""}
              onChange={(e) => setSettings({ ...settings, smtpUser: e.target.value })}
              className={inputClass}
            />
          </Field>
          <Field
            id="smtp-pass"
            label="Password"
            hint={saved.smtpPass && !newSmtpPass && "A password is already configured. Enter a new value to replace it."}
          >
            <input
              id="smtp-pass"
              type="password"
              autoComplete="new-password"
              placeholder={saved.smtpPass ? "Enter new password to replace" : "SMTP password"}
              value={newSmtpPass}
              onChange={(e) => setNewSmtpPass(e.target.value)}
              className={inputClass}
            />
          </Field>
        </>
      )}

      {settings.emailProvider && (
        <div>
          <button type="button" onClick={handleTestEmail} disabled={testingEmail || dirty} className={secondaryButton}>
            <Send size={16} />
            {testingEmail ? "Sending..." : "Send test email"}
          </button>
          {/* The test uses what is saved, so it would check the old settings. */}
          {dirty && <p className="mt-2 text-xs text-[var(--muted-foreground)]">Save your changes to send a test email.</p>}
        </div>
      )}
    </SaveOnEnter>
  );

  // The self-hosted Email page's title already introduces the fields.
  if (!hosted) return <SettingsSection>{emailFields}</SettingsSection>;

  return (
    <SettingsSection
      title="Email"
      intro="Email is already set up. Atrium sends your invites, notifications and invoices for you. Only add your own mail settings if you want emails to come from your own domain."
    >
      <details
        open={ownEmailOpen}
        onToggle={(e) => setOwnEmailOpen(e.currentTarget.open)}
        className="rounded-lg border border-[var(--border)] px-4 py-3"
      >
        <summary className="cursor-pointer text-sm font-medium">Use my own email (optional)</summary>
        <div className="pt-4">{emailFields}</div>
      </details>
    </SettingsSection>
  );
}
