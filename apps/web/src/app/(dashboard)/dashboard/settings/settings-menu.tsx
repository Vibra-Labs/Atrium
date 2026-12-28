"use client";

import { createContext, useContext } from "react";
import {
  Bell,
  CreditCard,
  ListChecks,
  Mail,
  Palette,
  PanelLeft,
  Plug,
  Receipt,
  ShieldCheck,
  SlidersHorizontal,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useAppConfig } from "@/lib/app-config";
import { useCachedApi } from "@/lib/cached";
import { NOTIFICATIONS_PATH, SETTINGS_PATH, SIDE_MENU_PATH } from "@/lib/last-dashboard-page";

export const LISTS_PATH = "/dashboard/settings/lists";

export interface SettingsEntry {
  href: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  badge?: string;
}

export interface SettingsGroup {
  label: string;
  entries: SettingsEntry[];
}

interface EmailStatus {
  emailProvider: string | null;
  serverEmailConfigured: boolean;
}

/** What the server already knew when it rendered the page, so the menu is complete from the start. */
export interface SettingsMenuStart {
  billingEnabled: boolean | null;
  emailMissing: boolean;
}

const StartContext = createContext<SettingsMenuStart>({ billingEnabled: null, emailMissing: false });

export function SettingsMenuProvider({ start, children }: { start: SettingsMenuStart; children: React.ReactNode }): React.ReactElement {
  return <StartContext.Provider value={start}>{children}</StartContext.Provider>;
}

/** The settings menu for this deployment: Plan is hosted only, Email self-hosted only. */
export function useSettingsMenu(): SettingsGroup[] {
  const start: SettingsMenuStart = useContext(StartContext);
  const billingEnabled: boolean | null = useAppConfig()?.billingEnabled ?? start.billingEnabled;
  const email: EmailStatus | null = useCachedApi<EmailStatus>("/settings");
  const emailMissing: boolean = email ? !email.emailProvider && !email.serverEmailConfigured : start.emailMissing;

  const workspace: SettingsEntry[] = [
    { href: `${SETTINGS_PATH}/branding`, label: "Company and branding", hint: "Name, timezone, logo, color and domain", icon: Palette },
    { href: `${SETTINGS_PATH}/team`, label: "Team", hint: "People who work with you, and their sign-in rules", icon: Users },
    { href: SIDE_MENU_PATH, label: "Side menu", hint: "What your team sees in the main menu", icon: PanelLeft },
    { href: `${SETTINGS_PATH}/payments`, label: "Client payments", hint: "Currency and online payments", icon: CreditCard },
    { href: LISTS_PATH, label: "Projects and contacts", hint: "Statuses, labels, pipelines and forms", icon: ListChecks },
    { href: `${SETTINGS_PATH}/integrations`, label: "Integrations", hint: "Slack, Discord, webhooks and API keys", icon: Plug },
  ];
  if (billingEnabled === false) {
    workspace.push({
      href: `${SETTINGS_PATH}/email`,
      label: "Email",
      hint: "How Atrium sends your emails",
      icon: Mail,
      badge: emailMissing ? "Not set up" : undefined,
    });
  }
  if (billingEnabled === true) {
    workspace.push({ href: `${SETTINGS_PATH}/billing`, label: "Plan", hint: "Your Atrium subscription", icon: Receipt });
  }
  workspace.push({
    href: `${SETTINGS_PATH}/advanced`,
    label: "Advanced",
    hint: "File size limit and error reporting",
    icon: SlidersHorizontal,
  });

  return [
    {
      label: "Your account",
      entries: [
        { href: `${SETTINGS_PATH}/account`, label: "Profile", hint: "Your name and account", icon: User },
        { href: NOTIFICATIONS_PATH, label: "Notifications", hint: "Emails Atrium sends you", icon: Bell },
        { href: `${SETTINGS_PATH}/security`, label: "Sign-in and security", hint: "Password, two-factor, passkeys and devices", icon: ShieldCheck },
      ],
    },
    { label: "Workspace", entries: workspace },
  ];
}
