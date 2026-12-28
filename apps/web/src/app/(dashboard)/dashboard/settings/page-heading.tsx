/** The same title block on every settings page. */
export function PageHeading({
  title,
  intro,
  action,
}: {
  title: string;
  intro: React.ReactNode;
  /** The page's main button, e.g. "New template". */
  action?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="mb-8 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 max-w-xl flex-1 basis-64">
        <h1 className="text-xl font-bold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">{intro}</p>
      </div>
      {action}
    </div>
  );
}
