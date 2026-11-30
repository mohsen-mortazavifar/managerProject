"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { ArrowRight, CheckCircle, Gift, RefreshCw, Wallet, XCircle } from "lucide-react";

type TopUp = {
  SmsTopUpRequestId: string;
  TenantId: string;
  TenantName: string;
  TenantCode: string;
  amountToman: string;
  TrackingNumber: string | null;
  Status: string;
  TenantDescription: string | null;
  AdminDescription: string | null;
  CreatedAt: string;
  ReceiptUploadedAt?: string | null;
};
type Tariff = {
  Scope: string;
  tenantId: string | null;
  Encoding: string;
  pricePerSegmentToman: string;
  Version: string;
  ValidFrom: string;
  ValidTo: string | null;
};

const date = (value: string) => new Date(value).toLocaleString("fa-IR");
const money = (value: string) => new Intl.NumberFormat("fa-IR").format(BigInt(value || 0)) + " تومان";
const getAccessToken = () => sessionStorage.getItem("repairMasterAccessToken");

export default function AdminSmsWalletPage() {
  const router = useRouter();
  const [requests, setRequests] = useState<TopUp[]>([]);
  const [tariffs, setTariffs] = useState<Tariff[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [scope, setScope] = useState<"Base" | "Tenant">("Base");
  const [tenantId, setTenantId] = useState("");
  const [encoding, setEncoding] = useState<"GSM7" | "UCS2">("GSM7");
  const [price, setPrice] = useState("");
  const [version, setVersion] = useState("sms-tariff-v1");

  const [bonusTenantId, setBonusTenantId] = useState("");
  const [bonusAmount, setBonusAmount] = useState("");
  const [bonusDescription, setBonusDescription] = useState("");
  const [bonusIdempotencyKey, setBonusIdempotencyKey] = useState("");

  const load = useCallback(async () => {
    const accessToken = getAccessToken();
    if (!accessToken) { router.replace("/login"); return; }
    setLoading(true); setError("");
    try {
      const headers = { Authorization: `Bearer ${accessToken}` };
      const [requestResponse, tariffResponse] = await Promise.all([
        fetch("/api/admin/sms-wallet/topups?status=Pending", { headers, cache: "no-store" }),
        fetch("/api/admin/sms-wallet/tariffs", { headers, cache: "no-store" }),
      ]);
      const [requestData, tariffData] = await Promise.all([requestResponse.json(), tariffResponse.json()]);
      if (requestResponse.status === 401 || requestResponse.status === 403 ||
          tariffResponse.status === 401 || tariffResponse.status === 403) {
        setError("دسترسی مدیر سیستم لازم است.");
        return;
      }
      if (!requestResponse.ok) throw new Error(requestData.error || "دریافت درخواست‌های شارژ ناموفق بود.");
      if (!tariffResponse.ok) throw new Error(tariffData.error || "دریافت تعرفه‌ها ناموفق بود.");
      setRequests(requestData.requests || []);
      setTariffs(tariffData.tariffs || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ارتباط با سرور برقرار نشد.");
    } finally { setLoading(false); }
  }, [router]);

  useEffect(() => { const id = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(id); }, [load]);

  async function decide(item: TopUp, decision: "Approve" | "Reject") {
    const title = decision === "Approve" ? "تأیید" : "رد";
    if (!confirm(`درخواست شارژ ${money(item.amountToman)} برای «${item.TenantName}» ${title} شود؟`)) return;
    const accessToken = getAccessToken();
    if (!accessToken) { router.replace("/login"); return; }
    setBusy(item.SmsTopUpRequestId); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/sms-wallet/topups/${item.SmsTopUpRequestId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ decision }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "ثبت تصمیم انجام نشد.");
      setNotice(decision === "Approve" ? "درخواست تأیید و اعتبار خریداری‌شده شارژ شد." : "درخواست شارژ رد شد.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ثبت تصمیم ناموفق بود.");
    } finally { setBusy(""); }
  }

  async function saveTariff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const accessToken = getAccessToken();
    if (!accessToken) { router.replace("/login"); return; }
    const normalized = price.replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[٬,\s]/g, "");
    if (!/^\d{1,15}$/.test(normalized) || (scope === "Tenant" && !/^\d+$/.test(tenantId))) {
      setError("مبلغ یا شناسه تعمیرگاه معتبر نیست.");
      return;
    }
    setBusy("tariff"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/sms-wallet/tariffs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ scope, tenantId: scope === "Tenant" ? tenantId : undefined, encoding, pricePerSegmentToman: normalized, version }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "ثبت تعرفه ناموفق بود.");
      setNotice("تعرفه جدید ثبت شد. پیامک‌های بعدی با نسخه جدید قیمت‌گذاری می‌شوند.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ثبت تعرفه ناموفق بود.");
    } finally { setBusy(""); }
  }

  async function grantBonus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const accessToken = getAccessToken();
    if (!accessToken) { router.replace("/login"); return; }
    const normalized = bonusAmount.replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[٬,\s]/g, "");
    if (!/^\d{1,19}$/.test(bonusTenantId) || !/^[1-9]\d{0,14}$/.test(normalized)) {
      setError("شناسه تعمیرگاه یا مبلغ اعتبار هدیه معتبر نیست.");
      return;
    }
    const requestKey = bonusIdempotencyKey || `admin-${crypto.randomUUID()}`;
    setBonusIdempotencyKey(requestKey);
    setBusy("bonus"); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/admin/sms-wallet/${bonusTenantId}/bonus`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({
          amountToman: normalized,
          description: bonusDescription,
          idempotencyKey: requestKey,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "اعطای اعتبار هدیه ناموفق بود.");
      setBonusAmount(""); setBonusDescription(""); setBonusIdempotencyKey("");
      setNotice("اعتبار هدیه با موفقیت ثبت شد.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "اعطای اعتبار هدیه ناموفق بود.");
    } finally { setBusy(""); }
  }

  return <main className="tenant-page" dir="rtl">
    <header className="tenant-topbar">
      <button className="tenant-back" onClick={() => router.push("/admin")}><ArrowRight size={17} /> پنل مدیریت</button>
      <div className="tenant-brand"><span>RM</span><strong>مدیریت کیف پول پیامک</strong></div>
      <div className="flex items-center gap-2">
        <button className="tenant-back" onClick={() => router.push("/admin/sms-reconciliation")}>ارسال‌های مبهم</button>
        <button className="tenant-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={16} /> بروزرسانی</button>
      </div>
    </header>
    <section className="tenant-content space-y-5">
      <div className="tenant-heading"><div className="tenant-title-icon"><Wallet size={22} /></div><div><h1>کیف پول و تعرفه پیامک</h1><p>درخواست شارژ، تعرفه پایه، تعرفه اختصاصی و اعتبار هدیه</p></div></div>
      {error && <div className="tenant-error" role="alert">{error}</div>}
      {notice && <div className="tenant-success" role="status">{notice}</div>}

      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">درخواست‌های شارژ در انتظار بررسی ({requests.length})</h2>
        {loading ? <div className="tenant-state">در حال دریافت اطلاعات...</div> : requests.length === 0 ? <div className="tenant-state">درخواست در انتظاری وجود ندارد.</div> :
          <div className="space-y-3">{requests.map(item => <article key={item.SmsTopUpRequestId} className="rounded-xl border border-slate-200 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><b className="text-sm">{item.TenantName}</b><p className="mt-1 text-[11px] text-slate-500">کد: {item.TenantCode} · شناسه: {item.TenantId}</p></div>
              <bdi dir="ltr" className="text-sm font-bold">{money(item.amountToman)}</bdi>
            </div>
            <p className="mt-2 text-xs text-slate-600">شماره پیگیری: {item.TrackingNumber || "—"}</p>
            {item.TenantDescription && <p className="mt-1 text-xs text-slate-600">توضیحات: {item.TenantDescription}</p>}
            <p className="mt-1 text-[10px] text-slate-400">{date(item.CreatedAt)}</p>
            {item.ReceiptUploadedAt && <a href={`/api/admin/sms-wallet/topups/${item.SmsTopUpRequestId}/receipt`} target="_blank" rel="noreferrer" className="mt-2 inline-flex rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-800">مشاهده رسید پرداخت · {date(item.ReceiptUploadedAt)}</a>}
            <div className="mt-3 flex gap-2">
              <button disabled={Boolean(busy)} onClick={() => void decide(item, "Approve")} className="tenant-primary"><CheckCircle size={14} /> {busy === item.SmsTopUpRequestId ? "در حال ثبت..." : "تأیید و شارژ"}</button>
              <button disabled={Boolean(busy)} onClick={() => void decide(item, "Reject")} className="tenant-back"><XCircle size={14} /> رد</button>
            </div>
          </article>)}</div>}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <form onSubmit={saveTariff} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
          <h2 className="text-sm font-bold">تعریف تعرفه پیامک</h2>
          <label className="block text-xs">نوع تعرفه
            <select value={scope} onChange={e => setScope(e.target.value as "Base" | "Tenant")} className="mt-1 w-full rounded-xl border border-slate-200 bg-white p-2.5">
              <option value="Base">تعرفه پایه سامانه</option><option value="Tenant">تعرفه اختصاصی تعمیرگاه</option>
            </select>
          </label>
          {scope === "Tenant" && <label className="block text-xs">شناسه Tenant
            <input value={tenantId} onChange={e => setTenantId(e.target.value)} inputMode="numeric" className="mt-1 w-full rounded-xl border border-slate-200 p-2.5" required />
          </label>}
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs">Encoding
              <select value={encoding} onChange={e => setEncoding(e.target.value as "GSM7" | "UCS2")} className="mt-1 w-full rounded-xl border border-slate-200 bg-white p-2.5"><option value="GSM7">GSM-7</option><option value="UCS2">UCS-2</option></select>
            </label>
            <label className="text-xs">قیمت هر Segment (تومان)
              <input value={price} onChange={e => setPrice(e.target.value)} inputMode="numeric" className="mt-1 w-full rounded-xl border border-slate-200 p-2.5" required />
            </label>
          </div>
          <label className="block text-xs">نسخه تعرفه
            <input value={version} onChange={e => setVersion(e.target.value)} maxLength={50} className="mt-1 w-full rounded-xl border border-slate-200 p-2.5" required />
          </label>
          <button disabled={busy === "tariff"} className="tenant-primary">{busy === "tariff" ? "در حال ثبت..." : "ثبت تعرفه جدید"}</button>
        </form>

        <form onSubmit={grantBonus} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center gap-2"><Gift size={18} /><h2 className="text-sm font-bold">اعطای اعتبار هدیه</h2></div>
          <label className="block text-xs">شناسه Tenant
            <input value={bonusTenantId} onChange={e => { setBonusTenantId(e.target.value); setBonusIdempotencyKey(""); }} inputMode="numeric" className="mt-1 w-full rounded-xl border border-slate-200 p-2.5" required />
          </label>
          <label className="block text-xs">مبلغ هدیه (تومان)
            <input value={bonusAmount} onChange={e => { setBonusAmount(e.target.value); setBonusIdempotencyKey(""); }} inputMode="numeric" className="mt-1 w-full rounded-xl border border-slate-200 p-2.5" required />
          </label>
          <label className="block text-xs">توضیحات
            <textarea value={bonusDescription} onChange={e => { setBonusDescription(e.target.value); setBonusIdempotencyKey(""); }} maxLength={500} rows={2} className="mt-1 w-full rounded-xl border border-slate-200 p-2.5" />
          </label>
          <button disabled={busy === "bonus"} className="tenant-primary">{busy === "bonus" ? "در حال ثبت..." : "ثبت اعتبار هدیه"}</button>
        </form>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="mb-3 text-sm font-bold">تعرفه‌های ثبت‌شده</h2>
        {tariffs.length === 0 ? <p className="text-xs text-slate-500">تعرفه‌ای ثبت نشده است.</p> :
          <div className="overflow-x-auto"><table className="tenant-table"><thead><tr><th>دامنه</th><th>Tenant</th><th>Encoding</th><th>قیمت هر Segment</th><th>نسخه</th><th>از تاریخ</th><th>تا تاریخ</th></tr></thead><tbody>
            {tariffs.map((item, index) => <tr key={index}><td>{item.Scope === "Base" ? "پایه" : "اختصاصی"}</td><td>{item.tenantId || "—"}</td><td>{item.Encoding}</td><td>{money(item.pricePerSegmentToman)}</td><td>{item.Version}</td><td>{date(item.ValidFrom)}</td><td>{item.ValidTo ? date(item.ValidTo) : "فعال"}</td></tr>)}
          </tbody></table></div>}
      </section>
    </section>
  </main>;
}
