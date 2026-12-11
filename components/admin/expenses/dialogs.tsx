"use client";

import { useState, type ReactNode } from "react";
import { Button, ErrorBanner, Field, Modal, inputCls } from "@/components/admin/accounting/ui";
import { errMsg } from "@/components/collections/shared";

/**
 * Asks for a reason (and optionally an effective date) before an irreversible action such as
 * rejecting or cancelling a bill or reversing a payment. Errors from `onSubmit` stay in the dialog.
 */
export function ReasonModal({
  title,
  icon,
  intro,
  label = "Reason",
  confirmLabel,
  withDate,
  today,
  minDate,
  onSubmit,
  onClose,
}: {
  title: string;
  icon?: ReactNode;
  intro?: ReactNode;
  label?: string;
  confirmLabel: string;
  /** Show a date input (defaults to today). */
  withDate?: boolean;
  today: string;
  minDate?: string;
  onSubmit: (reason: string, date: string | undefined) => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = reason.trim().length >= 3 && (!withDate || (!!date && date <= today && (!minDate || date >= minDate)));

  return (
    <Modal title={title} icon={icon} onClose={busy ? () => {} : onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok || busy) return;
          setBusy(true);
          setError(null);
          try {
            await onSubmit(reason.trim(), withDate ? date : undefined);
          } catch (err) {
            setError(errMsg(err));
            setBusy(false);
          }
        }}
      >
        {intro && <div className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">{intro}</div>}
        <Field label={label} hint="At least 3 characters. Saved in the audit trail.">
          <textarea
            autoFocus
            rows={3}
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={inputCls}
          />
        </Field>
        {withDate && (
          <Field label="Effective date" hint="The reversal is posted on this date.">
            <input type="date" value={date} min={minDate} max={today} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </Field>
        )}
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Back
          </Button>
          <Button type="submit" variant="danger" loading={busy} disabled={!ok}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
