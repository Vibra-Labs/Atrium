"use client";

import { useCallback, useEffect, useState } from "react";
import { secondaryButton, sectionClass } from "@/components/settings-ui";
import { ApiError, apiFetch } from "@/lib/api";

interface SessionSummary {
  id: string;
  device: string;
  ipAddress: string | null;
  createdAt: string;
  lastActiveAt: string;
  current: boolean;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** The user's signed-in browsers, with sign-out for one or all of the others. Plain on the dashboard's settings page, which has no cards. */
export function SessionsSection({ plain = false }: { plain?: boolean }): React.ReactElement {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [error, setError] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [hidden, setHidden] = useState<boolean>(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setSessions(await apiFetch<SessionSummary[]>("/sessions"));
    } catch (err) {
      // Refused while previewing as a client and in the shared demo: nothing to show.
      if (err instanceof ApiError && err.status === 403) {
        setHidden(true);
        return;
      }
      console.error("Failed to load sessions", err);
      setError("Couldn't load your sessions");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const revoke = async (id: string | null): Promise<void> => {
    setBusy(id ?? "all");
    setError("");
    try {
      await apiFetch(id ? `/sessions/${encodeURIComponent(id)}` : "/sessions", { method: "DELETE" });
      await load();
    } catch (err) {
      console.error("Failed to sign out session", err);
      setError(err instanceof Error ? err.message : "Couldn't sign that session out");
    } finally {
      setBusy(null);
    }
  };

  const others: number = sessions?.filter((s) => !s.current).length ?? 0;
  if (hidden) return <></>;

  return (
    <section className={plain ? sectionClass : "space-y-3 rounded-lg border border-[var(--border)] p-6 max-w-2xl"} data-testid="sessions-section">
      <div>
        <h2 className={`${plain ? "text-base" : "text-lg"} font-semibold`}>Where you&apos;re signed in</h2>
        <p className={`text-sm text-[var(--muted-foreground)] ${plain ? "mt-1" : ""}`}>
          Sessions last 30 days. Sign out any browser you don&apos;t recognize.
        </p>
      </div>

      {!sessions && !error && <div className="h-16 bg-[var(--muted)] rounded-lg animate-pulse" />}

      {sessions && (
        <ul className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-lg">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-3 p-3" data-testid="session-row">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium">
                  {s.device}
                  {s.current && <span className="ml-2 text-xs text-emerald-600 dark:text-emerald-400">This browser</span>}
                </p>
                <p className="text-xs text-[var(--muted-foreground)] break-words">
                  {s.ipAddress || "Unknown address"} · Last active {formatDate(s.lastActiveAt)} · Signed in{" "}
                  {formatDate(s.createdAt)}
                </p>
              </div>
              {!s.current && (
                <button
                  type="button"
                  onClick={() => void revoke(s.id)}
                  disabled={busy !== null}
                  className="text-sm text-red-600 hover:underline disabled:opacity-50"
                >
                  {busy === s.id ? "Signing out..." : "Sign out"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {others > 0 && (
        <button
          type="button"
          onClick={() => void revoke(null)}
          disabled={busy !== null}
          className={plain ? secondaryButton : "px-3 py-1.5 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)] disabled:opacity-50"}
        >
          {busy === "all" ? "Signing out..." : "Sign out everywhere else"}
        </button>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
    </section>
  );
}
