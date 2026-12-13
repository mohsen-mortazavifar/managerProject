"use client";

import { FormEvent, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ArrowRight, Building2, CheckCircle2, KeyRound, LoaderCircle, Phone, ShieldCheck, UserRound } from "lucide-react";

type InvitationInfo = { businessName: string; roleName: string; mobile: string; fullName: string; challengeId?: string; expiresAt: string };
type ApiResult = {
  error?: string;
  message?: string;
  challengeId?: string;
  code?: string;
  previousTenantName?: string;
  invitation?: InvitationInfo;
};

export default function JoinWorkspacePage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const [invitation, setInvitation] = useState<InvitationInfo | null>(null);
  const [fullName, setFullName] = useState("");
  const [mobile, setMobile] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [activated, setActivated] = useState(false);
  const [transferRequired, setTransferRequired] = useState(false);
  const [previousTenantName, setPreviousTenantName] = useState("");
  const passwordPolicyValid = password.length >= 12 && password.length <= 1024 &&
    /[A-Za-z]/.test(password) && /[0-9]/.test(password) && /[!-/:-@[-`{-~]/.test(password);
  const passwordInputValid = password.length === 0 || (passwordPolicyValid && password === confirmPassword);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/auth/workspace-invitation/request?token=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async response => {
        const result = await response.json() as ApiResult;
        if (!response.ok) throw new Error(result.error || "دعوت‌نامه معتبر نیست.");
        if (!cancelled) {
          const value = result.invitation || null;
          setInvitation(value);
          if (value?.mobile) setMobile(value.mobile);
          if (value?.fullName) setFullName(value.fullName);
          if (value?.challengeId) setChallengeId(value.challengeId);
        }
      })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : "بررسی دعوت‌نامه انجام نشد."); });
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    if (!activated) return;
    const redirectTimer = window.setTimeout(() => {
      window.location.replace("https://repairs.onland.ir");
    }, 1200);
    return () => window.clearTimeout(redirectTimer);
  }, [activated]);

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setNotice(""); setTransferRequired(false); setBusy(true);
    try {
      const response = await fetch("/api/auth/workspace-invitation/request", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, mobile, fullName })
      });
      const result = await response.json() as ApiResult;
      if (!response.ok || !result.challengeId) throw new Error(result.error || "ارسال کد انجام نشد.");
      setChallengeId(result.challengeId);
      setNotice(result.message || "کد تأیید ارسال شد.");
    } catch (e) { setError(e instanceof Error ? e.message : "ارتباط با سرور برقرار نشد."); }
    finally { setBusy(false); }
  }

  async function verifyCode(event?: FormEvent<HTMLFormElement>, confirmTransfer = false) {
    event?.preventDefault();
    setError("");
    if (password && (!passwordPolicyValid || password !== confirmPassword)) {
      setError("رمز عبور باید حداقل ۱۲ کاراکتر و شامل حرف انگلیسی، عدد و نماد مانند @ باشد و تکرار آن صحیح باشد.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/auth/workspace-invitation/verify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, challengeId, mobile, code, password: password || undefined, confirmPassword: confirmPassword || undefined, ...(confirmTransfer ? { confirmTransfer: true } : {}) })
      });
      const result = await response.json() as ApiResult;
      if (!response.ok) {
        if (response.status === 409 && result.code === "TRANSFER_CONFIRMATION_REQUIRED") {
          setPreviousTenantName(result.previousTenantName || "کسب‌وکار قبلی");
          setTransferRequired(true);
          setNotice("");
          return;
        }
        throw new Error(result.error || "تأیید شماره انجام نشد.");
      }
      setNotice(result.message || "عضویت شما با موفقیت فعال شد.");
      setChallengeId("");
      setCode("");
      setTransferRequired(false);
      setActivated(true);
    } catch (e) { setError(e instanceof Error ? e.message : "ارتباط با سرور برقرار نشد."); }
    finally { setBusy(false); }
  }

  return (
    <main className="auth-page" dir="rtl">
      <section className="auth-card">
        <a className="auth-back" href="/owner-login"><ArrowRight size={16} /> بازگشت به ورود</a>
        <div className="auth-brand"><span>RM</span><div><strong>Repair Master</strong><small>پیوستن به تیم</small></div></div>
        <div className="auth-icon"><Building2 size={23} /></div>
        <h1>پذیرش دعوت‌نامه</h1>
        {activated ? (
          <div className="auth-form" role="status">
            <div className="auth-success"><CheckCircle2 size={22} /><span>فعال‌سازی با موفقیت انجام شد.</span></div>
            <p className="auth-description">
              عضویت شما در «{invitation?.businessName || "این کسب‌وکار"}» ثبت شد.
              رمز عبور توسط خود شما تعیین شده است یا رمز قبلی حساب موجود حفظ شده است.
            </p>
            <a className="auth-submit" href="https://repairs.onland.ir"><CheckCircle2 size={17} /> ورود به نرم‌افزار</a>
          </div>
        ) : <>
        {invitation ? (
          <div className="auth-success"><Building2 size={17} /><span>دعوت شده‌اید به «{invitation.businessName}» با نقش {invitation.roleName === "TenantManager" ? "مدیر تعمیرگاه" : "کاربر عادی"}.</span></div>
        ) : !error ? <p className="auth-description">در حال بررسی دعوت‌نامه...</p> : null}
        {error && <p className="auth-error" role="alert">{error}</p>}
        {invitation && !challengeId && (
          <>
            <p className="auth-description">نام و شماره موبایل خود را وارد کنید. پس از تأیید پیامک، عضویت شما در همین کسب‌وکار ثبت می‌شود؛ کسب‌وکار جدیدی ساخته نخواهد شد.</p>
            <form className="auth-form" onSubmit={requestCode}>
              <label htmlFor="fullName"><UserRound size={15} /> نام کامل</label>
              <input id="fullName" autoComplete="name" required maxLength={200} value={fullName} onChange={e => setFullName(e.target.value)} readOnly={Boolean(invitation.fullName)} placeholder="نام و نام خانوادگی" />
              <label htmlFor="mobile"><Phone size={15} /> شماره موبایل</label>
              <input id="mobile" type="tel" autoComplete="tel" inputMode="tel" required maxLength={20} value={mobile} onChange={e => setMobile(e.target.value)} readOnly={Boolean(invitation.mobile)} placeholder="09121234567" dir="ltr" />
              {notice && <p className="auth-success" role="status">{notice}</p>}
              <button className="auth-submit" disabled={busy} type="submit">{busy ? <LoaderCircle size={17} className="animate-spin" /> : <Phone size={17} />}{busy ? "در حال ارسال..." : "ارسال کد تأیید"}</button>
            </form>
          </>
        )}
        {invitation && challengeId && (
          <form className="auth-form" onSubmit={verifyCode}>
            {notice && <p className="auth-success" role="status"><CheckCircle2 size={17} />{notice}</p>}
            <label htmlFor="code"><KeyRound size={15} /> کد ۶ رقمی پیامک</label>
            <input id="code" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="123456" dir="ltr" />
            <label htmlFor="password"><KeyRound size={15} /> رمز عبور جدید (اختیاری برای حفظ رمز قبلی)</label>
            <input id="password" type="password" autoComplete="new-password" minLength={12} maxLength={1024} value={password} onChange={e => setPassword(e.target.value)} placeholder="حداقل ۱۲ نویسه؛ برای حفظ رمز قبلی خالی بگذارید" dir="ltr" />
            <p className="auth-description">در صورت تعیین رمز جدید، باید حداقل ۱۲ کاراکتر و شامل حرف انگلیسی، عدد و نماد مانند @ باشد.</p>
            <label htmlFor="confirmPassword">تکرار رمز عبور</label>
            <input id="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={1024} value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} dir="ltr" />
            {error && <p className="auth-error" role="alert">{error}</p>}
            {transferRequired ? (
              <div className="auth-form" role="alert">
                <p className="auth-description">
                  این شماره هم‌اکنون عضو «{previousTenantName}» است. با تأیید شما، عضویت آن کسب‌وکار غیرفعال و عضویت «{invitation.businessName}» فعال می‌شود.
                  سوابق و اطلاعات کسب‌وکار قبلی حذف نخواهد شد. نشست‌های قبلی نیز دیگر به آن کسب‌وکار دسترسی نخواهند داشت.
                </p>
                <button className="auth-submit" disabled={busy || code.length !== 6 || !passwordInputValid} type="button" onClick={() => verifyCode(undefined, true)}>
                  {busy ? <LoaderCircle size={17} className="animate-spin" /> : <ShieldCheck size={17} />}
                  {busy ? "در حال انتقال..." : "تأیید انتقال و پذیرش دعوت"}
                </button>
                <button className="auth-secondary" disabled={busy} type="button" onClick={() => { setTransferRequired(false); setPreviousTenantName(""); }}>
                  انصراف از انتقال
                </button>
              </div>
            ) : (
              <>
                <button className="auth-submit" disabled={busy || code.length !== 6 || !passwordInputValid} type="submit">{busy ? <LoaderCircle size={17} className="animate-spin" /> : <ShieldCheck size={17} />}{busy ? "در حال بررسی..." : "تأیید شماره و عضویت"}</button>
                <button className="auth-secondary" type="button" onClick={() => { setChallengeId(""); setCode(""); setNotice(""); setError(""); setTransferRequired(false); }}>تغییر اطلاعات</button>
              </>
            )}
          </form>
        )}
        <div className="auth-security"><ShieldCheck size={16} /><span>لینک دعوت ۷ روز اعتبار دارد و پس از پذیرش فقط یک بار قابل استفاده است.</span></div>
        </>}
      </section>
    </main>
  );
}
