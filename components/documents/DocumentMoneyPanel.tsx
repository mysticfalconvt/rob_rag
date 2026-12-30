"use client";

import { useEffect, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import x from "./DocumentExtras.module.css";
import { type DocumentDetail, fetchJson, formatDate } from "./types";

const BILL_RE = /bill|invoice|statement/i;
const PURCHASE_RE = /receipt|invoice/i;

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Bill and warranty details on the document page: paid status for bills
 * (anything with a due date, or a bill/invoice/statement), and product +
 * warranty end for receipts and invoices. Hidden for other documents until
 * someone asks to track a warranty.
 */
export default function DocumentMoneyPanel({
  doc,
  onChange,
}: {
  doc: DocumentDetail;
  onChange: () => void;
}) {
  const cf = (doc.customFields ?? {}) as Record<string, unknown>;
  const typeName = doc.documentType?.name ?? "";
  const dueDate = str(cf.dueDate);
  const paidAt = str(cf.paidAt);
  const isBill = Boolean(dueDate) || BILL_RE.test(typeName);
  const hasWarranty = Boolean(str(cf.product) || str(cf.warrantyUntil));
  const isPurchase = PURCHASE_RE.test(typeName) || hasWarranty;

  const [showWarranty, setShowWarranty] = useState(isPurchase);
  const [product, setProduct] = useState(str(cf.product));
  const [warrantyUntil, setWarrantyUntil] = useState(str(cf.warrantyUntil));
  const [paidDate, setPaidDate] = useState(todayLocal());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Follow the document when it reloads (e.g. after re-tagging)
  useEffect(() => {
    setProduct(str(cf.product));
    setWarrantyUntil(str(cf.warrantyUntil));
  }, [cf.product, cf.warrantyUntil]);

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await fetchJson(`/api/library/documents/${doc.id}/fields`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      onChange();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!isBill && !showWarranty) {
    return (
      <div className={x.trackRow}>
        <button
          type="button"
          className={x.linkButton}
          onClick={() => setShowWarranty(true)}
        >
          <i className="fas fa-shield-alt" /> Track a warranty
        </button>
      </div>
    );
  }

  const warrantyDirty =
    product.trim() !== str(cf.product) ||
    warrantyUntil !== str(cf.warrantyUntil);

  return (
    <div className={styles.panel}>
      <h2>
        <span>
          <i className="fas fa-receipt" />{" "}
          {isBill && showWarranty
            ? "Bill & warranty"
            : isBill
              ? "Bill"
              : "Warranty"}
        </span>
      </h2>

      {isBill && (
        <div className={styles.field}>
          <span className={styles.fieldLabel}>
            Payment{dueDate ? ` · due ${formatDate(dueDate)}` : ""}
          </span>
          {paidAt ? (
            <div className={styles.inlineForm}>
              <span>
                <i className={`fas fa-check-circle ${styles.ok}`} /> Paid{" "}
                {formatDate(paidAt)}
              </span>
              <button
                type="button"
                className={`${styles.buttonGhost} ${styles.small}`}
                disabled={busy}
                onClick={() => send({ paid: false })}
              >
                Mark unpaid
              </button>
            </div>
          ) : (
            <div className={styles.inlineForm}>
              <input
                type="date"
                className={styles.input}
                value={paidDate}
                aria-label="Paid on"
                onChange={(e) => setPaidDate(e.target.value)}
              />
              <button
                type="button"
                className={`${styles.buttonPrimary} ${styles.small}`}
                disabled={busy || !paidDate}
                onClick={() => send({ paid: true, paidAt: paidDate })}
                title="Stops due-date reminders for this bill"
              >
                <i className="fas fa-check" /> Mark paid
              </button>
            </div>
          )}
        </div>
      )}

      {showWarranty ? (
        <>
          <div className={styles.fieldRow}>
            <div className={styles.field}>
              <label htmlFor="doc-product">Product</label>
              <input
                id="doc-product"
                className={styles.input}
                value={product}
                maxLength={200}
                placeholder="e.g. Bosch dishwasher"
                onChange={(e) => setProduct(e.target.value)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor="doc-warranty">Warranty until</label>
              <input
                id="doc-warranty"
                type="date"
                className={styles.input}
                value={warrantyUntil}
                onChange={(e) => setWarrantyUntil(e.target.value)}
              />
            </div>
          </div>
          <div className={styles.inlineForm}>
            <button
              type="button"
              className={`${styles.button} ${styles.small}`}
              disabled={busy || !warrantyDirty}
              onClick={async () => {
                const ok = await send({
                  product: product.trim() || null,
                  warrantyUntil: warrantyUntil || null,
                });
                if (ok) setSaved(true);
              }}
            >
              Save warranty
            </button>
            {saved && !warrantyDirty && (
              <span className={styles.muted}>
                Saved. You'll get a reminder 30 days before it ends.
              </span>
            )}
          </div>
        </>
      ) : (
        <button
          type="button"
          className={x.linkButton}
          onClick={() => setShowWarranty(true)}
        >
          <i className="fas fa-shield-alt" /> Track a warranty
        </button>
      )}
      {error && <div className={styles.error}>{error}</div>}
    </div>
  );
}
