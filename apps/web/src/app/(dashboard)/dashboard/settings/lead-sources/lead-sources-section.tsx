"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { SettingsLoading, inputClass, listClass, primaryButton, rowAction, rowDelete } from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm-modal";
import { invalidate } from "@/lib/cached";

interface LeadSource {
  id: string;
  name: string;
}

export function LeadSourcesSection(): React.ReactElement {
  const { success, error: showError } = useToast();
  const confirm = useConfirm();
  const [sources, setSources] = useState<LeadSource[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState<string>("");
  const [newName, setNewName] = useState<string>("");
  // True once the current edit is committed or cancelled, so the blur that
  // follows Enter/Escape (input unmount) does not save again.
  const editDone = useRef<boolean>(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setSources(await apiFetch<LeadSource[]>("/lead-sources"));
    } catch (err) {
      console.error(err);
      showError("Failed to load lead sources");
    } finally {
      setLoading(false);
    }
  }, [showError]);

  useEffect(() => {
    load();
  }, [load]);

  async function run(action: () => Promise<unknown>, failure: string): Promise<boolean> {
    try {
      await action();
      invalidate("/lead-sources");
      await load();
      return true;
    } catch (err) {
      console.error(err);
      showError(err instanceof Error ? err.message : failure);
      return false;
    }
  }

  async function rename(source: LeadSource): Promise<void> {
    if (editDone.current) return;
    editDone.current = true;
    const name = editName.trim();
    if (!name || name === source.name) {
      setEditingId(null);
      return;
    }
    const ok = await run(
      () => apiFetch(`/lead-sources/${source.id}`, { method: "PUT", body: JSON.stringify({ name }) }),
      "Failed to rename lead source",
    );
    if (ok) {
      success("Lead source renamed");
      setEditingId(null);
    } else {
      editDone.current = false;
    }
  }

  async function remove(source: LeadSource): Promise<void> {
    const ok = await confirm({
      title: "Delete lead source",
      message: `Delete "${source.name}"? Contacts using it keep no source.`,
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    const deleted = await run(
      () => apiFetch(`/lead-sources/${source.id}`, { method: "DELETE" }),
      "Failed to delete lead source",
    );
    if (deleted) success("Lead source deleted");
  }

  async function add(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const added = await run(
      () => apiFetch("/lead-sources", { method: "POST", body: JSON.stringify({ name }) }),
      "Failed to add lead source",
    );
    if (added) setNewName("");
  }

  return (
    <div className="space-y-4">
      {loading ? (
        <SettingsLoading className="h-48" />
      ) : sources.length === 0 ? (
        <p className="text-sm text-[var(--muted-foreground)]">No lead sources yet.</p>
      ) : (
        <ul className={listClass}>
          {sources.map((s) => (
            <li
              key={s.id}
              data-testid="lead-source-row"
              className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
            >
              {editingId === s.id ? (
                <input
                  aria-label={`Rename ${s.name}`}
                  value={editName}
                  autoFocus
                  onChange={(e) => setEditName(e.target.value)}
                  onBlur={() => rename(s)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") rename(s);
                    if (e.key === "Escape") {
                      editDone.current = true;
                      setEditingId(null);
                    }
                  }}
                  className={inputClass}
                />
              ) : (
                <span className="min-w-0 break-words">{s.name}</span>
              )}
              <span className="flex shrink-0 gap-1">
                <button
                  onClick={() => {
                    editDone.current = false;
                    setEditingId(s.id);
                    setEditName(s.name);
                  }}
                  aria-label={`Edit ${s.name}`}
                  title="Rename"
                  className={rowAction}
                >
                  <Pencil size={14} aria-hidden />
                </button>
                <button
                  onClick={() => remove(s)}
                  aria-label={`Delete ${s.name}`}
                  title="Delete"
                  className={rowDelete}
                >
                  <Trash2 size={14} aria-hidden />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="flex gap-2">
        <input
          aria-label="New lead source"
          placeholder="New lead source"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          className={inputClass}
        />
        <button
          type="submit"
          disabled={!newName.trim()}
          className={primaryButton}
        >
          Add
        </button>
      </form>
    </div>
  );
}
