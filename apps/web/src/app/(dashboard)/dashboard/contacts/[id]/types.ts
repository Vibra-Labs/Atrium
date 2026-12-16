export interface Revenue {
  paidCents: number;
  outstandingCents: number;
  monthly: { month: string; paidCents: number }[];
  currency?: string;
}

export interface ContactDetail {
  id: string;
  name: string;
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  department: string | null;
  email: string | null;
  phone: string | null;
  phones: { label: string; number: string }[];
  socialLinks: string[];
  rating: string | null;
  website: string | null;
  address: string | null;
  /** "About"; "" when cleared. */
  description: string | null;
  status: string;
  company: { id: string; name: string } | null;
  leadSource: { id: string; name: string } | null;
  referredBy: { id: string; name: string } | null;
  labels: { id: string; name: string; color: string }[];
  /** `endedAt` is set once they're off the project; picking it again reopens the link. */
  projects: { id: string; name: string; status: string; endedAt: string | null }[];
  followUpAt: string | null;
  followUpEveryDays: number | null;
  revenue: Revenue;
  hasLogin: boolean;
  userId: string | null;
  /** The client membership behind the portal login, if any. */
  portal: {
    memberId: string;
    userId: string;
    joinedAt: string;
    lastSeenAt: string | null;
    twoFactorEnabled: boolean;
  } | null;
}
