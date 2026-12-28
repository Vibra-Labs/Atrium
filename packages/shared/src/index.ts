/** How many reminders a client gets about one version of a document before they stop. */
export const MAX_DOCUMENT_REMINDERS = 5;

/** How Atrium secures the connection to an SMTP server. */
export const SMTP_SECURITY = {
  TLS: "tls",
  STARTTLS: "starttls",
  NONE: "none",
} as const;

export type SmtpSecurity = (typeof SMTP_SECURITY)[keyof typeof SMTP_SECURITY];

export const SMTP_SECURITY_VALUES: SmtpSecurity[] = Object.values(SMTP_SECURITY);

/** The port each mode normally uses; shown when no port is set. */
export const SMTP_DEFAULT_PORTS: Record<SmtpSecurity, number> = {
  tls: 465,
  starttls: 587,
  none: 25,
};

/** The only ports a workspace's SMTP server may use: the standard mail submission and relay ports. */
export const SMTP_ALLOWED_PORTS: number[] = [25, 465, 587, 2525];

export const SMTP_PORT_MESSAGE: string = "SMTP port must be one of 25, 465, 587 or 2525";

export const PROJECT_STATUSES = {
  NOT_STARTED: "not_started",
  IN_PROGRESS: "in_progress",
  IN_REVIEW: "in_review",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
} as const;

export type ProjectStatusValue =
  (typeof PROJECT_STATUSES)[keyof typeof PROJECT_STATUSES];

/** The statuses every workspace has. They can be renamed, recolored and reordered, but not deleted: the app relies on them. */
export const BUILT_IN_STATUS_SLUGS: readonly string[] = Object.values(PROJECT_STATUSES);
export const MAX_PROJECT_STATUSES = 15;

export const DEFAULT_STATUSES = [
  { name: "Not Started", slug: "not_started", order: 0, color: "#6b7280" },
  { name: "In Progress", slug: "in_progress", order: 1, color: "#3b82f6" },
  { name: "In Review", slug: "in_review", order: 2, color: "#f59e0b" },
  { name: "Completed", slug: "completed", order: 3, color: "#10b981" },
  { name: "Cancelled", slug: "cancelled", order: 4, color: "#ef4444" },
];

export const DEFAULT_BRANDING = {
  primaryColor: "#006b68",
};

export const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50MB

