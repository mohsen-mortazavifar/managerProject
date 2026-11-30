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

  return <main className="min-h-screen bg-slate-50 pb-16 text-slate-900" dir="rtl">
    <section className="mx-auto max-w-6xl space-y-4 px-3 py-5 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex items-center gap-3">
          <button onClick={() => router.push("/admin/sms-wallet")} className="rounded-xl border border-slate-200 p-2"><ArrowRight size={17} /></button>
          <span className="rounded-xl bg-amber-50 p-2 text-amber-700"><ShieldAlert size={21} /></span>
          <div><h1 className="text-sm font-bold">تعیین تکلیف پیامک‌های مبهم</h1><p className="mt-1 text-xs text-slate-500">ارسال‌هایی که پاسخ قطعی از سرویس‌دهنده دریافت نشده است</p></div>
        </div>
        <button onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold"><RefreshCw size={14} /> تازه‌سازی</button>
      </header>

      <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-6 text-amber-900">
        این موارد نباید دوباره ارسال شوند مگر اینکه رد قطعی درخواست توسط سرویس‌دهنده اثبات شده باشد. تأیید پذیرش باعث کسر اعتبار رزروشده می‌شود؛ تأیید رد قطعی باعث آزادسازی آن خواهد شد. هر تصمیم باید مستند باشد.
      </p>
      {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}

      {loading ? <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">در حال دریافت…</p>
        : rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">پیامک مبهمی در صف بررسی وجود ندارد.</p>
        : rows.map(row => {
          const key = String(row.SmsMessageId);
          const value = decisions[key] || { evidence: "", providerMessageId: row.ProviderMessageId || "" };
          return <article key={key} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><bdi dir="ltr" className="text-sm font-bold">SMS #{key}</bdi><p className="mt-1 text-xs text-slate-500">Tenant: {row.TenantId} · {row.ProviderCode || "Provider نامشخص"}</p></div>
              <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">نیازمند بررسی</span>
            </div>
            <div className="grid gap-2 text-xs sm:grid-cols-3">
              <p>موبایل: <bdi dir="ltr">{row.Mobile}</bdi></p>
              <p>هزینه Tenant: {money(row.TenantChargeToman)}</p>
              <p>زمان شروع ارسال: {date(row.SubmissionStartedAt)}</p>
            </div>
            <p className="whitespace-pre-wrap break-words rounded-xl bg-slate-50 p-3 text-sm leading-6">{row.Message}</p>
            {row.WalletLastError && <p className="break-words text-xs text-rose-700">{row.WalletLastError}</p>}
            <label className="block text-xs font-medium">شناسه پیام سرویس‌دهنده (در صورت پذیرش)
              <input value={value.providerMessageId} onChange={e => setDecisions(s => ({ ...s, [key]: { ...value, providerMessageId: e.target.value } }))} maxLength={150} dir="ltr" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            </label>
            <label className="block text-xs font-medium">مدرک تعیین تکلیف (اجباری)
              <textarea value={value.evidence} onChange={e => setDecisions(s => ({ ...s, [key]: { ...value, evidence: e.target.value } }))} maxLength={1000} rows={2} placeholder="شماره تیکت پشتیبانی، شناسه گزارش یا توضیح مستند بررسی" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" />
            </label>
            <div className="flex flex-wrap gap-2">
              <button disabled={Boolean(busy)} onClick={() => void decide(row, "ConfirmAccepted")} className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50"><CheckCircle2 size={14} /> تأیید پذیرش و کسر اعتبار</button>
              <button disabled={Boolean(busy)} onClick={() => void decide(row, "ConfirmRejected")} className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-700 disabled:opacity-50"><XCircle size={14} /> تأیید رد و آزادسازی اعتبار</button>
              {busy === key && <span className="self-center text-xs text-slate-500">در حال ثبت…</span>}
            </div>
          </article>;
        })}
    </section>
  </main>;
}
