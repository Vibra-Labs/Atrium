"use client";

import { resetWorkspaceCaches } from "@/lib/workspace-caches";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { SettingsLoading, SettingsSection, inputClass, listClass, primaryButton } from "@/components/settings-ui";
import { PageHeading } from "../page-heading";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

interface Organization {
  id: string;
  name: string;
  slug?: string | null;
}

/**
 * Slugs are unique across the deploy, so two agencies both called "Acme"
 * would collide. Signup solves this with a random suffix
 * (see OnboardingController.signup); do the same here.
 */
function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const suffix = Math.random().toString(36).substring(2, 8);
  return `${base}-${suffix}`;
}

export default function OrganizationsSettingsPage(): React.ReactElement {
  const router = useRouter();
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [canCreate, setCanCreate] = useState<boolean>(false);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (): Promise<void> => {
    try {
      const [listRes, activeRes] = await Promise.all([
        fetch(`${API_URL}/api/auth/organization/list`, {
          credentials: "include",
        }),
        fetch(`${API_URL}/api/organization/current`, {
          credentials: "include",
        }),
      ]);
      if (listRes.ok) {
        const data = await listRes.json();
        setOrgs(Array.isArray(data) ? data : []);
      }
      if (activeRes.ok) {
        const active = await activeRes.json();
        setActiveId(active?.id ?? null);
        setCanCreate(active?.canCreateWorkspace === true);
      }
    } catch (err) {
      console.error("Failed to load workspaces", err);
      setError("Could not load your workspaces.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function createOrg(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;

    setCreating(true);
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/auth/organization/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name: trimmed, slug: slugify(trimmed) }),
      });

      if (!res.ok) {
        // The API refuses portal clients and locked-down deploys; both surface
        // here rather than as a silent no-op.
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.message || `Create failed (${res.status})`);
      }

      const created = await res.json();
      if (created?.id) {
        const activeRes = await fetch(
          `${API_URL}/api/auth/organization/set-active`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ organizationId: created.id }),
          },
        );
        // The org exists either way; say so rather than dropping the user on
        // the old org's dashboard with no explanation.
        if (!activeRes.ok) {
          throw new Error(
            `Created ${created.name}, but could not switch to it. Pick it from the list.`,
          );
        }
      }
      setName("");
      resetWorkspaceCaches();
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      console.error("Failed to create workspace", err);
      setError(
        err instanceof Error ? err.message : "Could not create the workspace.",
      );
    } finally {
      setCreating(false);
    }
  }

  async function switchTo(organizationId: string): Promise<void> {
    if (organizationId === activeId) return;
    try {
      const res = await fetch(`${API_URL}/api/auth/organization/set-active`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ organizationId }),
      });
      if (!res.ok) throw new Error(`set-active failed (${res.status})`);
      resetWorkspaceCaches();
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      console.error("Failed to switch workspace", err);
      setError("Could not switch workspace.");
    }
  }

  return (
    <div>
      <PageHeading
        title="Workspaces"
        intro="Every workspace you belong to. Each keeps its own projects, clients and branding."
      />
      <div className="space-y-8">
        <SettingsSection>
          {loading ? (
            <SettingsLoading className="h-12" />
          ) : (
            <ul className={`${listClass} overflow-hidden`}>
              {orgs.map((org) => (
                <li key={org.id}>
                  <button
                    type="button"
                    onClick={() => switchTo(org.id)}
                    disabled={org.id === activeId}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-[var(--muted)] disabled:hover:bg-transparent"
                  >
                    <Check
                      size={16}
                      className={
                        org.id === activeId ? "opacity-100" : "opacity-0"
                      }
                    />
                    <span className="truncate">{org.name}</span>
                    {org.id === activeId && (
                      <span className="ml-auto text-xs text-[var(--muted-foreground)]">
                        Current
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SettingsSection>

        {canCreate && (
          <SettingsSection
            title="New workspace"
            intro="Run a second company from this same Atrium. You become its owner."
          >
            <form onSubmit={createOrg} className="flex gap-2">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Company name"
                aria-label="Company name"
                className={inputClass}
              />
              <button
                type="submit"
                disabled={creating || !name.trim()}
                className={primaryButton}
              >
                {creating ? "Creating…" : "Create"}
              </button>
            </form>
          </SettingsSection>
        )}
        {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      </div>
    </div>
  );
}
