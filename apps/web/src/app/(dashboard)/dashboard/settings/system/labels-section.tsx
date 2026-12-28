"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { SettingsLoading, inputClass, listClass, primaryButton, rowAction, rowDelete } from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import { useConfirm } from "@/components/confirm-modal";
import { Pencil, Trash2, Check, X } from "lucide-react";
import { ColorPatchGrid, PRESET_COLORS } from "@/components/color-patch-grid";
import { invalidate } from "@/lib/cached";

interface Label {
  id: string;
  name: string;
  color: string;
}

export function LabelsSection() {
  const [labels, setLabels] = useState<Label[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<string>(PRESET_COLORS[0].hex);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState("");
  const { success, error: showError } = useToast();
  const confirm = useConfirm();

  const loadLabels = () => {
    apiFetch<Label[]>("/labels")
      .then((data) => {
        setLabels(data);
        setLoading(false);
      })
      .catch((err) => {
        showError(err instanceof Error ? err.message : "Failed to load labels");
        setLoading(false);
      });
  };

  useEffect(() => {
    loadLabels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreate = async () => {
    if (!newName.trim() || creating) return;
    setCreating(true);
    try {
      await apiFetch("/labels", {
        method: "POST",
        body: JSON.stringify({ name: newName.trim(), color: newColor }),
      });
      setNewName("");
      setNewColor(PRESET_COLORS[0].hex);
      success("Label created");
      invalidate("/labels");
      loadLabels();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to create label");
    } finally {
      setCreating(false);
    }
  };

  const handleEdit = (label: Label) => {
    setEditingId(label.id);
    setEditName(label.name);
    setEditColor(label.color);
  };

  const handleSaveEdit = async () => {
    if (!editingId || !editName.trim()) return;
    try {
      await apiFetch(`/labels/${editingId}`, {
        method: "PUT",
        body: JSON.stringify({ name: editName.trim(), color: editColor }),
      });
      setEditingId(null);
      success("Label updated");
      invalidate("/labels");
      loadLabels();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to update label");
    }
  };

  const handleDelete = async (label: Label) => {
    const ok = await confirm({
      title: "Delete label",
      message: `Delete "${label.name}"? It will be removed from all assigned items.`,
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/labels/${label.id}`, { method: "DELETE" });
      success("Label deleted");
      invalidate("/labels");
      loadLabels();
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to delete label");
    }
  };

  if (loading) return <SettingsLoading className="h-28" />;

  return (
    <div className="space-y-4">
      {/* Create form */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span
            className="w-7 h-7 rounded-full shrink-0 border border-[var(--border)]"
            style={{ backgroundColor: newColor }}
          />
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New label name"
            maxLength={50}
            onKeyDown={(e) => { if (e.key === "Enter") handleCreate(); }}
            aria-label="New label name"
            className={inputClass}
          />
          <button
            type="button"
            aria-label="Add label"
            onClick={handleCreate}
            disabled={creating || !newName.trim()}
            className={primaryButton}
          >
            Add
          </button>
        </div>
        <ColorPatchGrid value={newColor} onChange={setNewColor} />
      </div>

      {/* Labels list */}
      {labels.length === 0 ? (
        <p className="text-sm text-[var(--muted-foreground)]">No labels yet.</p>
      ) : (
        <div className={listClass}>
          {labels.map((label) => (
            <div key={label.id}>
              {editingId === label.id ? (
                <div className="space-y-2 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-5 h-5 rounded-full shrink-0"
                      style={{ backgroundColor: editColor }}
                    />
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={50}
                      aria-label={`Rename ${label.name}`}
                      className={inputClass}
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleSaveEdit();
                        if (e.key === "Escape") setEditingId(null);
                      }}
                    />
                    <button
                      type="button"
                      aria-label="Save label"
                      onClick={handleSaveEdit}
                      className={rowAction}
                    >
                      <Check size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label="Cancel"
                      onClick={() => setEditingId(null)}
                      className={rowAction}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <ColorPatchGrid value={editColor} onChange={setEditColor} />
                </div>
              ) : (
                <div className="flex items-center gap-3 px-3 py-2">
                  <span
                    className="w-4 h-4 rounded-full shrink-0"
                    style={{ backgroundColor: label.color }}
                  />
                  <span className="min-w-0 flex-1 break-words text-sm">{label.name}</span>
                  <button
                    type="button"
                    aria-label={`Edit ${label.name}`}
                    title="Edit"
                    onClick={() => handleEdit(label)}
                    className={rowAction}
                  >
                    <Pencil size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${label.name}`}
                    title="Delete"
                    onClick={() => handleDelete(label)}
                    className={rowDelete}
                  >
                    <Trash2 size={14} aria-hidden />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
