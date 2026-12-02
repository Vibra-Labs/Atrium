"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { apiFetch } from "@/lib/api";
import { currencySymbol, formatCurrency, invoiceTotal } from "@/lib/format";
import { useCurrency } from "@/lib/app-config";
import { useConfirm } from "@/components/confirm-modal";
import { useToast } from "@/components/toast";
import { Pagination } from "@/components/pagination";
import { Plus, Trash2, Receipt, Download, Upload, Clock, FileText, ChevronDown, Eye } from "lucide-react";
import { formatBytes } from "@/lib/utils";
import { track } from "@/lib/track";
import { downloadFile, downloadCsv } from "@/lib/download";
import { GenerateFromTimeModal } from "./generate-from-time-modal";
import { PdfViewerModal } from "@/components/pdf-viewer-modal";

interface LineItem {
  id?: string;
  description: string;
  quantity: number;
  unitPrice: number;
}

interface InvoiceListItem {
  id: string;
  invoiceNumber: string;
  status: string;
  type: string;
  amount?: number | null;
  dueDate?: string | null;
  notes?: string | null;
  uploadedFileId?: string | null;
  uploadedFile?: { id: string; filename: string; sizeBytes: number } | null;
  lineItems: LineItem[];
  createdAt: string;
  paidAt?: string | null;
  paidAmount?: number | null;
  stripePaymentIntentId?: string | null;
  recurrence?: Recurrence | null;
  nextIssueAt?: string | null;
  autoSend?: boolean;
}

type Recurrence = "weekly" | "monthly" | "quarterly" | "yearly";