export const ROLES = {
  OWNER: "owner",
  ADMIN: "admin",
  MEMBER: "member",
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

export const DELETED_USER_SENTINEL = "deleted";

export const TASK_STATUSES = {
  OPEN: "open",
  IN_PROGRESS: "in_progress",
  DONE: "done",
  CANCELLED: "cancelled",
} as const;

export type TaskStatusValue =
  (typeof TASK_STATUSES)[keyof typeof TASK_STATUSES];

export const TASK_STATUS_VALUES = Object.values(TASK_STATUSES);

export const TASK_TYPES = {
  CHECKBOX: "checkbox",
  DECISION: "decision",
} as const;

export type TaskTypeValue = (typeof TASK_TYPES)[keyof typeof TASK_TYPES];

export const DEFAULT_LABEL_COLOR = "#6b7280";

export const DEFAULT_LEAD_SOURCES: string[] = ["Referral", "Website", "Event", "Social"];

export const CONTACT_STATUSES = ["lead", "client", "past_client"] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export const CONTACT_RATINGS = ["hot", "warm", "cold"] as const;
export type ContactRating = (typeof CONTACT_RATINGS)[number];

// Potential contracts: projects that aren't signed yet.
// Each workspace has its own pipelines, each with its own editable stages.
/** Every workspace starts with this one pipeline; owners add more if they want them. */
export const DEFAULT_PURSUIT_PIPELINES: string[] = ["Sales"];
export const MAX_PURSUIT_PIPELINES = 10;
/** A stage slug from the workspace's PursuitStage table. */
export type PursuitStage = string;
/** Seeded into every new pipeline. */
export const DEFAULT_PURSUIT_STAGES: { slug: string; name: string }[] = [
  { slug: "found", name: "Lead" },
  { slug: "proposal_sent", name: "Proposal sent" },
  { slug: "waiting", name: "Waiting on decision" },
];
export const MAX_PURSUIT_STAGES = 10;

interface PipelineLike {
  id: string;
  stages: readonly { slug: string; name: string }[];
}

/** A contract's pipeline; null (not assigned yet) or unknown means the first one. */
export function pipelineFor<T extends PipelineLike>(pipelines: readonly T[] | null, pipelineId: string | null): T | null {
  return pipelines?.find((p) => p.id === pipelineId) ?? pipelines?.[0] ?? null;
}

/** A stage's name for a contract, by its pipeline and slug; the slug when the stage is unknown. */
export function stageLabel(pipelines: readonly PipelineLike[] | null, pipelineId: string | null, slug: string): string {
  return pipelineFor(pipelines, pipelineId)?.stages.find((s) => s.slug === slug)?.name ?? slug;
}

export const PURSUIT_OUTCOMES = ["open", "won", "lost"] as const;
export type PursuitOutcome = (typeof PURSUIT_OUTCOMES)[number];

// A type alias (not an interface) so it is assignable to Prisma's Json input.
export type ContactPhone = {
  label: string;
  number: string;
};

export const FOLLOW_UP_REPEAT_DAYS: readonly number[] = [14, 30, 90, 180, 365];
export const FOLLOW_UP_SNOOZE_DAYS: readonly number[] = [1, 3, 7];

export const CALENDAR_EVENT_TYPES = [
  "task",
  "project_start",
  "project_end",
  "invoice_due",
] as const;

export type CalendarEventType = (typeof CALENDAR_EVENT_TYPES)[number];

export type CalendarEvent =
  | {
      type: "task";
      id: string;
      date: string;
      title: string;
      status: string;
      projectId: string;
      projectName: string;
      assigneeId: string | null;
      assigneeName: string | null;
    }
  | {
      type: "project_start" | "project_end";
      id: string;
      date: string;
      title: string;
      projectId: string;
      projectName: string;
    }
  | {
      type: "invoice_due";
      id: string;
      date: string;
      title: string;
      status: string;
      projectId: string | null;
      projectName: string | null;
      amountCents: number;
    };

export interface OwnedOrg {
  id: string;
  name: string;
  isSoleOwner: boolean;
  memberCount: number;
}

export interface DeletionInfo {
  ownedOrganizations: OwnedOrg[];
}

/** Features reserved for paid plans on hosted Atrium. Self-hosted installs (billing off) get all of them. */
export const PLAN_FEATURES = [
  "custom_domain",
  "e_signatures",
  "integrations",
  "online_payments",
  "white_label",
] as const;

export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const PLAN_FEATURE_LABELS: Record<PlanFeature, string> = {
  custom_domain: "Custom domains",
  e_signatures: "E-signatures",
  integrations: "Integrations",
  online_payments: "Online invoice payments",
  white_label: "White-label portals",
};

// ─── Integrations ───

export const INTEGRATION_TYPES = ["slack", "discord", "webhook"] as const;
export type IntegrationType = (typeof INTEGRATION_TYPES)[number];

/** Events a destination can subscribe to, grouped for the settings picker. */
export const INTEGRATION_EVENT_GROUPS = [
  {
    label: "Projects",
    events: [
      { id: "project.update_posted", label: "Update posted" },
      { id: "comment.created", label: "Comment added" },
    ],
  },
  {
    label: "Tasks",
    events: [
      { id: "task.created", label: "Task created" },
      { id: "task.status_changed", label: "Task status changed" },
      { id: "task.assigned", label: "Task assigned" },
      { id: "client_request.created", label: "Client request submitted" },
      { id: "decision.closed", label: "Decision closed" },
    ],
  },
  {
    label: "Documents",
    events: [
      { id: "document.uploaded", label: "Document shared" },
      { id: "document.responded", label: "Client responded (approved, rejected, signed)" },
      { id: "document.signing_turn", label: "Next signer's turn" },
      { id: "document.reminder_sent", label: "Reminder sent" },
    ],
  },
  {
    label: "Forms",
    events: [
      { id: "form.sent", label: "Form sent to clients" },
      { id: "form.submitted", label: "Client answered a form" },
    ],
  },
  {
    label: "Invoices",
    events: [
      { id: "invoice.sent", label: "Invoice sent" },
      { id: "invoice.paid", label: "Invoice paid" },
    ],
  },
  {
    label: "Workspace",
    events: [{ id: "payments.stripe_disconnected", label: "Stripe disconnected" }],
  },
] as const;

export type IntegrationEvent =
  (typeof INTEGRATION_EVENT_GROUPS)[number]["events"][number]["id"];

export const INTEGRATION_EVENTS: readonly IntegrationEvent[] = INTEGRATION_EVENT_GROUPS.flatMap(
  (g) => g.events.map((e) => e.id),
);

// ── Contact mentions in notes ─────────────────────────────────────────────────
// A note stores "@[Ann Lee](contact:<id>)"; the app shows it as a link to that contact.

const MENTION_PATTERN = /@\[([^\]\n]{1,200})\]\(contact:([A-Za-z0-9_-]{1,64})\)/g;

