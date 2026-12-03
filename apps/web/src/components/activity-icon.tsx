import { ClipboardCheck, ClipboardPen, FileCheck, Lock, MessageSquare, Vote, type LucideIcon } from "lucide-react";
import { isActivityType, type ActivityType } from "@atrium/shared";

/** One icon per kind of timeline entry. A Record, so a new kind won't typecheck until it has one. */
const ICONS: Record<ActivityType, { icon: LucideIcon; className: string }> = {
  document_response: { icon: FileCheck, className: "text-blue-500" },
  decision_vote: { icon: Vote, className: "text-amber-500" },
  decision_closed: { icon: Lock, className: "text-gray-500" },
  form_answered: { icon: ClipboardCheck, className: "text-green-600" },
  form_edited: { icon: ClipboardPen, className: "text-amber-500" },
};

export function ActivityIcon({ type }: { type?: string }): React.ReactElement {
  if (!type || !isActivityType(type)) {
    return <MessageSquare size={14} className="text-[var(--muted-foreground)]" />;
  }
  const { icon: Icon, className }: { icon: LucideIcon; className: string } = ICONS[type];
  return <Icon size={14} className={className} />;
}
