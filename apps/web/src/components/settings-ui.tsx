/** Shared looks for the dashboard's settings pages. Input heights and focus rings are in globals.css (.settings-page). */

/** One block of a settings page. Every block but the first starts with the same divider. */
export const sectionClass: string =
  "space-y-4 border-t border-[var(--border)] pt-8 first:border-t-0 first:pt-0";

const buttonClass: string =
  "inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50";
export const primaryButton: string = `${buttonClass} bg-[var(--primary)] text-white enabled:hover:opacity-90`;
export const secondaryButton: string = `${buttonClass} border border-[var(--border)] enabled:hover:bg-[var(--muted)]`;
export const dangerButton: string = `${buttonClass} bg-red-600 text-white enabled:hover:bg-red-700`;
/** Removes or turns something off, next to a secondary button. */
export const dangerOutlineButton: string = `${buttonClass} border border-[var(--border)] text-red-600 dark:text-red-400 enabled:hover:bg-red-500/10`;

export const inputClass: string =
  "w-full min-w-0 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm";

/** A list of rows: the only thing on a settings page that gets a box. */
export const listClass: string = "divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]";
export const rowAction: string =
  "rounded p-1.5 text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]";
export const rowDelete: string =
  "rounded p-1.5 text-[var(--muted-foreground)] transition-colors hover:text-red-600 dark:hover:text-red-400";

export function SectionHeading({ title, intro }: { title: string; intro?: React.ReactNode }): React.ReactElement {
  return (
    <div>
      <h2 className="text-base font-semibold">{title}</h2>
      {intro && <p className="mt-1 text-sm text-[var(--muted-foreground)]">{intro}</p>}
    </div>
  );
}

export function SettingsSection({
  title,
  intro,
  children,
}: {
  /** Left out for a page's first few fields, which the page title already introduces. */
  title?: string;
  intro?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <section className={sectionClass}>
      {title && <SectionHeading title={title} intro={intro} />}
      {children}
    </section>
  );
}

export function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <p className="mt-2 text-xs text-[var(--muted-foreground)]">{hint}</p>}
    </div>
  );
}

/** Holds the place of content that is still loading; give it about the height of what comes. */
export function SettingsLoading({ className = "h-24" }: { className?: string }): React.ReactElement {
  return <div role="status" aria-label="Loading" className={`animate-pulse rounded-lg bg-[var(--muted)] ${className}`} />;
}