export interface NoteMention {
  name: string;
  contactId: string;
}

export type NotePart = { text: string } | { mention: NoteMention };

export function mentionToken(name: string, contactId: string): string {
  const safe = name.replace(/\[/g, "(").replace(/\]/g, ")").replace(/\s+/g, " ").trim();
  return `@[${safe}](contact:${contactId})`;
}

export function splitMentions(content: string): NotePart[] {
  const parts: NotePart[] = [];
  let last = 0;
  for (const m of content.matchAll(MENTION_PATTERN)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ text: content.slice(last, at) });
    parts.push({ mention: { name: m[1], contactId: m[2] } });
    last = at + m[0].length;
  }
  if (last < content.length || parts.length === 0) parts.push({ text: content.slice(last) });
  return parts;
}

/** Each mentioned contact id once, in order of first mention. */
export function mentionedContactIds(content: string): string[] {
  return [...new Set([...content.matchAll(MENTION_PATTERN)].map((m) => m[2]))];
}

/** The note with every mention as a plain "@Name". */
export function mentionsAsText(content: string): string {
  return content.replace(MENTION_PATTERN, (_, name: string) => `@${name}`);
}

/** Replaces mentions of contacts not in `keep` with their plain "@Name". */
export function keepMentions(content: string, keep: ReadonlySet<string>): string {
  return content.replace(MENTION_PATTERN, (token: string, name: string, id: string) =>
    keep.has(id) ? token : `@${name}`,
  );
}

/** Currency used when STRIPE_CURRENCY is unset. */
export const DEFAULT_CURRENCY = "usd";

/** Formats an amount in minor units (cents) as a localized currency string. */
export function formatMoney(cents: number, currency: string = DEFAULT_CURRENCY): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

// Atrium stores every amount in hundredths of the major unit. Stripe wants each
// currency's own smallest unit (https://docs.stripe.com/currencies), so amounts
// are converted only where they cross to and from Stripe.
const STRIPE_ZERO_DECIMAL: ReadonlySet<string> = new Set([
  "bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "vnd", "vuv", "xaf", "xof", "xpf",
]);
const STRIPE_THREE_DECIMAL: ReadonlySet<string> = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);
// Zero-decimal now, but Stripe still takes them as two-decimal amounts ending in 00.
const STRIPE_WHOLE_UNITS_AS_TWO_DECIMAL: ReadonlySet<string> = new Set(["isk", "ugx"]);

/** True when amounts in this currency can only be whole units (JPY, ISK, ...). */
export function isWholeUnitCurrency(currency: string): boolean {
  const code: string = currency.toLowerCase();
  return STRIPE_ZERO_DECIMAL.has(code) || STRIPE_WHOLE_UNITS_AS_TWO_DECIMAL.has(code);
}

