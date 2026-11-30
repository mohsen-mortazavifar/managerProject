"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, RefreshCw, ShieldAlert, CheckCircle2, XCircle } from "lucide-react";

type ReviewSms = {
  SmsMessageId: number | string;
  TenantId: number | string;
  Mobile: string;
  Message: string;
  ProviderCode: string | null;
  ProviderMessageId: string | null;
  SubmissionState: number;
  WalletState: number;
  TenantChargeToman: number | string | null;
  WalletLastError: string | null;
  SubmissionStartedAt: string | null;
  CreatedAt: string;
};
type Decision = { evidence: string; providerMessageId: string };

const money = (value: number | string | null) =>
  value == null ? "—" : new Intl.NumberFormat("fa-IR").format(Number(value)) + " تومان";
const date = (value: string | null) => value
  ? new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value))
  : "—";

export default function SmsReconciliationPage() {
  const router = useRouter();
  const [rows, setRows] = useState<ReviewSms[]>([]);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const accessToken = sessionStorage.getItem("repairMasterAccessToken");
    if (!accessToken) { router.replace("/login"); return; }
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/admin/sms-reconciliation/needs-review?pageSize=100", {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
      });
      if (response.status === 401) { router.replace("/login"); return; }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "دریافت پیامک‌های مبهم ناموفق بود.");
      setRows(data.data || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ارتباط با سرور برقرار نشد.");
    } finally { setLoading(false); }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  async function decide(row: ReviewSms, decision: "ConfirmAccepted" | "ConfirmRejected") {
    const value = decisions[String(row.SmsMessageId)] || { evidence: "", providerMessageId: row.ProviderMessageId || "" };
    if (value.evidence.trim().length < 10) {
      setError("برای تعیین تکلیف، مدرک معتبر حداقل ۱۰ کاراکتری وارد کنید.");
      return;
    }
    if (decision === "ConfirmRejected" && !confirm("آیا از رد قطعی درخواست توسط ParsGreen مطمئن هستید؟ در این حالت رزرو اعتبار آزاد خواهد شد.")) return;
    if (decision === "ConfirmAccepted" && !confirm("آیا پذیرش پیام توسط ParsGreen را با مدرک معتبر تأیید می‌کنید؟ اعتبار رزروشده کسر خواهد شد.")) return;

    const accessToken = sessionStorage.getItem("repairMasterAccessToken");
    if (!accessToken) { router.replace("/login"); return; }
    setBusy(String(row.SmsMessageId));
    setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/sms-reconciliation/${row.SmsMessageId}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          evidence: value.evidence.trim(),
          providerMessageId: decision === "ConfirmAccepted" ? value.providerMessageId.trim() : "",
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "ثبت تصمیم ناموفق بود.");
      setNotice("تصمیم ثبت شد. نهایی‌سازی کیف پول توسط Worker انجام می‌شود.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ثبت تصمیم ناموفق بود.");
    } finally { setBusy(""); }
  }

  return <main className="tenant-page sms-reconciliation-page" dir="rtl">
    <section className="tenant-content sms-reconciliation-content">
      <header className="tenant-topbar sms-reconciliation-topbar">
        <div className="tenant-brand sms-reconciliation-brand">
          <span className="sms-reconciliation-mark">RM</span>
          <div><h1>تعیین تکلیف پیامک‌های مبهم</h1><p>ارسال‌هایی که پاسخ قطعی از سرویس‌دهنده دریافت نشده است</p></div>
        </div>
        <div className="sms-admin-actions">
          <button onClick={() => router.push("/admin/sms-wallet")} className="tenant-back"><ArrowRight size={15} /> کیف پول پیامک</button>
          <button onClick={() => void load()} disabled={loading} className="tenant-refresh"><RefreshCw size={14} /> تازه‌سازی</button>
        </div>
      </header>

      <p className="sms-reconciliation-warning">
        این موارد نباید دوباره ارسال شوند مگر اینکه رد قطعی درخواست توسط سرویس‌دهنده اثبات شده باشد. تأیید پذیرش باعث کسر اعتبار رزروشده می‌شود؛ تأیید رد قطعی باعث آزادسازی آن خواهد شد. هر تصمیم باید مستند باشد.
      </p>
      {error && <p role="alert" className="tenant-error">{error}</p>}
      {notice && <p role="status" className="tenant-success">{notice}</p>}

      {loading ? <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">در حال دریافت…</p>
        : rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">پیامک مبهمی در صف بررسی وجود ندارد.</p>
        : rows.map(row => {
          const key = String(row.SmsMessageId);
          const value = decisions[key] || { evidence: "", providerMessageId: row.ProviderMessageId || "" };
          return <article key={key} className="sms-review-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><bdi dir="ltr" className="text-sm font-bold">SMS #{key}</bdi><p className="mt-1 text-xs text-slate-500">Tenant: {row.TenantId} · {row.ProviderCode || "Provider نامشخص"}</p></div>
              <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">نیازمند بررسی</span>
            </div>
            <div className="sms-review-meta">
              <p>موبایل: <bdi dir="ltr">{row.Mobile}</bdi></p>
              <p>هزینه Tenant: {money(row.TenantChargeToman)}</p>
              <p>زمان شروع ارسال: {date(row.SubmissionStartedAt)}</p>
            </div>
            <p className="sms-review-message">{row.Message}</p>
            {row.WalletLastError && <p className="break-words text-xs text-rose-700">{row.WalletLastError}</p>}
            <label className="block text-xs font-medium">شناسه پیام سرویس‌دهنده (در صورت پذیرش)
              <input value={value.providerMessageId} onChange={e => setDecisions(s => ({ ...s, [key]: { ...value, providerMessageId: e.target.value } }))} maxLength={150} dir="ltr" className="sms-admin-input" />
            </label>
            <label className="block text-xs font-medium">مدرک تعیین تکلیف (اجباری)
              <textarea value={value.evidence} onChange={e => setDecisions(s => ({ ...s, [key]: { ...value, evidence: e.target.value } }))} maxLength={1000} rows={2} placeholder="شماره تیکت پشتیبانی، شناسه گزارش یا توضیح مستند بررسی" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            </label>
            <div className="sms-decision-actions">
              <button disabled={Boolean(busy)} onClick={() => void decide(row, "ConfirmAccepted")} className="sms-decision-accept"><CheckCircle2 size={14} /> تأیید پذیرش و کسر اعتبار</button>
              <button disabled={Boolean(busy)} onClick={() => void decide(row, "ConfirmRejected")} className="sms-decision-reject"><XCircle size={14} /> تأیید رد و آزادسازی اعتبار</button>
              {busy === key && <span className="self-center text-xs text-slate-500">در حال ثبت…</span>}
            </div>
          </article>;
        })}
    </section>
  </main>;
}