const REPEAT_OPTIONS: { value: Recurrence | ""; label: string }[] = [
  { value: "", label: "Does not repeat" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
  { value: "quarterly", label: "Every 3 months" },
  { value: "yearly", label: "Every year" },
];

const REPEAT_LABEL: Record<Recurrence, string> = {
  weekly: "Repeats weekly",
  monthly: "Repeats monthly",
  quarterly: "Repeats quarterly",
  yearly: "Repeats yearly",
};

const REPEAT_MONTHS: Record<Exclude<Recurrence, "weekly">, number> = { monthly: 1, quarterly: 3, yearly: 12 };

/** A local date as YYYY-MM-DD, the format a date input uses. */
function toDateInput(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Tomorrow: the earliest next invoice, since the one being created covers today. */
function tomorrowDateInput(): string {
  const d: Date = new Date();
  d.setDate(d.getDate() + 1);
  return toDateInput(d);
}

/** One period from today: the default day for the next invoice. */
function defaultNextInvoice(recurrence: Recurrence): string {
  const d: Date = new Date();
  if (recurrence === "weekly") {
    d.setDate(d.getDate() + 7);
  } else {
    const day: number = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + REPEAT_MONTHS[recurrence]);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }
  return toDateInput(d);
}

interface InvoiceStats {
  outstandingAmount: number;
  totalInvoices: number;
  paidAmount: number;
}

interface PaginatedResponse<T> {
  data: T[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

const statusColors: Record<string, { bg: string; text: string }> = {
  draft: { bg: "#e5e7eb", text: "#374151" },
  sent: { bg: "#dbeafe", text: "#1d4ed8" },
  paid: { bg: "#dcfce7", text: "#15803d" },
  overdue: { bg: "#fee2e2", text: "#b91c1c" },
};

// Today's date in the user's timezone as YYYY-MM-DD (toISOString would give the UTC date).
function localDateString(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function InvoicesSection({
  projectId,
  isArchived,
}: {
  projectId: string;
  isArchived: boolean;
}) {
  const confirm = useConfirm();
  const { success, error: showError } = useToast();
  const currency = useCurrency();
  const [invoices, setInvoices] = useState<InvoiceListItem[]>([]);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [paidDate, setPaidDate] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showGenerate, setShowGenerate] = useState<boolean>(false);
  const [viewing, setViewing] = useState<{ url: string; invoiceNumber: string } | null>(null);
  const [outstandingAmount, setOutstandingAmount] = useState(0);
  const [newMenuOpen, setNewMenuOpen] = useState<boolean>(false);
  const newMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!newMenuOpen) return;
    function onClick(e: MouseEvent): void {
      if (newMenuRef.current && !newMenuRef.current.contains(e.target as Node)) {
        setNewMenuOpen(false);
      }
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape") setNewMenuOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [newMenuOpen]);

  // Create form state
  const [newDueDate, setNewDueDate] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [newRecurrence, setNewRecurrence] = useState<Recurrence | "">("");
  const [newNextIssueOn, setNewNextIssueOn] = useState<string>("");
  // Only a date the user picked is sent; left alone, the server works it out from the workspace's date.
  const [newNextIssuePicked, setNewNextIssuePicked] = useState<boolean>(false);
  const [newAutoSend, setNewAutoSend] = useState<boolean>(false);
  const [newLineItems, setNewLineItems] = useState<LineItem[]>([
    { description: "", quantity: 1, unitPrice: 0 },
  ]);
  const [savingDraft, setSavingDraft] = useState(false);
  const [sending, setSending] = useState(false);

  // Upload state
  const [showUpload, setShowUpload] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadAmount, setUploadAmount] = useState("");
  const [uploadDueDate, setUploadDueDate] = useState("");
  const [uploadNotes, setUploadNotes] = useState("");
  const [uploadSavingDraft, setUploadSavingDraft] = useState(false);
  const [uploadSending, setUploadSending] = useState(false);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editItems, setEditItems] = useState<LineItem[]>([]);
  const [editNotes, setEditNotes] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [saving, setSaving] = useState(false);

  const loadInvoices = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("limit", "10");
      params.set("projectId", projectId);
      if (statusFilter) params.set("status", statusFilter);
      const [res, stats] = await Promise.all([
        apiFetch<PaginatedResponse<InvoiceListItem>>(`/invoices?${params.toString()}`),
        apiFetch<{ outstandingAmount: number }>(`/invoices/stats?projectId=${encodeURIComponent(projectId)}`),
      ]);
      setInvoices(res.data);
      setTotalPages(res.meta.totalPages);
      setOutstandingAmount(stats.outstandingAmount);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [projectId, page, statusFilter]);

  useEffect(() => {
    loadInvoices();
  }, [loadInvoices]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter]);

  const hasCreateDirtyState = () =>
    newDueDate !== "" ||
    newNotes !== "" ||
    newRecurrence !== "" ||
    newLineItems.some((li) => li.description.trim() || li.unitPrice > 0);

  const hasUploadDirtyState = () =>
    uploadFile !== null || uploadAmount !== "" || uploadDueDate !== "" || uploadNotes !== "";

  const handleCloseCreate = async () => {
    if (hasCreateDirtyState()) {
      const ok = await confirm({
        title: "Discard changes?",
        message: "You have unsaved changes. Closing will discard them.",
        confirmLabel: "Discard",
        variant: "danger",
      });
      if (!ok) return;
    }
    setShowCreate(false);
    setNewDueDate("");
    setNewNotes("");
    setNewRecurrence("");
    setNewNextIssueOn("");
    setNewNextIssuePicked(false);
    setNewAutoSend(false);
    setNewLineItems([{ description: "", quantity: 1, unitPrice: 0 }]);
  };

  const handleCloseUpload = async () => {
    if (hasUploadDirtyState()) {
      const ok = await confirm({
        title: "Discard changes?",
        message: "You have unsaved changes. Closing will discard them.",
        confirmLabel: "Discard",
        variant: "danger",
      });
      if (!ok) return;
    }
    setShowUpload(false);
    setUploadFile(null);
    setUploadAmount("");
    setUploadDueDate("");
    setUploadNotes("");
  };

  // Create handlers
  const updateNewLineItem = (index: number, field: keyof LineItem, value: string | number) => {
    setNewLineItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [field]: value } : item)),
    );
  };

  const handleCreate = async (sendImmediately = false) => {
    if (sendImmediately) setSending(true);
    else setSavingDraft(true);
    try {
      const invoice = await apiFetch<{ id: string }>("/invoices", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          dueDate: newDueDate || undefined,
          notes: newNotes || undefined,
          recurrence: newRecurrence || undefined,
          // Left at the default, the server picks the day from the workspace's date and keeps
          // today's day of the month, so a schedule started on the 31st stays at month-end.
          nextIssueOn: newRecurrence && newNextIssuePicked && newNextIssueOn ? newNextIssueOn : undefined,
          autoSend: newRecurrence ? newAutoSend : undefined,
          lineItems: newLineItems.filter((li) => li.description.trim()),
        }),
      });
      let sent = false;
      if (sendImmediately) {
        try {
          await apiFetch(`/invoices/${invoice.id}`, {
            method: "PUT",
            body: JSON.stringify({ status: "sent" }),
          });
          sent = true;
        } catch {
          showError("Invoice was saved as a draft but could not be sent. You can send it from the invoice list.");
        }
      }
      track("invoice_created", { amount: newTotal });
      setShowCreate(false);
      setNewDueDate("");
      setNewNotes("");
      setNewRecurrence("");
      setNewNextIssueOn("");
      setNewNextIssuePicked(false);
    setNewNextIssuePicked(false);
      setNewAutoSend(false);
      setNewLineItems([{ description: "", quantity: 1, unitPrice: 0 }]);
      loadInvoices();
      if (!sendImmediately || sent) {
        success(sent ? "Invoice sent to client" : "Invoice saved as draft");
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to create invoice");
    } finally {
      setSending(false);
      setSavingDraft(false);
    }
  };

  const handleUploadInvoice = async (sendImmediately = false) => {
    if (!uploadFile) return;
    if (sendImmediately) setUploadSending(true);
    else setUploadSavingDraft(true);
    try {
      const formData = new FormData();
      formData.append("file", uploadFile);
      formData.append("projectId", projectId);
      formData.append("amount", String(Math.round(parseFloat(uploadAmount || "0") * 100)));
      if (uploadDueDate) formData.append("dueDate", uploadDueDate);
      if (uploadNotes) formData.append("notes", uploadNotes);

      const invoice = await apiFetch<{ id: string }>("/invoices/upload", {
        method: "POST",
        body: formData,
      });
      let sent = false;
      if (sendImmediately) {
        try {
          await apiFetch(`/invoices/${invoice.id}`, {
            method: "PUT",
            body: JSON.stringify({ status: "sent" }),
          });
          sent = true;
        } catch {
          showError("Invoice was saved as a draft but could not be sent. You can send it from the invoice list.");
        }
      }
      track("invoice_uploaded");
      setShowUpload(false);
      setUploadFile(null);
      setUploadAmount("");
      setUploadDueDate("");
      setUploadNotes("");
      loadInvoices();
      if (!sendImmediately || sent) {
        success(sent ? "Invoice sent to client" : "Invoice saved as draft");
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to upload invoice");
    } finally {
      setUploadSending(false);
      setUploadSavingDraft(false);
    }
  };

  const handleDownloadFile = async (fileId: string, filename: string) => {
    try {
      await downloadFile(fileId, filename);
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to download file");
    }
  };

  // Status transition
  const handleStatusChange = async (invoiceId: string, newStatus: string, paidAt?: string) => {
    try {
      await apiFetch(`/invoices/${invoiceId}`, {
        method: "PUT",
        body: JSON.stringify({ status: newStatus, ...(paidAt ? { paidAt } : {}) }),
      });
      setPayingId(null);
      loadInvoices();
      success(`Invoice marked as ${newStatus}`);
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to update status");
    }
  };

  const handleStopRepeating = async (invoiceId: string): Promise<void> => {
    try {
      await apiFetch(`/invoices/${invoiceId}`, { method: "PUT", body: JSON.stringify({ recurrence: null }) });
      void loadInvoices();
      success("Invoice will no longer repeat");
    } catch (err) {
      console.error("Failed to stop repeating invoice", err);
      showError(err instanceof Error ? err.message : "Failed to stop repeating");
    }
  };

  const handleSetAutoSend = async (invoiceId: string, autoSend: boolean): Promise<void> => {
    try {
      await apiFetch(`/invoices/${invoiceId}`, { method: "PUT", body: JSON.stringify({ autoSend }) });
      void loadInvoices();
      success(autoSend ? "Future invoices will be sent automatically" : "Future invoices will wait for you as drafts");
    } catch (err) {
      console.error("Failed to change automatic sending", err);
      showError(err instanceof Error ? err.message : "Failed to change automatic sending");
    }
  };

  // Edit handlers
  const startEditing = (inv: InvoiceListItem) => {
    setEditingId(inv.id);
    setEditItems(
      inv.lineItems.map((li) => ({
        id: li.id,
        description: li.description,
        quantity: li.quantity,
        unitPrice: li.unitPrice,
      })),
    );
    setEditNotes(inv.notes || "");
    setEditDueDate(inv.dueDate ? inv.dueDate.split("T")[0] : "");
  };

  const handleSaveEdit = async (invoiceId: string) => {
    setSaving(true);
    try {
      await apiFetch(`/invoices/${invoiceId}`, {
        method: "PUT",
        body: JSON.stringify({
          dueDate: editDueDate || null,
          notes: editNotes,
          lineItems: editItems.filter((li) => li.description.trim()),
        }),
      });
      setEditingId(null);
      loadInvoices();
      success("Invoice updated");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to update invoice");
    } finally {
      setSaving(false);
    }
  };

  const updateEditItem = (index: number, field: keyof LineItem, value: string | number) => {
    setEditItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [field]: value } : item)),
    );
  };

  // Delete
  const handleDelete = async (invoiceId: string) => {
    const ok = await confirm({
      title: "Delete Invoice",
      message: "Delete this invoice? This cannot be undone.",
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/invoices/${invoiceId}`, { method: "DELETE" });
      loadInvoices();
      success("Invoice deleted");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to delete invoice");
    }
  };

  const handleDownloadPdf = async (invoiceId: string, invoiceNumber: string) => {
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || ""}/api/invoices/${invoiceId}/pdf`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${invoiceNumber}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to download PDF");
    }
  };

  const handleViewPdf = async (invoiceId: string, invoiceNumber: string) => {
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || ""}/api/invoices/${invoiceId}/pdf`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Could not load PDF");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setViewing({ url, invoiceNumber });
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to open invoice");
    }
  };

  const closeViewer = useCallback(() => {
    setViewing((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  const newTotal = newLineItems.reduce(
    (sum, item) => sum + item.quantity * item.unitPrice,
    0,
  );

  const isCreateSubmitting = savingDraft || sending;
  const isUploadSubmitting = uploadSavingDraft || uploadSending;

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-medium flex items-center gap-2">
          <Receipt size={14} />
          Invoices
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {invoices.length > 0 && (
            <button
              onClick={() => downloadCsv("/invoices/export")}
              className="flex items-center gap-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
              title="Export invoices as CSV"
            >
              <Download size={13} />
              Export
            </button>
          )}
          {!isArchived && (
            <div ref={newMenuRef} className="relative">
              <button
                onClick={() => setNewMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={newMenuOpen}
                className="flex items-center gap-2 px-3 py-1.5 bg-[var(--primary)] text-white rounded-lg text-sm hover:opacity-90"
              >
                <Plus size={14} />
                New Invoice
                <ChevronDown size={14} className="opacity-80" />
              </button>
              {newMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full mt-1.5 w-64 rounded-lg border border-[var(--border)] bg-[var(--background)] shadow-lg z-30 p-1"
                >
                  <button
                    role="menuitem"
                    onClick={() => { setNewMenuOpen(false); setShowCreate(true); }}
                    className="w-full flex items-start gap-3 px-3 py-2 rounded-md text-left hover:bg-[var(--muted)] transition-colors"
                  >
                    <FileText size={15} className="mt-0.5 text-[var(--muted-foreground)] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium">Create new</div>
                      <div className="text-xs text-[var(--muted-foreground)]">Build line items by hand</div>
                    </div>
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => { setNewMenuOpen(false); setShowGenerate(true); }}
                    className="w-full flex items-start gap-3 px-3 py-2 rounded-md text-left hover:bg-[var(--muted)] transition-colors"
                  >
                    <Clock size={15} className="mt-0.5 text-[var(--muted-foreground)] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium">Generate from time</div>
                      <div className="text-xs text-[var(--muted-foreground)]">Roll up un-invoiced billable hours</div>
                    </div>
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => { setNewMenuOpen(false); setShowUpload(true); }}
                    className="w-full flex items-start gap-3 px-3 py-2 rounded-md text-left hover:bg-[var(--muted)] transition-colors"
                  >
                    <Upload size={15} className="mt-0.5 text-[var(--muted-foreground)] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium">Upload PDF</div>
                      <div className="text-xs text-[var(--muted-foreground)]">Attach an existing invoice file</div>
                    </div>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Stats line */}
      {invoices.length > 0 && (
        <p className="text-xs text-[var(--muted-foreground)] mb-3">
          {invoices.length} invoice{invoices.length !== 1 ? "s" : ""}
          {outstandingAmount > 0 && ` \u2014 ${formatCurrency(outstandingAmount, currency)} outstanding`}
        </p>
      )}

      {/* Status filter */}
      <div className="mb-3">
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
        >
          <option value="">All Statuses</option>
          <option value="draft">Draft</option>
          <option value="sent">Sent</option>
          <option value="paid">Paid</option>
          <option value="overdue">Overdue</option>
        </select>
      </div>

      {/* Generate from time modal */}
      {showGenerate && (
        <GenerateFromTimeModal
          projectId={projectId}
          onClose={() => setShowGenerate(false)}
          onCreated={() => {
            loadInvoices();
          }}
        />
      )}

      {viewing && (
        <PdfViewerModal
          url={viewing.url}
          title={viewing.invoiceNumber}
          onClose={closeViewer}
        />
      )}

      {/* Create modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onClick={(e) => {
            if (e.target === e.currentTarget) handleCloseCreate();
          }}
        >
          <div className="bg-[var(--background)] rounded-xl shadow-lg w-full max-w-2xl mx-4 p-6 space-y-4 max-h-[80vh] overflow-y-auto">
            <h3 className="text-lg font-semibold">New Invoice</h3>

            <div>
              <label className="text-sm text-[var(--muted-foreground)]">Due Date</label>
              <input
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                className="w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
              />
            </div>

            <div>
              <label htmlFor="new-invoice-repeat" className="text-sm text-[var(--muted-foreground)]">
                Repeat
              </label>
              <select
                id="new-invoice-repeat"
                value={newRecurrence}
                onChange={(e) => {
                  const value: Recurrence | "" = e.target.value as Recurrence | "";
                  setNewRecurrence(value);
                  setNewNextIssueOn(value ? defaultNextInvoice(value) : "");
                  setNewNextIssuePicked(false);
                }}
                className="w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
              >
                {REPEAT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {newRecurrence && (
                <div className="mt-2 space-y-2">
                  <div>
                    <label htmlFor="new-invoice-next-on" className="text-sm text-[var(--muted-foreground)]">
                      Next invoice on
                    </label>
                    <input
                      id="new-invoice-next-on"
                      type="date"
                      min={tomorrowDateInput()}
                      value={newNextIssueOn}
                      onChange={(e) => {
                        setNewNextIssueOn(e.target.value);
                        setNewNextIssuePicked(true);
                      }}
                      className="w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={newAutoSend}
                      onChange={(e) => setNewAutoSend(e.target.checked)}
                    />
                    Send automatically
                  </label>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    {newAutoSend
                      ? "This invoice covers this period. After that, each period a new invoice with the same items is sent to this project's clients."
                      : "This invoice covers this period. After that, each period a new draft invoice with the same items is created, and you're told it's ready to review and send."}
                  </p>
                </div>
              )}
            </div>

            <div>
              <label className="text-sm text-[var(--muted-foreground)] mb-2 block">Line Items</label>
              <div className="space-y-2">
                {newLineItems.map((item, index) => (
                  <div key={index} className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={item.description}
                        onChange={(e) => updateNewLineItem(index, "description", e.target.value)}
                        placeholder="Description"
                        className="flex-1 min-w-0 px-3 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                      />
                      {newLineItems.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setNewLineItems((prev) => prev.filter((_, i) => i !== index))}
                          className="p-1.5 text-[var(--muted-foreground)] hover:text-red-500 shrink-0"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={item.quantity}
                        onChange={(e) => updateNewLineItem(index, "quantity", parseInt(e.target.value) || 0)}
                        min={1}
                        placeholder="Qty"
                        className="w-16 px-2 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                      />
                      <div className="relative flex-1 min-w-0">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[var(--muted-foreground)]">{currencySymbol(currency)}</span>
                        <input
                          type="number"
                          value={item.unitPrice / 100 || ""}
                          onChange={(e) =>
                            updateNewLineItem(index, "unitPrice", Math.round(parseFloat(e.target.value || "0") * 100))
                          }
                          step="0.01"
                          min={0}
                          placeholder="0.00"
                          className="w-full pl-7 pr-3 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                        />
                      </div>
                      <span className="text-sm font-medium shrink-0">
                        {formatCurrency(item.quantity * item.unitPrice, currency)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setNewLineItems((prev) => [...prev, { description: "", quantity: 1, unitPrice: 0 }])}
                className="mt-2 flex items-center gap-1.5 text-sm text-[var(--primary)] hover:underline"
              >
                <Plus size={14} />
                Add Line Item
              </button>
            </div>

            <div className="flex justify-end">
              <div className="text-right">
                <span className="text-sm text-[var(--muted-foreground)]">Total</span>
                <p className="text-xl font-bold">{formatCurrency(newTotal, currency)}</p>
              </div>
            </div>

            <div>
              <label className="text-sm text-[var(--muted-foreground)]">Notes</label>
              <textarea
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                rows={2}
                placeholder="Additional notes..."
                className="w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm resize-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleCloseCreate}
                disabled={isCreateSubmitting}
                className="px-4 py-1.5 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)] disabled:opacity-50"
              >
                Cancel
              </button>
              <div className="flex-1" />
              <button
                onClick={() => handleCreate(false)}
                disabled={isCreateSubmitting || newLineItems.every((li) => !li.description.trim())}
                className="px-4 py-1.5 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)] disabled:opacity-50"
              >
                {savingDraft ? "Saving..." : "Save as Draft"}
              </button>
              <button
                onClick={() => handleCreate(true)}
                disabled={isCreateSubmitting || newLineItems.every((li) => !li.description.trim())}
                className="px-4 py-1.5 bg-[var(--primary)] text-white rounded-lg text-sm hover:opacity-90 disabled:opacity-50"
              >
                {sending ? "Sending..." : "Send to Client"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Upload modal */}
      {showUpload && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onClick={(e) => {
            if (e.target === e.currentTarget) handleCloseUpload();
          }}
        >
          <div className="bg-[var(--background)] rounded-xl shadow-lg w-full max-w-md mx-4 p-6 space-y-4">
            <h3 className="text-lg font-semibold">Upload Invoice</h3>

            <div>
              <label className="text-sm text-[var(--muted-foreground)]">Invoice File</label>
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                className="w-full mt-1 text-sm"
              />
            </div>

            <div>
              <label className="text-sm text-[var(--muted-foreground)]">Amount</label>
              <div className="relative mt-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[var(--muted-foreground)]">{currencySymbol(currency)}</span>
                <input
                  type="number"
                  value={uploadAmount}
                  onChange={(e) => setUploadAmount(e.target.value)}
                  step="0.01"
                  min={0}
                  placeholder="0.00"
                  className="w-full pl-7 pr-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                />
              </div>
            </div>

            <div>
              <label className="text-sm text-[var(--muted-foreground)]">Due Date</label>
              <input
                type="date"
                value={uploadDueDate}
                onChange={(e) => setUploadDueDate(e.target.value)}
                className="w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
              />
            </div>

            <div>
              <label className="text-sm text-[var(--muted-foreground)]">Notes</label>
              <textarea
                value={uploadNotes}
                onChange={(e) => setUploadNotes(e.target.value)}
                rows={2}
                placeholder="Additional notes..."
                className="w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm resize-none"
              />
            </div>

            {!uploadFile && (
              <p className="text-xs text-[var(--muted-foreground)]">Select a file to continue</p>
            )}

            <div className="flex items-center gap-2">
              <button
                onClick={handleCloseUpload}
                disabled={isUploadSubmitting}
                className="px-4 py-1.5 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)] disabled:opacity-50"
              >
                Cancel
              </button>
              <div className="flex-1" />
              <button
                onClick={() => handleUploadInvoice(false)}
                disabled={isUploadSubmitting || !uploadFile}
                className="px-4 py-1.5 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)] disabled:opacity-50"
              >
                {uploadSavingDraft ? "Saving..." : "Save as Draft"}
              </button>
              <button
                onClick={() => handleUploadInvoice(true)}
                disabled={isUploadSubmitting || !uploadFile}
                className="px-4 py-1.5 bg-[var(--primary)] text-white rounded-lg text-sm hover:opacity-90 disabled:opacity-50"
              >
                {uploadSending ? "Sending..." : "Send to Client"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Invoice list */}
      {loading ? (
        <div className="space-y-2">
          {[1, 2].map((i) => (
            <div key={i} className="h-16 bg-[var(--muted)] rounded-lg animate-pulse" />
          ))}
        </div>
      ) : invoices.length > 0 ? (
        <div className="space-y-2">
          {invoices.map((inv) => {
            const colors = statusColors[inv.status] || statusColors.draft;
            const isUploaded = inv.type === "uploaded";
            const total = invoiceTotal(inv);
            const isExpanded = expandedId === inv.id;
            const isDraft = inv.status === "draft";
            const isEditing = editingId === inv.id;

            return (
              <div key={inv.id} className="border border-[var(--border)] rounded-lg">
                {/* Row header */}
                <button
                  onClick={() => setExpandedId(isExpanded ? null : inv.id)}
                  className="flex items-start justify-between w-full p-3 text-left hover:bg-[var(--muted)] transition-colors rounded-lg gap-2"
                >
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-sm font-medium">{inv.invoiceNumber}</span>
                    {inv.recurrence && (
                      <span className="text-xs text-[var(--primary)]">
                        {REPEAT_LABEL[inv.recurrence]}
                        {inv.nextIssueAt && ` · next ${new Date(inv.nextIssueAt).toLocaleDateString()}`}
                        {inv.autoSend && " · sends automatically"}
                      </span>
                    )}
                    {inv.dueDate && (
                      <span className="text-xs text-[var(--muted-foreground)]">
                        Due {new Date(inv.dueDate).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-medium">{formatCurrency(total, currency)}</span>
                    <span
                      className="text-xs px-2 py-1 rounded-full font-medium capitalize"
                      style={{ backgroundColor: colors.bg, color: colors.text }}
                    >
                      {inv.status}
                    </span>
                  </div>
                </button>

                {/* Expanded detail */}
                {isExpanded && (
                  <div className="px-3 pb-3 space-y-3 border-t border-[var(--border)]">
                    {/* Actions bar */}
                    <div className="flex flex-wrap items-center gap-2 pt-3">
                      {isDraft && !isArchived && (
                        <button
                          onClick={() => handleStatusChange(inv.id, "sent")}
                          className="px-3 py-1 bg-blue-600 text-white rounded-lg text-xs hover:opacity-90"
                        >
                          Mark as Sent
                        </button>
                      )}
                      {(inv.status === "sent" || inv.status === "overdue") && !isArchived && !inv.stripePaymentIntentId && (
                        payingId === inv.id ? (
                          <span className="flex items-center gap-2">
                            <input
                              type="date"
                              aria-label="Paid date"
                              value={paidDate}
                              max={localDateString()}
                              onChange={(e) => setPaidDate(e.target.value)}
                              className="px-2 py-1 border border-[var(--border)] rounded-lg text-xs bg-[var(--background)]"
                            />
                            <button
                              onClick={() => handleStatusChange(inv.id, "paid", paidDate)}
                              disabled={!paidDate}
                              className="px-3 py-1 bg-green-600 text-white rounded-lg text-xs hover:opacity-90 disabled:opacity-50"
                            >
                              Confirm
                            </button>
                            <button
                              onClick={() => setPayingId(null)}
                              className="text-xs text-[var(--muted-foreground)] hover:underline"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            onClick={() => {
                              setPaidDate(localDateString());
                              setPayingId(inv.id);
                            }}
                            className="px-3 py-1 bg-green-600 text-white rounded-lg text-xs hover:opacity-90"
                          >
                            Mark as Paid
                          </button>
                        )
                      )}
                      <button
                        onClick={() => handleViewPdf(inv.id, inv.invoiceNumber)}
                        className="flex items-center gap-1 text-xs text-[var(--primary)] hover:underline"
                      >
                        <Eye size={12} />
                        View
                      </button>
                      <button
                        onClick={() => handleDownloadPdf(inv.id, inv.invoiceNumber)}
                        className="flex items-center gap-1 text-xs text-[var(--primary)] hover:underline"
                      >
                        <Download size={12} />
                        PDF
                      </button>
                      {inv.recurrence && !isArchived && (
                        <button
                          onClick={() => void handleStopRepeating(inv.id)}
                          className="text-xs text-[var(--primary)] hover:underline"
                        >
                          Stop repeating
                        </button>
                      )}
                      {inv.recurrence && !isArchived && (
                        <button
                          onClick={() => void handleSetAutoSend(inv.id, !inv.autoSend)}
                          className="text-xs text-[var(--primary)] hover:underline"
                        >
                          {inv.autoSend ? "Stop sending automatically" : "Send automatically"}
                        </button>
                      )}
                      {isDraft && !isArchived && !isEditing && (
                        <button
                          onClick={() => startEditing(inv)}
                          className="text-xs text-[var(--primary)] hover:underline"
                        >
                          Edit
                        </button>
                      )}
                      {!isArchived && inv.status !== "paid" && !inv.stripePaymentIntentId && (
                        <button
                          onClick={() => handleDelete(inv.id)}
                          className="ml-auto flex items-center gap-1 text-xs text-red-500 hover:underline"
                        >
                          <Trash2 size={12} />
                          Delete
                        </button>
                      )}
                    </div>

                    {/* Edit mode */}
                    {isEditing && isDraft ? (
                      <div className="space-y-3">
                        <div>
                          <label className="text-xs text-[var(--muted-foreground)]">Due Date</label>
                          <input
                            type="date"
                            value={editDueDate}
                            onChange={(e) => setEditDueDate(e.target.value)}
                            className="w-full mt-1 px-3 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                          />
                        </div>
                        <div className="space-y-2">
                          {editItems.map((item, index) => (
                            <div key={index} className="space-y-1.5">
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={item.description}
                                  onChange={(e) => updateEditItem(index, "description", e.target.value)}
                                  placeholder="Description"
                                  className="flex-1 min-w-0 px-3 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                                />
                                {editItems.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => setEditItems((prev) => prev.filter((_, i) => i !== index))}
                                    className="p-1.5 text-[var(--muted-foreground)] hover:text-red-500 shrink-0"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <input
                                  type="number"
                                  value={item.quantity}
                                  onChange={(e) => updateEditItem(index, "quantity", parseInt(e.target.value) || 0)}
                                  min={1}
                                  placeholder="Qty"
                                  className="w-16 px-2 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                                />
                                <div className="relative flex-1 min-w-0">
                                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[var(--muted-foreground)]">{currencySymbol(currency)}</span>
                                  <input
                                    type="number"
                                    value={item.unitPrice / 100 || ""}
                                    onChange={(e) =>
                                      updateEditItem(index, "unitPrice", Math.round(parseFloat(e.target.value || "0") * 100))
                                    }
                                    step="0.01"
                                    min={0}
                                    placeholder="0.00"
                                    className="w-full pl-7 pr-3 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                                  />
                                </div>
                                <span className="text-sm font-medium shrink-0">
                                  {formatCurrency(item.quantity * item.unitPrice, currency)}
                                </span>
                              </div>
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() => setEditItems((prev) => [...prev, { description: "", quantity: 1, unitPrice: 0 }])}
                            className="flex items-center gap-1.5 text-xs text-[var(--primary)] hover:underline"
                          >
                            <Plus size={12} />
                            Add Line Item
                          </button>
                        </div>
                        <div>
                          <label className="text-xs text-[var(--muted-foreground)]">Notes</label>
                          <textarea
                            value={editNotes}
                            onChange={(e) => setEditNotes(e.target.value)}
                            rows={2}
                            className="w-full mt-1 px-3 py-1.5 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm resize-none"
                          />
                        </div>
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleSaveEdit(inv.id)}
                            disabled={saving}
                            className="px-3 py-1 bg-[var(--primary)] text-white rounded-lg text-xs hover:opacity-90 disabled:opacity-50"
                          >
                            {saving ? "Saving..." : "Save"}
                          </button>
                          <button
                            onClick={() => setEditingId(null)}
                            className="px-3 py-1 border border-[var(--border)] rounded-lg text-xs hover:bg-[var(--muted)]"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {isUploaded && inv.uploadedFile ? (
                          <div className="border border-[var(--border)] rounded-lg p-4 space-y-2">
                            <p className="text-xs font-medium text-[var(--muted-foreground)]">Uploaded Invoice</p>
                            <div className="flex items-center justify-between">
                              <div>
                                <p className="text-sm font-medium">{inv.uploadedFile.filename}</p>
                                <p className="text-xs text-[var(--muted-foreground)]">
                                  {formatBytes(inv.uploadedFile.sizeBytes)}
                                </p>
                              </div>
                              <button
                                onClick={() => handleDownloadFile(inv.uploadedFile!.id, inv.uploadedFile!.filename)}
                                className="flex items-center gap-1.5 text-sm text-[var(--primary)] hover:underline"
                              >
                                <Download size={14} />
                                Download
                              </button>
                            </div>
                            <div className="pt-2 border-t border-[var(--border)]">
                              <span className="text-sm text-[var(--muted-foreground)]">Amount</span>
                              <p className="text-xl font-bold">{formatCurrency(total, currency)}</p>
                            </div>
                          </div>
                        ) : (
                          <div className="border border-[var(--border)] rounded-lg overflow-x-auto">
                            <table className="w-full text-sm min-w-[320px]">
                              <thead>
                                <tr className="bg-[var(--muted)]">
                                  <th className="text-left px-3 py-2 font-medium">Description</th>
                                  <th className="text-right px-3 py-2 font-medium">Qty</th>
                                  <th className="text-right px-3 py-2 font-medium">Price</th>
                                  <th className="text-right px-3 py-2 font-medium">Total</th>
                                </tr>
                              </thead>
                              <tbody>
                                {inv.lineItems.map((li, idx) => (
                                  <tr key={li.id || idx} className="border-t border-[var(--border)]">
                                    <td className="px-3 py-2">{li.description}</td>
                                    <td className="px-3 py-2 text-right">{li.quantity}</td>
                                    <td className="px-3 py-2 text-right">{formatCurrency(li.unitPrice, currency)}</td>
                                    <td className="px-3 py-2 text-right font-medium">
                                      {formatCurrency(li.quantity * li.unitPrice, currency)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                              <tfoot>
                                <tr className="border-t border-[var(--border)] bg-[var(--muted)]">
                                  <td colSpan={3} className="px-3 py-2 text-right font-medium">Total</td>
                                  <td className="px-3 py-2 text-right font-bold">{formatCurrency(total, currency)}</td>
                                </tr>
                              </tfoot>
                            </table>
                          </div>
                        )}

                        {inv.notes && (
                          <div>
                            <p className="text-xs font-medium mb-1">Notes</p>
                            <p className="text-sm text-[var(--muted-foreground)] whitespace-pre-wrap">
                              {inv.notes}
                            </p>
                          </div>
                        )}

                        {/* Payment details for paid invoices */}
                        {inv.status === "paid" && inv.paidAt && (
                          <div className="flex items-center gap-3 p-2 bg-green-50 border border-green-200 rounded-lg text-xs">
                            <span className="text-green-700 font-medium">
                              {inv.stripePaymentIntentId ? "Paid via Stripe" : "Marked as paid"}
                            </span>
                            <span className="text-green-600">
                              {new Date(inv.paidAt).toLocaleDateString()}
                            </span>
                            {inv.paidAmount != null && inv.paidAmount !== total && (
                              <span className="text-green-600">
                                Received: {formatCurrency(inv.paidAmount, currency)}
                              </span>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-6">
          <Receipt size={32} className="mx-auto text-[var(--muted-foreground)] mb-2" />
          <p className="text-sm text-[var(--muted-foreground)]">
            No invoices yet.
          </p>
        </div>
      )}

      <div className="mt-3">
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </div>
    </div>
  );
}