/** Converts an amount in hundredths to the integer Stripe expects for this currency. */
export function toStripeAmount(cents: number, currency: string): number {
  const code: string = currency.toLowerCase();
  if (STRIPE_ZERO_DECIMAL.has(code)) return Math.round(cents / 100);
  if (STRIPE_WHOLE_UNITS_AS_TWO_DECIMAL.has(code)) return Math.round(cents / 100) * 100;
  if (STRIPE_THREE_DECIMAL.has(code)) return cents * 10;
  return cents;
}

/** Converts an amount from Stripe back to hundredths. */
export function fromStripeAmount(amount: number, currency: string): number {
  const code: string = currency.toLowerCase();
  if (STRIPE_ZERO_DECIMAL.has(code)) return amount * 100;
  if (STRIPE_THREE_DECIMAL.has(code)) return Math.round(amount / 10);
  return amount;
}

/** Cards on the staff dashboard that each person can hide or show. */
export const DASHBOARD_WIDGETS = [
  { key: "gettingStarted", label: "Getting started" },
  { key: "stats", label: "Summary numbers" },
  { key: "attention", label: "Needs your attention" },
  { key: "weeklyUpdates", label: "Weekly updates" },
  { key: "recentProjects", label: "Recent projects" },
  { key: "activity", label: "Client activity" },
  { key: "pipeline", label: "Pipeline" },
  { key: "thisWeek", label: "This week" },
] as const;

export type DashboardWidget = (typeof DASHBOARD_WIDGETS)[number]["key"];

export const DASHBOARD_WIDGET_KEYS: DashboardWidget[] = DASHBOARD_WIDGETS.map((w) => w.key);

/** The staff side menu, in order. The owner can hide any item that isn't `alwaysShown`. */
export const SIDEBAR_ITEMS = [
  { key: "overview", label: "Overview", alwaysShown: true },
  { key: "projects", label: "Projects", alwaysShown: false },
  { key: "calendar", label: "Calendar", alwaysShown: false },
  { key: "contacts", label: "Contacts", alwaysShown: false },
  { key: "reports", label: "Reports", alwaysShown: false },
  { key: "settings", label: "Settings", alwaysShown: true },
] as const;

export type SidebarItem = (typeof SIDEBAR_ITEMS)[number]["key"];

export const HIDEABLE_SIDEBAR_KEYS: SidebarItem[] = SIDEBAR_ITEMS.filter((i) => !i.alwaysShown).map((i) => i.key);

/** A step on the dashboard's getting-started checklist. */
export type GettingStartedItem = "project" | "client" | "shared" | "branding";

/** Which first steps the workspace has done, and whether it is new enough to show the checklist. */
export interface GettingStarted extends Record<GettingStartedItem, boolean> {
  newWorkspace: boolean;
}

// Cost and margin on potential contracts.
/** Largest amount in cents the database holds (a 32-bit int): about $21.4M. */
export const MAX_CENTS = 2_147_483_647;

export interface CostInput {
  valueCents: number | null;
  /** The cost typed in directly; used only while no cost details are set. */
  costCents: number | null;
  /** What an hour of tracked time costs (not the billing rate). */
  laborRateCents: number | null;
  /** Finished time entries on the project, billable or not. */
  trackedSeconds: number;
  lineCents: number[];
}

export interface CostSummary {
  /** True once a cost rate or a cost line is set: cost is then their total. */
  detailed: boolean;
  laborCents: number;
  costCents: number | null;
  profitCents: number | null;
  /** Whole-number percent of value. */
  marginPct: number | null;
}

