export function SettingsBadge({ text }: { text: string }): React.ReactElement {
  return (
    <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
      {text}
    </span>
  );
}
