"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, RefreshCw, ShoppingCart, LogOut } from "lucide-react";
type Plan = { subscriptionPlanId: string; name: string; description: string; price: number; discountPercent: number; effectivePrice: number; durationDays: number; maxBranches: number; maxUsers: number; maxSmsPerMonth: number; maxImagesPerPeriod: number; isTrial: boolean };
type Order = { subscriptionId: string; status: string; startsAt: string; endsAt: string; price: number; createdAt: string; planName: string; paymentTransactionId: string | null; paymentStatus: string | null; gateway?: string | null; paidAt: string | null; receiptUploadedAt: string | null; receiptFileName: string | null; receiptNote: string | null };
const money = (n: number) => new Intl.NumberFormat("fa-IR").format(n) + " تومان";
const num = (n: number) => new Intl.NumberFormat("fa-IR").format(n);
const statuses: Record<string, string> = { PendingPayment: "در انتظار پرداخت", PendingApproval: "در انتظار تأیید مدیر", Reserved: "رزرو شده", Active: "فعال", Expired: "منقضی", Cancelled: "لغوشده" };
export default function SubscriptionPage() {
    const router = useRouter(); const [token] = useState(() => typeof window === "undefined" ? "" : sessionStorage.getItem("repairMasterAccessToken") ?? "");
    const [plans, setPlans] = useState<Plan[]>([]); const [currentTime, setCurrentTime] = useState(0); const [orders, setOrders] = useState<Order[]>([]); const [tenant, setTenant] = useState<{ name: string; status: string } | null>(null);
    const [loading, setLoading] = useState(true); const [busy, setBusy] = useState(""); const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [receiptFiles, setReceiptFiles] = useState<Record<string, File>>({}); const [receiptNotes, setReceiptNotes] = useState<Record<string, string>>({});
    const load = useCallback(async () => {
        if (!token) return; setLoading(true); setError(""); try {
            const headers = { Authorization: `Bearer ${token}` };
            const [p, o] = await Promise.all([fetch("/api/available-plans", { headers, cache: "no-store" }), fetch("/api/subscription-orders", { headers, cache: "no-store" })]);
            const pr = await p.json(), or = await o.json();
            if ([p.status, o.status].some(s => s === 401 || s === 403)) { if (p.status === 401 || o.status === 401) { sessionStorage.removeItem("repairMasterAccessToken"); router.replace("/owner-login"); return; } setError(pr.error || or.error || "دسترسی مالک کسب‌وکار لازم است."); return; }
            if (!p.ok || !o.ok) { setError(pr.error || or.error || "دریافت اطلاعات اشتراک انجام نشد."); return; }
            setPlans(pr.plans); setOrders(or.orders); setTenant(or.tenant);
        } catch { setError("ارتباط با سرور برقرار نشد."); } finally { setLoading(false); }
    }, [token, router]);
    useEffect(() => {
        const updateTime = () => setCurrentTime(Date.now());
        updateTime();
        const interval = window.setInterval(updateTime, 30000);
        return () => window.clearInterval(interval);
    }, []);
    useEffect(() => { if (!token) { router.replace("/owner-login"); return; } void load(); }, [token, load, router]);
    const pendingSubscriptionOrder = orders.find(o => o.status === "PendingApproval" || (o.status === "PendingPayment" && o.paymentStatus === "Pending" && o.gateway === "Manual")) ?? null;
    async function order(plan: Plan) { if (pendingSubscriptionOrder) { setError("یک درخواست اشتراک باز و تعیین‌تکلیف‌نشده دارید. ابتدا وضعیت همان درخواست را مشخص کنید."); return; } if (!confirm(`سفارش پلن «${plan.name}» به مبلغ ${money(plan.effectivePrice)} ثبت شود؟`)) return; setBusy(plan.subscriptionPlanId); setError(""); setNotice(""); try { const r = await fetch("/api/subscription-orders", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ subscriptionPlanId: plan.subscriptionPlanId }) }); const data = await r.json(); if (!r.ok) { if (r.status === 409) await load(); setError(data.error || "ثبت سفارش انجام نشد."); return; } setNotice(data.order.status === "PendingApproval" ? "درخواست پلن آزمایشی ثبت شد و پس از بررسی مدیر سیستم اعلام نتیجه می‌شود." : "سفارش ثبت شد و تا تأیید پرداخت، اشتراک فعال نمی‌شود."); await load(); } catch { setError("ارتباط با سرور برقرار نشد."); } finally { setBusy(""); } }
    async function deletePendingOrder(subscriptionId: string) {
        if (!confirm("این سفارش پرداخت‌نشده حذف شود؟ پس از حذف می‌توانید پلن دیگری انتخاب کنید.")) return;
        setBusy(`delete:${subscriptionId}`); setError(""); setNotice("");
        try {
            const response = await fetch(`/api/subscription-orders/${subscriptionId}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) { setError(result.error || "حذف سفارش انجام نشد."); return; }
            setNotice("سفارش پرداخت‌نشده حذف شد. اکنون می‌توانید پلن دیگری انتخاب کنید.");
            await load();
        } catch { setError("ارتباط با سرور برقرار نشد."); }
        finally { setBusy(""); }
    }
    async function uploadReceipt(paymentId: string) {
        const file = receiptFiles[paymentId];
        if (!file) { setError("ابتدا فایل رسید را انتخاب کنید."); return; }
        const form = new FormData();
        form.set("paymentTransactionId", paymentId);
        form.set("receipt", file);
        form.set("note", receiptNotes[paymentId] || "");
        setBusy(paymentId); setError(""); setNotice("");
        try {
            const response = await fetch("/api/subscription-orders/receipt", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
            const result = await response.json();
            if (!response.ok) { setError(result.error || "ارسال رسید انجام نشد."); return; }
            setNotice("رسید ارسال شد. پس از بررسی مدیر سیستم، اشتراک به‌صورت خودکار فعال می‌شود.");
            setReceiptFiles(old => { const next = { ...old }; delete next[paymentId]; return next; });
            await load();
        } catch { setError("ارتباط با سرور برقرار نشد."); }
        finally { setBusy(""); }
    }
    const hasActivePlan = orders.some(o => (o.status === "Active" || o.status === "Reserved") && new Date(o.startsAt).getTime() <= currentTime && new Date(o.endsAt).getTime() > currentTime);
    async function logout() { try { await fetch("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }); } catch { } finally { sessionStorage.removeItem("repairMasterAccessToken"); router.replace("/login"); } }
    return <main className="tenant-page" dir="rtl"><header className="tenant-topbar"><button className="tenant-back" onClick={() => router.push("/workspace")}><ArrowRight size={17} /> داشبورد</button><div className="tenant-brand"><span>RM</span><strong>اشتراک کسب‌وکار</strong></div><button className="tenant-logout" onClick={logout}><LogOut size={16} /> خروج</button></header>
        <section className="tenant-content"><div className="tenant-heading"><div className="tenant-title-icon"><ShoppingCart size={22} /></div><div><h1>پلن‌ها و سفارش‌های من</h1><p>{tenant ? tenant.name : "مدیریت اشتراک کسب‌وکار"}</p></div><button className="tenant-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={16} /> بروزرسانی</button>{hasActivePlan && <button className="tenant-primary" onClick={() => router.push("/workspace")}>ورود به پنل کسب‌وکار</button>}</div>
            {error && <div className="tenant-error" role="alert">{error}</div>}{notice && <div className="tenant-success" role="status">{notice}</div>}
            <h2 className="subscription-section-title">روش پرداخت</h2><section className="tenant-panel" style={{ padding: 16, marginBottom: 18 }}><label style={{ display: "flex", gap: 10, alignItems: "center" }}><input type="radio" checked readOnly /> پرداخت دستی با واریز بانکی و ارسال رسید</label><label style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 10, opacity: 0.55 }}><input type="radio" disabled /> پرداخت آنلاین با درگاه <span className="tenant-status is-pending">به‌زودی</span></label><p className="tenant-note">درگاه آنلاین هنوز متصل نیست. تا آن زمان، رسید را ارسال کنید و منتظر بررسی بمانید.</p></section><h2 className="subscription-section-title">پلن‌های قابل سفارش</h2>{pendingSubscriptionOrder && <div className="tenant-error" role="status">یک درخواست اشتراک باز و تعیین‌تکلیف‌نشده برای شما ثبت شده است. ابتدا باید رسید آن بررسی یا درخواست آزمایشی تأیید/رد شود.</div>}
            {loading ? <div className="tenant-state">در حال دریافت اطلاعات...</div> : plans.length === 0 ? <div className="tenant-state">در حال حاضر پلن فعالی برای سفارش وجود ندارد.</div> : <div className="subscription-plan-grid">{plans.map(p => <article className="subscription-plan-card" key={p.subscriptionPlanId}><h3>{p.name}</h3><p>{p.description || "پلن اشتراک کسب‌وکار"}</p><strong className="subscription-price">{p.discountPercent>0?<><del>{money(p.price)}</del><br/>{money(p.effectivePrice)} <small>با {num(p.discountPercent)}٪ تخفیف</small></>:money(p.effectivePrice)}</strong><span className="subscription-duration">{num(p.durationDays)} روز اعتبار</span><ul><li>{num(p.maxBranches)} شعبه</li><li>{num(p.maxUsers)} کاربر</li><li>{num(p.maxSmsPerMonth)} پیامک ماهانه</li><li>{p.maxImagesPerPeriod===0?"تصاویر نامحدود":`${num(p.maxImagesPerPeriod)} تصویر در هر دوره اشتراک`}</li></ul><button className="tenant-primary" disabled={Boolean(busy) || Boolean(pendingSubscriptionOrder)} onClick={() => void order(p)}>{busy === p.subscriptionPlanId ? "در حال ثبت..." : pendingSubscriptionOrder ? "ابتدا درخواست قبلی را تعیین تکلیف کنید" : p.isTrial ? "درخواست پلن آزمایشی" : "ثبت سفارش پلن"}</button></article>)}</div>}
            <h2 className="subscription-section-title">سوابق سفارش</h2>
            {loading ? <div className="tenant-state">در حال دریافت...</div> : orders.length === 0 ? <div className="tenant-state">هنوز سفارشی ثبت نشده است.</div> : <>
              <div className="subscription-orders-mobile">{orders.map(o => <article className="subscription-order-card" key={o.subscriptionId}>
                <div className="subscription-order-card-head"><strong>{o.planName}</strong><span className={`tenant-status ${o.status === "Active" ? "is-active" : o.status === "PendingPayment" || o.status === "PendingApproval" ? "is-pending" : "is-suspended"}`}>{statuses[o.status] || o.status}</span></div>
                <div className="subscription-order-meta"><span>تاریخ سفارش</span><strong>{new Date(o.createdAt).toLocaleDateString("fa-IR")}</strong><span>مبلغ</span><strong>{money(o.price)}</strong><span>اعتبار تا</span><strong>{o.status === "Active" || o.status === "Reserved" ? new Date(o.endsAt).toLocaleDateString("fa-IR") : "—"}</strong></div>
                <div className="subscription-order-payment"><span>وضعیت پرداخت: </span><strong>{o.paymentStatus === "Paid" ? "پرداخت‌شده" : o.paymentStatus === "Pending" ? "در انتظار بررسی" : o.paymentStatus === "Failed" ? "ناموفق" : o.paymentStatus || "—"}</strong>
                  {o.receiptUploadedAt && <p className="tenant-note">رسید ارسال شده: {new Date(o.receiptUploadedAt).toLocaleDateString("fa-IR")}</p>}
                  {!o.receiptUploadedAt && o.paymentStatus === "Pending" && o.paymentTransactionId && <div className="subscription-order-upload">
                    <label>فایل رسید<input type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf" onChange={e=>{const file=e.target.files?.[0];if(file)setReceiptFiles(old=>({...old,[o.paymentTransactionId!]:file}))}} /></label>
                    <input value={receiptNotes[o.paymentTransactionId]||""} maxLength={500} placeholder="توضیح (اختیاری)" onChange={e=>setReceiptNotes(old=>({...old,[o.paymentTransactionId!]:e.target.value}))}/>
                    <button className="tenant-primary" disabled={Boolean(busy)||!receiptFiles[o.paymentTransactionId]} onClick={()=>void uploadReceipt(o.paymentTransactionId!)}>{busy===o.paymentTransactionId?"در حال ارسال...":"ارسال رسید"}</button>
                  </div>}
                </div>
                {o.status === "PendingPayment" && o.paymentStatus === "Pending" && o.gateway === "Manual" && <button className="subscription-order-delete" disabled={Boolean(busy)} onClick={()=>void deletePendingOrder(o.subscriptionId)}>{busy===`delete:${o.subscriptionId}`?"در حال حذف...":"حذف سفارش پرداخت‌نشده"}</button>}
              </article>)}</div>
              <section className="tenant-table-wrap subscription-orders-desktop"><table className="tenant-table"><thead><tr><th>پلن</th><th>تاریخ سفارش</th><th>مبلغ</th><th>وضعیت سفارش</th><th>وضعیت پرداخت و رسید</th><th>اعتبار تا</th><th>عملیات</th></tr></thead><tbody>{orders.map(o=><tr key={o.subscriptionId}><td>{o.planName}</td><td>{new Date(o.createdAt).toLocaleDateString("fa-IR")}</td><td>{money(o.price)}</td><td><span className={`tenant-status ${o.status==="Active"?"is-active":"is-suspended"}`}>{statuses[o.status]||o.status}</span></td><td>{o.paymentStatus==="Paid"?"پرداخت‌شده":o.paymentStatus==="Pending"?<>{o.receiptUploadedAt?<p className="tenant-note">رسید ارسال شده: {new Date(o.receiptUploadedAt).toLocaleDateString("fa-IR")}</p>:o.paymentTransactionId?<div style={{display:"grid",gap:8,minWidth:220,marginTop:8}}><input type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf" onChange={e=>{const file=e.target.files?.[0];if(file)setReceiptFiles(old=>({...old,[o.paymentTransactionId!]:file}))}}/><input value={receiptNotes[o.paymentTransactionId]||""} maxLength={500} placeholder="توضیح (اختیاری)" onChange={e=>setReceiptNotes(old=>({...old,[o.paymentTransactionId!]:e.target.value}))}/><button className="tenant-primary" disabled={Boolean(busy)||!receiptFiles[o.paymentTransactionId]} onClick={()=>void uploadReceipt(o.paymentTransactionId!)}>{busy===o.paymentTransactionId?"در حال ارسال...":"ارسال رسید"}</button></div>:null}</>:o.paymentStatus==="Failed"?"ناموفق":o.paymentStatus||"—"}</td><td>{o.status==="Active"||o.status==="Reserved"?new Date(o.endsAt).toLocaleDateString("fa-IR"):"—"}</td><td>{o.status==="PendingPayment"&&o.paymentStatus==="Pending"&&o.gateway==="Manual"?<button className="subscription-order-delete" disabled={Boolean(busy)} onClick={()=>void deletePendingOrder(o.subscriptionId)}>{busy===`delete:${o.subscriptionId}`?"در حال حذف...":"حذف سفارش"}</button>:"—"}</td></tr>)}</tbody></table></section>
            </>}
            <p className="tenant-note">پلن آزمایشی پس از بررسی سابقه و تأیید مدیر سیستم فعال می‌شود. پلن‌های پولی پس از ارسال رسید و تأیید مدیر سیستم، به‌صورت خودکار فعال یا رزرو می‌شوند. درگاه آنلاین فعلاً غیرفعال است.</p></section></main>;
}
