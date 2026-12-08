"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, RefreshCw, LogOut } from "lucide-react";
type Payment = { paymentTransactionId: string; tenantId: string; tenantName: string; subscriptionId: string; subscriptionStatus: string; startsAt: string; endsAt: string; planName: string; amount: number; actualPaidAmount: number | null; status: string; gateway: string; gatewayTransactionId: string; paidAt: string | null; createdAt: string; hasReceipt: boolean; receiptUploadedAt: string | null; receiptFileName: string; receiptNote: string };
const money = (n: number) => new Intl.NumberFormat("fa-IR").format(n) + " تومان";
const label: Record<string, string> = { Pending: "در انتظار بررسی", Paid: "پرداخت‌شده", Failed: "ناموفق", Refunded: "بازپرداخت‌شده" };
export default function PaymentsPage() {
    const router = useRouter(); const [token] = useState(() => typeof window === "undefined" ? "" : sessionStorage.getItem("repairMasterAccessToken") ?? "");
    const [items, setItems] = useState<Payment[]>([]); const [status, setStatus] = useState("Pending"); const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(""); const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [effectiveStartsAt, setEffectiveStartsAt] = useState<Record<string, string>>({});
    const load = useCallback(async (accessToken: string, filter: string) => { setLoading(true); setError(""); try { const r = await fetch(`/api/admin/payments?status=${filter}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" }); const data = await r.json(); if (r.status === 401 || r.status === 403) { if (r.status === 401) { sessionStorage.removeItem("repairMasterAccessToken"); router.replace("/login"); return; } setError(data.error || "دسترسی مدیر سیستم لازم است."); return; } if (!r.ok) { setError(data.error || "دریافت پرداخت‌ها انجام نشد."); return; } setItems(data.payments); } catch { setError("ارتباط با سرور برقرار نشد."); } finally { setLoading(false); } }, [router]);
    useEffect(() => { if (!token) { router.replace("/login"); return; } let cancelled = false; async function fetchPayments() { setLoading(true); setError(""); try { const response = await fetch(`/api/admin/payments?status=${status}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }); const data = await response.json(); if (cancelled) return; if (response.status === 401) { sessionStorage.removeItem("repairMasterAccessToken"); router.replace("/login"); return; } if (response.status === 403) { setError(data.error || "دسترسی مدیر سیستم لازم است."); return; } if (!response.ok) { setError(data.error || "دریافت پرداخت‌ها انجام نشد."); return; } setItems(data.payments); } catch { if (!cancelled) { setError("ارتباط با سرور برقرار نشد."); } } finally { if (!cancelled) { setLoading(false); } } } void fetchPayments(); return () => { cancelled = true; }; }, [token, status, router]);
    async function viewReceipt(p: Payment) {
        try {
            const response = await fetch(`/api/admin/payments/${encodeURIComponent(p.paymentTransactionId)}/receipt`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
            if (!response.ok) { const data = await response.json().catch(() => ({})); setError(data.error || "دریافت رسید ممکن نشد."); return; }
            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            window.open(url, "_blank", "noopener,noreferrer");
            window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch { setError("دریافت رسید ممکن نشد."); }
    }
    async function decide(p: Payment, next: "Paid" | "Failed") {
        const extra = next === "Paid" ? prompt("شناسه تراکنش پرداخت (در صورت وجود) را وارد کنید:") : "";
        if (next === "Paid" && extra === null) return;
        const localStart = next === "Paid" ? (effectiveStartsAt[p.paymentTransactionId] || "").trim() : "";
        let startsAt: string | undefined;
        if (localStart) {
            const parsed = new Date(localStart);
            if (Number.isNaN(parsed.getTime())) { setError("تاریخ شروع مؤثر معتبر نیست."); return; }
            startsAt = parsed.toISOString();
        }
        const confirmation = next === "Paid"
            ? (startsAt ? "پرداخت تأیید و اشتراک از تاریخ انتخاب‌شده فعال یا رزرو شود؟" : "پرداخت تأیید و اشتراک طبق زمان‌بندی خودکار فعال یا رزرو شود؟")
            : "پرداخت ناموفق ثبت و سفارش لغو شود؟";
        if (!confirm(confirmation)) return;
        setBusy(p.paymentTransactionId); setError(""); setNotice("");
        try {
            const r = await fetch("/api/admin/payments", {
                method: "PATCH",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    paymentTransactionId: p.paymentTransactionId,
                    status: next,
                    gatewayTransactionId: extra || "",
                    ...(startsAt ? { startsAt } : {}),
                }),
            });
            const data = await r.json();
            if (!r.ok) { setError(data.error || "عملیات انجام نشد."); return; }
            setNotice(next === "Paid"
                ? `پرداخت تأیید شد. شروع اشتراک: ${new Date(data.payment.startsAt).toLocaleString("fa-IR")}`
                : "پرداخت ناموفق ثبت شد و سفارش لغو شد.");
            setEffectiveStartsAt(current => { const updated = { ...current }; delete updated[p.paymentTransactionId]; return updated; });
            await load(token, status);
        } catch { setError("ارتباط با سرور برقرار نشد."); }
        finally { setBusy(""); }
    }
    async function logout() { try { await fetch("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }); } catch { } finally { sessionStorage.removeItem("repairMasterAccessToken"); router.replace("/login"); } }
    return <main className="tenant-page" dir="rtl"><header className="tenant-topbar"><button className="tenant-back" onClick={() => router.push("/")}><ArrowRight size={17} /> داشبورد</button><div className="tenant-brand"><span>RM</span><strong>بررسی پرداخت‌ها</strong></div><button className="tenant-logout" onClick={logout}><LogOut size={16} /> خروج</button></header><section className="tenant-content">
        <div className="tenant-heading"><div className="tenant-title-icon"><CheckCircle2 size={22} /></div><div><h1>پرداخت و فعال‌سازی اشتراک</h1><p>پرداخت‌های دستی را بررسی کنید؛ می‌توانید تاریخ شروع مؤثر را تعیین کنید یا زمان‌بندی خودکار را نگه دارید.</p></div><button className="tenant-refresh" onClick={() => void load(token, status)} disabled={loading}><RefreshCw size={16} /> بروزرسانی</button></div>
        <div className="tenant-toolbar"><label className="tenant-search">وضعیت <select value={status} onChange={e => setStatus(e.target.value)}><option value="Pending">در انتظار بررسی</option><option value="Paid">پرداخت‌شده</option><option value="Failed">ناموفق</option><option value="Refunded">بازپرداخت‌شده</option><option value="all">همه</option></select></label><span className="tenant-count">{new Intl.NumberFormat("fa-IR").format(items.length)} پرداخت</span></div>
        {error && <div className="tenant-error" role="alert">{error}</div>}{notice && <div className="tenant-success" role="status">{notice}</div>}
        <section className="tenant-table-wrap">{loading ? <div className="tenant-state">در حال دریافت اطلاعات...</div> : items.length === 0 ? <div className="tenant-state">پرداختی برای این فیلتر وجود ندارد.</div> : <table className="tenant-table"><thead><tr><th>کسب‌وکار</th><th>پلن</th><th>تاریخ سفارش</th><th>مبلغ پلن</th><th>مبلغ واریزی</th><th>وضعیت</th><th>شناسه پرداخت</th><th>رسید</th><th>عملیات</th></tr></thead><tbody>{items.map(p => <tr key={p.paymentTransactionId}><td>{p.tenantName}<small>Tenant #{p.tenantId}</small></td><td>{p.planName}</td><td>{new Date(p.createdAt).toLocaleDateString("fa-IR")}</td><td>{money(p.amount)}</td><td>{p.actualPaidAmount == null ? "ثبت نشده" : money(p.actualPaidAmount)}</td><td><span className={`tenant-status ${p.status === "Paid" ? "is-active" : "is-suspended"}`}>{label[p.status] || p.status}</span></td><td>{p.gatewayTransactionId || "—"}</td><td>{p.hasReceipt ? <div><button className="tenant-refresh" onClick={() => void viewReceipt(p)}>مشاهده رسید</button><small>{p.receiptUploadedAt ? new Date(p.receiptUploadedAt).toLocaleString("fa-IR") : ""}</small>{p.receiptNote && <small>{p.receiptNote}</small>}</div> : <span className="tenant-note">ثبت نشده</span>}</td><td>{p.status === "Pending" ? <div className="payment-actions"><label className="grid gap-1 text-xs text-slate-600">تاریخ شروع مؤثر (اختیاری)<input type="datetime-local" value={effectiveStartsAt[p.paymentTransactionId] || ""} onChange={event => setEffectiveStartsAt(current => ({ ...current, [p.paymentTransactionId]: event.target.value }))} className="min-w-48 rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs" /><small className="text-slate-400">خالی = ادامه اشتراک فعال؛ در مهلت سه‌روزه از پایان اشتراک قبلی؛ در غیر این صورت زمان تأیید پرداخت</small></label><button className="tenant-primary" disabled={Boolean(busy) || (p.gateway === "Manual" && !p.hasReceipt)} title={p.gateway === "Manual" && !p.hasReceipt ? "ابتدا باید کاربر رسید را ارسال کند." : undefined} onClick={() => void decide(p, "Paid")}>{busy === p.paymentTransactionId ? "در حال ثبت..." : "تأیید و فعال‌سازی"}</button><button className="tenant-cancel" disabled={Boolean(busy)} onClick={() => void decide(p, "Failed")}>ناموفق</button></div> : "—"}</td></tr>)}</tbody></table>}</section>
        <p className="tenant-note">تاریخ شروع اختیاری است. در صورت خالی بودن، اشتراک بعد از اشتراک فعال فعلی شروع می‌شود؛ اگر اشتراک فعالی وجود نداشته باشد، زمان تأیید پرداخت مبنا خواهد بود. تاریخ انتخابی نباید با دوره اشتراک دیگری هم‌پوشانی داشته باشد. تغییر تاریخ مؤثر در سوابق رویدادهای سیستم ثبت می‌شود. این صفحه جایگزین بررسی مستقل پرداخت دستی نیست.</p>
    </section></main>;
}