export function costSummary(i: CostInput): CostSummary {
  const detailed: boolean = i.laborRateCents !== null || i.lineCents.length > 0;
  const laborCents: number = Math.round((i.trackedSeconds / 3600) * (i.laborRateCents ?? 0));
  const costCents: number | null = detailed ? laborCents + i.lineCents.reduce((sum, c) => sum + c, 0) : i.costCents;
  const hasBoth: boolean = costCents !== null && i.valueCents !== null && i.valueCents > 0;
  const profitCents: number | null = hasBoth ? (i.valueCents as number) - (costCents as number) : null;
  const marginPct: number | null =
    profitCents === null ? null : Math.round((profitCents / (i.valueCents as number)) * 100);
  return { detailed, laborCents, costCents, profitCents, marginPct };
}

// A counter reading "100 of 100 seats remaining" says nobody has bought one.
// Hold the plain cap until enough have sold that the count is persuasive.
export const LIFETIME_COUNTER_THRESHOLD: number = 50;

/** How the Lifetime plan's seats read wherever the plan is offered. */
export function lifetimeSeatLabel(maxSeats: number, remaining: number): string {
  if (remaining <= 0) return "Sold out";
  if (maxSeats - remaining < LIFETIME_COUNTER_THRESHOLD) return `Limited to ${maxSeats} seats`;
  return `${remaining} of ${maxSeats} seats remaining`;
}

/**
 * Kinds of entry in a project's activity timeline (activity_log.type).
 * The column is plain text so new kinds need no migration: add them here and the
 * API and both timelines must handle them before they typecheck.
 */
export const ACTIVITY_TYPES = [
  "document_response",
  "decision_vote",
  "decision_closed",
  "form_answered",
  "form_edited",
] as const;

export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export function isActivityType(value: string): value is ActivityType {
  return (ACTIVITY_TYPES as readonly string[]).includes(value);
}

/** What happened (activity_log.action), worded as the timeline shows it: "<who> <label> <what>". */
export const ACTIVITY_ACTIONS = {
  accepted: "accepted",
  declined: "declined",
  acknowledged: "acknowledged",
  signed: "signed",
  voted: "voted on",
  closed: "closed voting on",
  version_uploaded: "uploaded a new version of",
  answered: "answered",
  changed_answers: "changed their answers to",
} as const;

export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;

export function isActivityAction(value: string): value is ActivityAction {
  return Object.prototype.hasOwnProperty.call(ACTIVITY_ACTIONS, value);
}

/**
 * Currencies Stripe can charge in (its presentment currencies, https://docs.stripe.com/currencies).
 * A workspace currency outside this list couldn't be paid online, so it can't be chosen.
 */
export const STRIPE_CURRENCIES: readonly string[] = [
  "usd", "aed", "afn", "all", "amd", "ang", "aoa", "ars", "aud", "awg", "azn", "bam", "bbd", "bdt", "bgn",
  "bhd", "bif", "bmd", "bnd", "bob", "brl", "bsd", "bwp", "byn", "bzd", "cad", "cdf", "chf", "clp", "cny",
  "cop", "crc", "cve", "czk", "djf", "dkk", "dop", "dzd", "egp", "etb", "eur", "fjd", "fkp", "gbp", "gel",
  "gip", "gmd", "gnf", "gtq", "gyd", "hkd", "hnl", "htg", "huf", "idr", "ils", "inr", "isk", "jmd", "jod",
  "jpy", "kes", "kgs", "khr", "kmf", "krw", "kwd", "kyd", "kzt", "lak", "lbp", "lkr", "lrd", "lsl", "mad",
  "mdl", "mga", "mkd", "mmk", "mnt", "mop", "mur", "mvr", "mwk", "mxn", "myr", "mzn", "nad", "ngn", "nio",
  "nok", "npr", "nzd", "omr", "pab", "pen", "pgk", "php", "pkr", "pln", "pyg", "qar", "ron", "rsd", "rub",
  "rwf", "sar", "sbd", "scr", "sek", "sgd", "shp", "sle", "sos", "srd", "std", "szl", "thb", "tjs", "tnd",
  "top", "try", "ttd", "twd", "tzs", "uah", "ugx", "uyu", "uzs", "vnd", "vuv", "wst", "xaf", "xcd", "xof",
  "xpf", "yer", "zar", "zmw",
];
