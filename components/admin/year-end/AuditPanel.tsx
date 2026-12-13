"use client";

import { useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileText,
  History,
  Pencil,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  Upload,
  Undo2,
  Lock,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  TableWrap,
  errMsg,
  fmtDate,
  inputCls,
  tdCls,
  thCls,
} from "@/components/admin/accounting/ui";
import { call, useLoad } from "@/components/collections/shared";
import { ExportButtons, downloadFile } from "@/components/admin/reports/shared";
import { useToast, toastError } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import type {
  AuditDoc,
  AuditSessionDetail,
  AuditSessionRow,
  FyOption,
  HistoryEvent,
  Observation,
  YearEndPerms,
} from "./types";

const AUDIT_TYPES = ["statutory", "internal", "concurrent", "special"] as const;
const SEVERITIES = ["low", "medium", "high", "critical"] as const;
const DOC_CATEGORIES = [
  { id: "final_report", label: "Final audit report" },
  { id: "management_letter", label: "Management letter" },
  { id: "working_paper", label: "Working paper" },
  { id: "other", label: "Other" },
] as const;
const EVIDENCE = "rectification_evidence";
const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.docx,.csv";

const SESSION_TONE: Record<string, "blue" | "amber" | "zinc"> = { in_progress: "blue", submitted: "amber", closed: "zinc" };
const OBS_TONE: Record<string, "red" | "amber" | "emerald"> = { open: "red", in_review: "amber", rectified: "emerald" };
const SEV_TONE: Record<string, "zinc" | "blue" | "amber" | "red"> = { low: "zinc", medium: "blue", high: "amber", critical: "red" };
const label = (s: string) => s.replace(/_/g, " ");
const fmtTime = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "—";
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function AuditPanel({ perms, years }: { perms: YearEndPerms; years: FyOption[] }) {
  const [fyFilter, setFyFilter] = useState("");
  const list = useLoad<{ sessions: AuditSessionRow[] }>(
    `/api/admin/audit/sessions${fyFilter ? `?financialYearId=${fyFilter}` : ""}`
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const toast = useToast();

  if (openId) {
    return (
      <SessionView
        id={openId}
        perms={perms}
        years={years}
        onBack={() => {
          setOpenId(null);
          list.reload();
        }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Financial year">
            <select className={inputCls} value={fyFilter} onChange={(e) => setFyFilter(e.target.value)} name="audit-fy-filter">
              <option value="">All years</option>
              {[...years].reverse().map((y) => (
                <option key={y.id} value={y.id}>
                  FY {y.label}
                </option>
              ))}
            </select>
          </Field>
          {perms.canExport && (
            <div className="pb-0.5">
              <ExportButtons
                url={`/api/admin/reports/audit-observations${fyFilter ? `?financialYearId=${fyFilter}` : ""}`}
                onError={(e) => toastError(toast, e)}
                onDone={(n) => toast.success(`Downloaded ${n}`)}
              />
            </div>
          )}
        </div>
        {perms.canManageAudit && (
          <Button onClick={() => setCreating(true)}>
            <Plus className="w-3.5 h-3.5" /> New audit
          </Button>
        )}
      </div>

      {!list.data ? (
        <Loading error={list.error} />
      ) : list.data.sessions.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck className="w-8 h-8" />}
          title="No audits yet"
          hint={perms.canManageAudit ? "Start one with New audit." : "An audit manager starts audits."}
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Audit</th>
              <th className={thCls}>Year</th>
              <th className={thCls}>Auditor</th>
              <th className={thCls}>Status</th>
              <th className={thCls}>Observations</th>
              <th className={thCls}>Started</th>
            </tr>
          </thead>
          <tbody>
            {list.data.sessions.map((s) => (
              <tr
                key={s.id}
                className="hover:bg-zinc-50 dark:hover:bg-zinc-900 cursor-pointer"
                onClick={() => setOpenId(s.id)}
                data-session={s.title ?? s.auditType}
              >
                <td className={tdCls}>
                  <button className="font-semibold text-left hover:underline cursor-pointer" onClick={() => setOpenId(s.id)}>
                    {s.title || `${label(s.auditType)} audit`}
                  </button>
                  <div className="text-[10px] text-zinc-500 capitalize">{label(s.auditType)}</div>
                </td>
                <td className={tdCls}>FY {s.financialYear}</td>
                <td className={tdCls}>
                  {s.auditorName}
                  {s.auditorFirm && <div className="text-[10px] text-zinc-500">{s.auditorFirm}</div>}
                </td>
                <td className={tdCls}>
                  <Badge tone={SESSION_TONE[s.status] ?? "zinc"}>{label(s.status)}</Badge>
                </td>
                <td className={tdCls}>
                  <span className="whitespace-nowrap">
                    {s.counts.total} total · {s.counts.open} open · {s.counts.inReview} in review · {s.counts.rectified}{" "}
                    rectified
                  </span>
                </td>
                <td className={tdCls}>{fmtTime(s.startedAt)}</td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      {creating && (
        <SessionForm
          years={years}
          onClose={() => setCreating(false)}
          onSaved={(id) => {
            setCreating(false);
            list.reload();
            if (id) setOpenId(id);
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ create / edit an audit

function SessionForm({
  years,
  existing,
  onClose,
  onSaved,
}: {
  years: FyOption[];
  existing?: AuditSessionDetail["session"];
  onClose: () => void;
  onSaved: (id?: string) => void;
}) {
  const toast = useToast();
  const auditors = useLoad<{ auditors: Array<{ id: string; name: string }> }>("/api/admin/audit/auditors");
  const [f, setF] = useState({
    financialYearId: existing?.financialYearId ?? years.find((y) => y.status === "closed")?.id ?? years[years.length - 1]?.id ?? "",
    auditType: existing?.auditType ?? "statutory",
    title: existing?.title ?? "",
    scope: existing?.scope ?? "",
    auditorName: existing?.auditorName ?? "",
    auditorFirm: existing?.auditorFirm ?? "",
    auditorUserId: existing?.auditorUserId ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  const submit = async () => {
    setBusy(true);
    setError(null);
    const body = {
      auditType: f.auditType,
      title: f.title.trim() || null,
      scope: f.scope.trim() || null,
      auditorName: f.auditorName.trim(),
      auditorFirm: f.auditorFirm.trim() || null,
      auditorUserId: f.auditorUserId || null,
    };
    try {
      if (existing) {
        await call(`/api/admin/audit/sessions/${existing.id}`, { method: "PATCH", body });
        toast.success("Audit updated");
        onSaved();
      } else {
        const res = await call<{ session: { id: string } }>("/api/admin/audit/sessions", {
          body: { ...body, financialYearId: f.financialYearId },
        });
        toast.success("Audit started");
        onSaved(res.session.id);
      }
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={existing ? "Edit audit" : "New audit"} icon={<ClipboardCheck className="w-4 h-4" />} onClose={onClose}>
      <div className="space-y-3">
        {!existing && (
          <Field label="Financial year">
            <select className={inputCls} value={f.financialYearId} onChange={set("financialYearId")} name="financialYearId">
              {[...years].reverse().map((y) => (
                <option key={y.id} value={y.id}>
                  FY {y.label} ({y.status})
                </option>
              ))}
            </select>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Audit type">
            <select className={inputCls} value={f.auditType} onChange={set("auditType")} name="auditType">
              {AUDIT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {label(t)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Title (optional)">
            <input className={inputCls} value={f.title} onChange={set("title")} maxLength={255} name="title" />
          </Field>
        </div>
        <Field label="Scope (optional)">
          <textarea className={inputCls} rows={2} value={f.scope} onChange={set("scope")} maxLength={4000} name="scope" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Auditor name">
            <input className={inputCls} value={f.auditorName} onChange={set("auditorName")} maxLength={255} name="auditorName" />
          </Field>
          <Field label="Firm (optional)">
            <input className={inputCls} value={f.auditorFirm} onChange={set("auditorFirm")} maxLength={255} name="auditorFirm" />
          </Field>
        </div>
        <Field
          label="Auditor's login (optional)"
          hint="When set, only this user can raise observations, verify answers and submit the audit."
        >
          <select className={inputCls} value={f.auditorUserId} onChange={set("auditorUserId")} name="auditorUserId">
            <option value="">Any user with audit.observe</option>
            {(auditors.data?.auditors ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
        {auditors.error && <ErrorBanner message={auditors.error} />}
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy} disabled={f.auditorName.trim().length < 2 || !f.financialYearId}>
            {existing ? "Save" : "Start audit"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ one audit

function SessionView({ id, perms, years, onBack }: { id: string; perms: YearEndPerms; years: FyOption[]; onBack: () => void }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const det = useLoad<AuditSessionDetail>(`/api/admin/audit/sessions/${id}`);
  const [editing, setEditing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [obsForm, setObsForm] = useState<{ existing?: Observation } | null>(null);
  const [responding, setResponding] = useState<Observation | null>(null);
  const [verifying, setVerifying] = useState<Observation | null>(null);
  const [historyOf, setHistoryOf] = useState<Observation | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (!det.data) {
    return (
      <div className="space-y-3">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft className="w-3.5 h-3.5" /> All audits
        </Button>
        <Loading error={det.error} />
      </div>
    );
  }
  const { session: s, observations, documents, you } = det.data;
  const closed = s.status === "closed";

  const status = async (action: "submit" | "close") => {
    const ok = await askConfirm(
      action === "submit"
        ? {
            title: "Submit the audit?",
            message: "Observations can no longer be raised or edited. The society answers the open ones; you verify them.",
            confirmLabel: "Submit",
          }
        : {
            title: "Close the audit?",
            message: "The audit, its observations and documents are frozen. It can be reopened later with a reason.",
            confirmLabel: "Close audit",
            tone: "danger",
          }
    );
    if (!ok) return;
    setBusy(action);
    try {
      await call(`/api/admin/audit/sessions/${s.id}/status`, { body: { action } });
      toast.success(action === "submit" ? "Audit submitted" : "Audit closed");
      det.reload();
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <Button variant="ghost" onClick={onBack}>
        <ArrowLeft className="w-3.5 h-3.5" /> All audits
      </Button>

      <Card className="p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-zinc-950 dark:text-white" data-testid="session-title">
              {s.title || `${label(s.auditType)} audit`} — FY {s.financialYear}
            </h2>
            <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-zinc-600 dark:text-zinc-400">
              <Badge tone={SESSION_TONE[s.status] ?? "zinc"}>{label(s.status)}</Badge>
              <span className="capitalize">{label(s.auditType)}</span>
              <span>
                · Auditor: {s.auditorName}
                {s.auditorFirm && ` (${s.auditorFirm})`}
                {s.auditorUser && ` · login: ${s.auditorUser}`}
              </span>
            </div>
            <div className="text-[11px] text-zinc-500 mt-1">
              Started {fmtTime(s.startedAt)}
              {s.createdBy && ` by ${s.createdBy}`}
              {s.submittedAt && ` · submitted ${fmtTime(s.submittedAt)}`}
              {s.completedAt && ` · closed ${fmtTime(s.completedAt)}`}
            </div>
            {s.reopenedAt && (
              <div className="text-[11px] text-amber-700 dark:text-amber-400 mt-1">
                Reopened {fmtTime(s.reopenedAt)} — {s.reopenReason}
              </div>
            )}
            {s.scope && <p className="text-xs text-zinc-700 dark:text-zinc-300 mt-2 whitespace-pre-wrap">{s.scope}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {you.isAuditor && s.status === "in_progress" && (
              <Button onClick={() => status("submit")} loading={busy === "submit"}>
                <Send className="w-3.5 h-3.5" /> Submit audit
              </Button>
            )}
            {you.canManage && s.status === "submitted" && (
              <Button variant="danger" onClick={() => status("close")} loading={busy === "close"}>
                <Lock className="w-3.5 h-3.5" /> Close audit
              </Button>
            )}
            {you.canManage && s.status !== "in_progress" && (
              <Button variant="secondary" onClick={() => setReopening(true)}>
                <RotateCcw className="w-3.5 h-3.5" /> Reopen
              </Button>
            )}
            {you.canManage && !closed && (
              <Button variant="secondary" onClick={() => setEditing(true)}>
                <Pencil className="w-3.5 h-3.5" /> Edit
              </Button>
            )}
            {perms.canExport && (
              <ExportButtons
                url={`/api/admin/reports/audit-observations?sessionId=${s.id}`}
                onError={(e) => toastError(toast, e)}
                onDone={(n) => toast.success(`Downloaded ${n}`)}
              />
            )}
          </div>
        </div>
      </Card>

      <Card className="p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-zinc-950 dark:text-white">Audit documents</h3>
          {!closed && (you.canManage || you.isAuditor) && (
            <UploadControl
              sessionId={s.id}
              categories={DOC_CATEGORIES}
              onUploaded={det.reload}
              testId="session-upload"
            />
          )}
        </div>
        <DocList docs={documents} onChanged={det.reload} empty="No audit report or working papers uploaded yet." />
      </Card>

      <Card className="p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-zinc-950 dark:text-white">Observations ({observations.length})</h3>
          {you.canObserve && (
            <Button onClick={() => setObsForm({})}>
              <Plus className="w-3.5 h-3.5" /> Raise observation
            </Button>
          )}
        </div>
        {observations.length === 0 ? (
          <p className="text-xs text-zinc-500">No observations raised.</p>
        ) : (
          <div className="space-y-3">
            {observations.map((o) => (
              <div
                key={o.id}
                className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 sm:p-4 space-y-2"
                data-observation={o.observationNumber}
                data-status={o.rectificationStatus}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-mono text-zinc-500">#{o.observationNumber}</span>
                      <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{o.title}</span>
                      <Badge tone={SEV_TONE[o.severity]}>{o.severity}</Badge>
                      <Badge tone={OBS_TONE[o.rectificationStatus]}>{label(o.rectificationStatus)}</Badge>
                    </div>
                    <div className="text-[11px] text-zinc-500 mt-0.5">
                      {o.category && `${o.category} · `}
                      {o.referenceText && `Ref: ${o.referenceText} · `}
                      {o.voucherNumber && `Voucher ${o.voucherNumber} · `}
                      {o.dueDate && `Due ${fmtDate(o.dueDate)} · `}
                      Raised {fmtTime(o.createdAt)}
                      {o.raisedBy && ` by ${o.raisedBy}`}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {you.canObserve && o.rectificationStatus === "open" && (
                      <Button variant="secondary" onClick={() => setObsForm({ existing: o })}>
                        <Pencil className="w-3.5 h-3.5" /> Edit
                      </Button>
                    )}
                    {you.canRectify && !closed && o.rectificationStatus === "open" && (
                      <Button onClick={() => setResponding(o)}>
                        <Send className="w-3.5 h-3.5" /> Respond
                      </Button>
                    )}
                    {you.isAuditor && !closed && o.rectificationStatus === "in_review" && (
                      <Button onClick={() => setVerifying(o)}>
                        <CheckCircle2 className="w-3.5 h-3.5" /> Verify
                      </Button>
                    )}
                    <Button variant="ghost" onClick={() => setHistoryOf(o)} aria-label={`History of observation ${o.observationNumber}`}>
                      <History className="w-3.5 h-3.5" /> History
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">{o.description}</p>
                {o.rectificationNotes && (
                  <div className="text-xs rounded-lg bg-zinc-50 dark:bg-zinc-900 p-2">
                    <span className="font-semibold">Management response</span>
                    {o.respondedBy && ` (${o.respondedBy}, ${fmtTime(o.respondedAt)})`}: {o.rectificationNotes}
                  </div>
                )}
                {o.auditorRemarks && (
                  <div className="text-xs rounded-lg bg-amber-50 dark:bg-amber-950/30 p-2">
                    <span className="font-semibold">Auditor remarks</span>
                    {o.verifiedBy && ` (${o.verifiedBy}, ${fmtTime(o.verifiedAt)})`}: {o.auditorRemarks}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400">
                    Evidence ({o.documents.length})
                  </span>
                  {!closed && (you.canRectify || you.isAuditor) && (
                    <UploadControl
                      sessionId={s.id}
                      observationId={o.id}
                      categories={[{ id: EVIDENCE, label: "Rectification evidence" }]}
                      onUploaded={det.reload}
                      testId={`evidence-upload-${o.observationNumber}`}
                    />
                  )}
                </div>
                {o.documents.length > 0 && <DocList docs={o.documents} onChanged={det.reload} />}
              </div>
            ))}
          </div>
        )}
      </Card>

      {editing && (
        <SessionForm
          years={years}
          existing={s}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            det.reload();
          }}
        />
      )}
      {reopening && (
        <ReasonModal
          title="Reopen audit"
          hint="The audit returns to in progress: observations can be raised and answered again."
          action="Reopen"
          onClose={() => setReopening(false)}
          onSubmit={async (reason) => {
            await call(`/api/admin/audit/sessions/${s.id}/status`, { body: { action: "reopen", reason } });
            toast.success("Audit reopened");
            setReopening(false);
            det.reload();
          }}
        />
      )}
      {obsForm && (
        <ObservationForm
          sessionId={s.id}
          existing={obsForm.existing}
          onClose={() => setObsForm(null)}
          onSaved={() => {
            setObsForm(null);
            det.reload();
          }}
        />
      )}
      {responding && (
        <ReasonModal
          title={`Respond to observation #${responding.observationNumber}`}
          hint="Describe what was rectified. The auditor then accepts it or returns it. Attach evidence on the observation."
          action="Send response"
          fieldLabel="Response"
          onClose={() => setResponding(null)}
          onSubmit={async (response) => {
            await call(`/api/admin/audit/observations/${responding.id}/respond`, { body: { response } });
            toast.success("Response sent for review");
            setResponding(null);
            det.reload();
          }}
        />
      )}
      {verifying && (
        <VerifyModal
          o={verifying}
          onClose={() => setVerifying(null)}
          onDone={() => {
            setVerifying(null);
            det.reload();
          }}
        />
      )}
      {historyOf && <HistoryModal o={historyOf} onClose={() => setHistoryOf(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ documents

function UploadControl({
  sessionId,
  observationId,
  categories,
  onUploaded,
  testId,
}: {
  sessionId: string;
  observationId?: string;
  categories: ReadonlyArray<{ id: string; label: string }>;
  onUploaded: () => void;
  testId: string;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState(categories[0].id);
  const [busy, setBusy] = useState(false);
  const upload = async (file: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("category", category);
      if (observationId) form.set("observationId", observationId);
      await call(`/api/admin/audit/sessions/${sessionId}/documents`, { form });
      toast.success(`Uploaded ${file.name}`);
      onUploaded();
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testId}>
      {categories.length > 1 && (
        <select
          className={`${inputCls} w-auto`}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label="Document category"
        >
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      )}
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="hidden"
        aria-label="Choose file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void upload(f);
        }}
      />
      <Button variant="secondary" onClick={() => input.current?.click()} loading={busy}>
        <Upload className="w-3.5 h-3.5" /> Upload
      </Button>
    </div>
  );
}

function DocList({ docs, onChanged, empty }: { docs: AuditDoc[]; onChanged: () => void; empty?: string }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  if (!docs.length) return empty ? <p className="text-xs text-zinc-500">{empty}</p> : null;
  const remove = async (d: AuditDoc) => {
    if (!(await askConfirm({ title: `Remove ${d.fileName}?`, confirmLabel: "Remove", tone: "danger" }))) return;
    try {
      await call(`/api/admin/audit/documents/${d.id}`, { method: "DELETE" });
      toast.success("Document removed");
      onChanged();
    } catch (e) {
      toastError(toast, e);
    }
  };
  return (
    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
      {docs.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-xs" data-doc={d.fileName}>
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-3.5 h-3.5 shrink-0 text-zinc-400" />
            <span className="truncate font-medium">{d.fileName}</span>
            {d.category && <Badge>{label(d.category)}</Badge>}
            <span className="text-[10px] text-zinc-500">
              {kb(d.sizeBytes)} · {fmtTime(d.createdAt)}
              {d.uploadedBy && ` · ${d.uploadedBy}`}
            </span>
          </div>
          <div className="flex gap-1">
            <Button
              variant="ghost"
              aria-label={`Download ${d.fileName}`}
              onClick={() => downloadFile(`/api/admin/audit/documents/${d.id}`).catch((e) => toastError(toast, e))}
            >
              <Download className="w-3.5 h-3.5" />
            </Button>
            {d.canDelete && (
              <Button variant="ghost" aria-label={`Remove ${d.fileName}`} onClick={() => remove(d)}>
                <Trash2 className="w-3.5 h-3.5 text-red-600" />
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ observations

function ObservationForm({
  sessionId,
  existing,
  onClose,
  onSaved,
}: {
  sessionId: string;
  existing?: Observation;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [f, setF] = useState({
    title: existing?.title ?? "",
    description: existing?.description ?? "",
    severity: existing?.severity ?? "medium",
    category: existing?.category ?? "",
    referenceText: existing?.referenceText ?? "",
    dueDate: existing?.dueDate ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const submit = async () => {
    setBusy(true);
    setError(null);
    const body = {
      title: f.title.trim(),
      description: f.description.trim(),
      severity: f.severity,
      category: f.category.trim() || null,
      referenceText: f.referenceText.trim() || null,
      dueDate: f.dueDate || null,
    };
    try {
      if (existing) await call(`/api/admin/audit/observations/${existing.id}`, { method: "PATCH", body });
      else await call(`/api/admin/audit/sessions/${sessionId}/observations`, { body });
      toast.success(existing ? "Observation updated" : "Observation raised");
      onSaved();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={existing ? `Edit observation #${existing.observationNumber}` : "Raise observation"} onClose={onClose}>
      <div className="space-y-3">
        <Field label="Title">
          <input className={inputCls} value={f.title} onChange={set("title")} maxLength={255} name="obs-title" />
        </Field>
        <Field label="Description">
          <textarea className={inputCls} rows={4} value={f.description} onChange={set("description")} maxLength={8000} name="obs-description" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Severity">
            <select className={inputCls} value={f.severity} onChange={set("severity")} name="obs-severity">
              {SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Due date (optional)">
            <input type="date" className={inputCls} value={f.dueDate} onChange={set("dueDate")} name="obs-due" />
          </Field>
          <Field label="Category (optional)">
            <input className={inputCls} value={f.category} onChange={set("category")} maxLength={64} name="obs-category" />
          </Field>
          <Field label="Reference (optional)">
            <input className={inputCls} value={f.referenceText} onChange={set("referenceText")} maxLength={255} name="obs-reference" />
          </Field>
        </div>
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy} disabled={f.title.trim().length < 3 || f.description.trim().length < 3}>
            {existing ? "Save" : "Raise"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ReasonModal({
  title,
  hint,
  action,
  fieldLabel = "Reason",
  onClose,
  onSubmit,
}: {
  title: string;
  hint: string;
  action: string;
  fieldLabel?: string;
  onClose: () => void;
  onSubmit: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(text.trim());
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">{hint}</p>
      <Field label={fieldLabel} hint="At least 3 characters.">
        <textarea className={inputCls} rows={4} value={text} onChange={(e) => setText(e.target.value)} maxLength={8000} name="reason-text" />
      </Field>
      <ErrorBanner message={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit} loading={busy} disabled={text.trim().length < 3}>
          {action}
        </Button>
      </div>
    </Modal>
  );
}

function VerifyModal({ o, onClose, onDone }: { o: Observation; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [remarks, setRemarks] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (decision: "accept" | "return") => {
    setBusy(decision);
    setError(null);
    try {
      await call(`/api/admin/audit/observations/${o.id}/verify`, {
        body: { decision, remarks: remarks.trim() || undefined },
      });
      toast.success(decision === "accept" ? "Observation marked rectified" : "Returned to the society");
      onDone();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal title={`Verify observation #${o.observationNumber}`} onClose={onClose}>
      <div className="text-xs space-y-2">
        <div className="font-semibold">{o.title}</div>
        <div className="rounded-lg bg-zinc-50 dark:bg-zinc-900 p-2 whitespace-pre-wrap">{o.rectificationNotes}</div>
      </div>
      <Field label="Remarks" hint="Required when returning the observation.">
        <textarea className={inputCls} rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={8000} name="verify-remarks" />
      </Field>
      <ErrorBanner message={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => go("return")} loading={busy === "return"} disabled={!!busy || remarks.trim().length < 3}>
          <Undo2 className="w-3.5 h-3.5" /> Return
        </Button>
        <Button onClick={() => go("accept")} loading={busy === "accept"} disabled={!!busy}>
          <CheckCircle2 className="w-3.5 h-3.5" /> Accept as rectified
        </Button>
      </div>
    </Modal>
  );
}

function HistoryModal({ o, onClose }: { o: Observation; onClose: () => void }) {
  const h = useLoad<{ events: HistoryEvent[] }>(`/api/admin/audit/observations/${o.id}`);
  return (
    <Modal title={`History — observation #${o.observationNumber}`} icon={<History className="w-4 h-4" />} onClose={onClose} wide>
      {!h.data ? (
        <Loading error={h.error} />
      ) : h.data.events.length === 0 ? (
        <p className="text-xs text-zinc-500">No events.</p>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>When</th>
              <th className={thCls}>Event</th>
              <th className={thCls}>Status</th>
              <th className={thCls}>By</th>
              <th className={thCls}>Note</th>
            </tr>
          </thead>
          <tbody>
            {h.data.events.map((e) => (
              <tr key={e.id} data-event={e.event}>
                <td className={`${tdCls} whitespace-nowrap`}>{fmtTime(e.createdAt)}</td>
                <td className={tdCls}>{label(e.event)}</td>
                <td className={`${tdCls} whitespace-nowrap`}>
                  {e.fromStatus ? `${label(e.fromStatus)} → ` : ""}
                  {e.toStatus ? label(e.toStatus) : ""}
                </td>
                <td className={tdCls}>{e.actor ?? "—"}</td>
                <td className={`${tdCls} whitespace-pre-wrap`}>{e.note ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </Modal>
  );
}
