import { ACTIVITY_ACTIONS, isActivityAction, type ActivityAction } from "@atrium/shared";

export interface ActionColors {
  bg: string;
  text: string;
}

/** The badge colors per action. A Record, so a new action won't typecheck until it has colors. */
const ACTION_COLORS: Record<ActivityAction, ActionColors> = {
  accepted: { bg: "#dcfce7", text: "#15803d" },
  declined: { bg: "#fee2e2", text: "#b91c1c" },
  acknowledged: { bg: "#dbeafe", text: "#1d4ed8" },
  signed: { bg: "#ccfbf1", text: "#0f766e" },
  voted: { bg: "#fef3c7", text: "#92400e" },
  closed: { bg: "#f3f4f6", text: "#374151" },
  version_uploaded: { bg: "#e0e7ff", text: "#4338ca" },
  answered: { bg: "#dcfce7", text: "#15803d" },
  changed_answers: { bg: "#fef3c7", text: "#92400e" },
};

/** The short badge per action. A Record, so a new action won't typecheck until it has one. */
const ACTION_BADGES: Record<ActivityAction, string> = {
  accepted: "Accepted",
  declined: "Declined",
  acknowledged: "Acknowledged",
  signed: "Signed",
  voted: "Voted",
  closed: "Closed",
  version_uploaded: "New version",
  answered: "Answered",
  changed_answers: "Edited",
};

const UNKNOWN_COLORS: ActionColors = { bg: "#f3f4f6", text: "#374151" };

/** How the timeline words an action: "<who> <label> <what>". Unknown (older) actions show as stored. */
export function activityActionLabel(action: string | undefined): string {
  if (!action) return "";
  return isActivityAction(action) ? ACTIVITY_ACTIONS[action] : action;
}

export function activityActionColors(action: string | undefined): ActionColors {
  return action && isActivityAction(action) ? ACTION_COLORS[action] : UNKNOWN_COLORS;
}

/** The badge next to a timeline entry. Unknown (older) actions show as stored. */
export function activityActionBadge(action: string | undefined): string {
  if (!action) return "";
  return isActivityAction(action) ? ACTION_BADGES[action] : action;
}
