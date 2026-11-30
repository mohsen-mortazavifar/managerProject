"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, RefreshCw, ShieldAlert } from "lucide-react";

type ReviewSms = {
  SmsMessageId: number | string;
  TenantId: number | string;
  Mobile: string;
  Message: string;
  ProviderCode: string | null;
  ProviderMessageId: string | null;
  SubmissionState: number;
  DeliveryState: number;
  WalletState: number;
  TenantChargeToman: number | string | null;
  WalletLastError: string | null;
  SubmissionStartedAt: string | null;
  CreatedAt: string;
};

const money = (value: number | string | null) =>
  value == null ? "—" : new Intl.NumberFormat("fa-IR").format(Number(value)) + " تومان";
const date = (value: string | null) => value
  ? new Intl.DateTimeFormat("fa-IR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value))
  : "—";

export default function SmsReconciliationPage() {
  const router = useRouter();
  const [rows, setRows] = useState<ReviewSms[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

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
      if (!response.ok) throw new Error(data.error || "دریافت وضعیت پیامک‌ها ناموفق بود.");
      setRows(data.data || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ارتباط با سرور برقرار نشد.");
    } finally { setLoading(false); }
  }, [router]);

  useEffect(() => { void load(); }, [load]);

  return <main className="tenant-page sms-reconciliation-page" dir="rtl">
    <section className="tenant-content sms-reconciliation-content">
      <header className="tenant-topbar sms-reconciliation-topbar">
        <div className="tenant-brand sms-reconciliation-brand">
          <span className="sms-reconciliation-mark">RM</span>
          <div><h1>وضعیت ارسال‌های نیازمند بررسی</h1><p>نتیجه ارسال و تحویل؛ تسویه خودکار توسط Worker انجام می‌شود</p></div>
        </div>
        <div className="sms-admin-actions">
          <button onClick={() => router.push("/admin/sms-wallet")} className="tenant-back"><ArrowRight size={15} /> کیف پول پیامک</button>
          <button onClick={() => void load()} disabled={loading} className="tenant-refresh"><RefreshCw size={14} /> تازه‌سازی</button>
        </div>
      </header>

      <div className="sms-reconciliation-warning" role="note">
        <ShieldAlert size={18} />
        <span>این صفحه فقط برای نظارت است و هیچ عملیات دستی روی وضعیت ارسال یا اعتبار انجام نمی‌دهد. هزینه فقط پس از تأیید تحویل توسط سرویس‌دهنده کسر می‌شود؛ پیامک ردشده یا تحویل‌نشده قطعی، اعتبارش آزاد می‌شود. در وضعیت مبهم، رزرو اعتبار حفظ می‌شود و ارسال مجدد انجام نمی‌گیرد.</span>
      </div>
      {error && <p role="alert" className="tenant-error">{error}</p>}

      {loading ? <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">در حال دریافت…</p>
        : rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">موردی در صف بررسی وجود ندارد.</p>
        : rows.map(row => {
          const key = String(row.SmsMessageId);
          return <article key={key} className="sms-review-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><bdi dir="ltr" className="text-sm font-bold">SMS #{key}</bdi><p className="mt-1 text-xs text-slate-500">Tenant: {row.TenantId} · {row.ProviderCode || "Provider نامشخص"}</p></div>
              <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">وضعیت ارسال / تحویل نامشخص</span>
            </div>
            <div className="sms-review-meta">
              <p>موبایل: <bdi dir="ltr">{row.Mobile}</bdi></p>
              <p>هزینه رزروشده: {money(row.TenantChargeToman)}</p>
              <p>زمان شروع ارسال: {date(row.SubmissionStartedAt)}</p>
            </div>
            <p className="sms-review-message">{row.Message}</p>
            {row.ProviderMessageId && <p className="text-xs text-slate-600">شناسه سرویس‌دهنده: <bdi dir="ltr">{row.ProviderMessageId}</bdi></p>}
            {row.WalletLastError && <p className="break-words text-xs text-rose-700">{row.WalletLastError}</p>}
          </article>;
        })}
    </section>
  </main>;
}
