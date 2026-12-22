export type Priority = "low" | "medium" | "high" | "urgent";
export type Status = "open" | "in_progress" | "on_hold" | "resolved" | "closed";
export type StatusAction = "start" | "hold" | "resume" | "resolve" | "close" | "reopen";
export type ReportedVia = "staff" | "phone" | "walk_in" | "email" | "whatsapp" | "letter" | "other" | "portal";
/** Who sees it besides its own flat: staff only, or every flat of the society. */
export type Visibility = "staff" | "everyone";
type Tone = "zinc" | "emerald" | "amber" | "red" | "blue" | "violet";

export interface ComplaintPerms {
  canView: boolean;
  canCreate: boolean;
  canAssign: boolean;
  canResolve: boolean;
}

export interface FlatOpt {
  id: string;
  label: string;
}

export interface Category {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  sortOrder: number;
}

export interface Assignee {
  id: string;
  name: string;
}

export interface ComplaintRow {
  id: string;
  complaintNumber: number;
  title: string;
  category: string;
  categoryId: string | null;
  priority: Priority;
  status: Status;
  flatId: string | null;
  flatLabel: string | null;
  location: string | null;
  reportedByName: string | null;
  assignedToUserId: string | null;
  assignedTo: string | null;
  visibility: Visibility;
  dueDate: string | null;
  overdue: boolean;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface ComplaintList {
  complaints: ComplaintRow[];
  page: number;
  pageSize: number;
  total: number;
  counts: Record<Status | "overdue", number>;
}

export interface ComplaintDetail {
  complaint: ComplaintRow & {
    description: string;
    reportedByPhone: string | null;
    reportedVia: ReportedVia;
    resolutionNotes: string | null;
    reopenCount: number;
    closedAt: string | null;
    createdBy: string | null;
  };
  comments: Array<{ id: string; body: string; isInternal: boolean; author: string | null; createdAt: string }>;
  history: Array<{
    id: string;
    event: string;
    fromStatus: Status | null;
    toStatus: Status | null;
    note: string | null;
    isInternal: boolean;
    actor: string | null;
    createdAt: string;
  }>;
  attachments: Array<{
    id: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    uploadedBy: string | null;
    createdAt: string;
    canDelete: boolean;
  }>;
  you: {
    canEdit: boolean;
    canAssign: boolean;
    canHide: boolean;
    canChangeStatus: boolean;
    canComment: boolean;
    canAttach: boolean;
    isAssignee: boolean;
  };
  allowedActions: StatusAction[];
}

export const PRIORITIES: Priority[] = ["low", "medium", "high", "urgent"];
export const STATUSES: Status[] = ["open", "in_progress", "on_hold", "resolved", "closed"];

export const STATUS_META: Record<Status, { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "blue" },
  in_progress: { label: "In progress", tone: "violet" },
  on_hold: { label: "On hold", tone: "amber" },
  resolved: { label: "Resolved", tone: "emerald" },
  closed: { label: "Closed", tone: "zinc" },
};

export const PRIORITY_META: Record<Priority, { label: string; tone: Tone }> = {
  low: { label: "Low", tone: "zinc" },
  medium: { label: "Medium", tone: "blue" },
  high: { label: "High", tone: "amber" },
  urgent: { label: "Urgent", tone: "red" },
};

export const REPORTED_VIA_LABEL: Record<ReportedVia, string> = {
  staff: "Noticed by staff",
  phone: "Phone call",
  walk_in: "Walk-in at office",
  email: "Email",
  whatsapp: "WhatsApp",
  letter: "Letter",
  other: "Other",
  portal: "Resident portal",
};

/** Button label, whether a note is needed, and the note prompt, for each status action. */
export const ACTION_META: Record<StatusAction, { label: string; noteRequired: boolean; prompt: string; tone: "primary" | "secondary" | "danger" }> = {
  start: { label: "Start work", noteRequired: false, prompt: "Note (optional)", tone: "primary" },
  hold: { label: "Put on hold", noteRequired: true, prompt: "Why is it on hold?", tone: "secondary" },
  resume: { label: "Resume", noteRequired: false, prompt: "Note (optional)", tone: "primary" },
  resolve: { label: "Mark resolved", noteRequired: true, prompt: "How was it resolved?", tone: "primary" },
  close: { label: "Close", noteRequired: false, prompt: "Note (optional)", tone: "secondary" },
  reopen: { label: "Reopen", noteRequired: true, prompt: "Why is it being reopened?", tone: "secondary" },
};

export const EVENT_LABEL: Record<string, string> = {
  created: "Complaint recorded",
  raised: "Raised by the resident",
  hidden: "Made visible to staff only",
  assigned: "Assigned",
  reassigned: "Reassigned",
  unassigned: "Unassigned",
  triaged: "Priority / due date changed",
  edited: "Details edited",
  start: "Work started",
  hold: "Put on hold",
  resume: "Work resumed",
  resolve: "Resolved",
  close: "Closed",
  reopen: "Reopened",
  file_added: "File attached",
  file_removed: "File removed",
};
