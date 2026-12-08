"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, CircleUserRound, LogOut, Plus, RefreshCw, ShieldCheck, UserRoundX, Users } from "lucide-react";

type Member = {
  tenantUserId: string; tenantRoleId: string | null; userId: string; fullName: string; mobile: string; email: string;
  isOwner: boolean; isActive: boolean; hasPassword: boolean; joinedAt: string | null; roles: string[];
};
type Role = { roleId: string; name: string; description: string };
type Invitation = { invitationId: string; roleName: string; mobile: string; fullName: string; expiresAt: string; acceptedAt: string | null; revokedAt: string | null; createdAt: string; isExpired: boolean };
type Capacity = { planMaxUsers:number; extraUsers:number; maxUsers:number; activeUsers:number; pendingInvitations:number; usedUsers:number; availableUsers:number; isOverLimit:boolean };
type ResponseData = { error?: string; message?: string; members?: Member[]; roles?: Role[]; invitations?: Invitation[]; inviteUrl?: string; capacity?: Capacity };

const roleLabels: Record<string, string> = {
  TenantOwner: "مالک کسب‌وکار",
  TenantManager: "مدیر کسب‌وکار",
  TenantUser: "کاربر عادی",
  Administrator: "مدیر کسب‌وکار",
  Technician: "تعمیرکار",
  Reception: "پذیرش",
};

export default function WorkspaceUsersPage() {
  const router = useRouter();
  const [members, setMembers] = useState<Member[]>([]);
  const [capacity, setCapacity] = useState<Capacity | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [roleId, setRoleId] = useState("");
  const [loading, setLoading] = useState(true);
  const [changingId, setChangingId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [invitations, setInvitations] = useState<Invitation[]>([]); const [inviteUrl, setInviteUrl] = useState("");  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteFullName, setInviteFullName] = useState("");
  const [inviteMobile, setInviteMobile] = useState("");

  const load = useCallback(async () => {
    const token = sessionStorage.getItem("repairMasterAccessToken");
    if (!token) { router.replace("/owner-login"); return; }
    setLoading(true);
    try {
      const response = await fetch("/api/workspace/users", {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      const result = await response.json() as ResponseData;
      if (response.status === 401) {
        sessionStorage.removeItem("repairMasterAccessToken");
        router.replace("/owner-login");
        return;
      }
      if (!response.ok) throw new Error(result.error || "دریافت فهرست اعضا انجام نشد.");
      setMembers(result.members || []);
      setCapacity(result.capacity || null);
      setRoles(result.roles || []);
      setRoleId((current) => current || result.roles?.[0]?.roleId || "");
      const inviteResponse = await fetch("/api/workspace/invitations", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      const inviteResult = await inviteResponse.json() as ResponseData;
      if (inviteResponse.ok) setInvitations(inviteResult.invitations || []);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "ارتباط با سرور برقرار نشد.");
    } finally { setLoading(false); }
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function createInvitation() {
    const token = sessionStorage.getItem("repairMasterAccessToken");
    if (!token) { router.replace("/owner-login"); return; }
    setInviteBusy(true); setError(""); setNotice(""); setInviteUrl("");
    try {
      const response = await fetch("/api/workspace/invitations", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ roleId, fullName: inviteFullName.trim(), mobile: inviteMobile.trim() }),
      });
      const result = await response.json() as ResponseData;
      if (!response.ok || !result.inviteUrl) throw new Error(result.error || "ایجاد دعوت‌نامه انجام نشد.");
      setInviteUrl(result.inviteUrl);
      setInviteFullName(""); setInviteMobile("");
      setNotice(result.message || "دعوت‌نامه ایجاد شد.");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "ایجاد دعوت‌نامه انجام نشد."); }
    finally { setInviteBusy(false); }
  }

  async function revokeInvitation(invitationId: string) {
    const token = sessionStorage.getItem("repairMasterAccessToken");
    if (!token) { router.replace("/owner-login"); return; }
    if (!window.confirm("این دعوت‌نامه لغو شود؟")) return;
    try {
      const response = await fetch("/api/workspace/invitations", {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ invitationId }),
      });
      const result = await response.json() as ResponseData;
      if (!response.ok) throw new Error(result.error || "لغو دعوت‌نامه انجام نشد.");
      setNotice(result.message || "دعوت‌نامه لغو شد.");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "لغو دعوت‌نامه انجام نشد."); }
  }

  async function updateMember(member: Member, change: { isActive?: boolean; roleId?: string }) {
    const token = sessionStorage.getItem("repairMasterAccessToken");
    if (!token) { router.replace("/owner-login"); return; }
    const actionText = change.roleId ? "نقش عضو تغییر کند؟" : change.isActive ? "عضویت فعال شود؟" : "عضویت غیرفعال شود؟";
    if (!window.confirm(`برای «${member.fullName}» ${actionText}`)) return;
    setChangingId(member.tenantUserId); setError(""); setNotice("");
    try {
      const response = await fetch("/api/workspace/users", {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ tenantUserId: member.tenantUserId, ...change }),
      });
      const result = await response.json() as ResponseData;
      if (!response.ok) throw new Error(result.error || "تغییر عضو انجام نشد.");
      setNotice(result.message || "تغییرات ذخیره شد.");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "تغییر عضو انجام نشد."); }
    finally { setChangingId(""); }
  }

  async function toggleMember(member: Member) {
    await updateMember(member, { isActive: !member.isActive });
  }


  async function logout() {
    const token = sessionStorage.getItem("repairMasterAccessToken");
    if (token) {
      try { await fetch("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }); } catch { /* clear local token */ }
    }
    sessionStorage.removeItem("repairMasterAccessToken");
    router.replace("/owner-login");
  }

  return (
    <main className="workspace-page" dir="rtl">
      <header className="workspace-topbar">
        <div className="workspace-brand"><span>RM</span><div><strong>Repair Master</strong><small>مدیریت کاربران</small></div></div>
        <div className="workspace-top-actions">
          <button onClick={() => router.push("/workspace")}><ArrowRight size={16} /> بازگشت به داشبورد</button>
          <button onClick={() => void load()} disabled={loading}><RefreshCw size={16} /> به‌روزرسانی</button>
          <button onClick={() => void logout()}><LogOut size={16} /> خروج</button>
        </div>
      </header>

      <section className="workspace-content">
        <div className="workspace-welcome">
          <div><span className="workspace-eyebrow">اعضا و دسترسی‌ها</span><h1>کاربران کسب‌وکار</h1><p>اعضای تیم را مدیریت کنید و برای هر نفر نقش مناسب تعیین کنید.</p></div>
          <div className="workspace-ready"><ShieldCheck size={18} /><span>دسترسی مالک</span></div>
        </div>

        {error && <div className="workspace-error" role="alert">{error}</div>}
        {notice && <div className="users-notice" role="status">{notice}</div>}

        {capacity && <section className="users-panel">
          <div className="users-list-heading"><div className="users-panel-heading"><span><Users size={19} /></span><div><h2>ظرفیت کاربران</h2><p>ظرفیت مجاز بر اساس پلن و ظرفیت اضافه اختصاص‌یافته</p></div></div></div>
          <div className="users-capacity-grid">
            <div><small>ظرفیت پلن</small><strong>{capacity.planMaxUsers}</strong></div>
            <div><small>ظرفیت اضافه</small><strong>{capacity.extraUsers}</strong></div>
            <div><small>ظرفیت نهایی</small><strong>{capacity.maxUsers}</strong></div>
            <div><small>کاربران فعال</small><strong>{capacity.activeUsers}</strong></div>
            <div><small>دعوت در انتظار</small><strong>{capacity.pendingInvitations}</strong></div>
            <div><small>ظرفیت باقی‌مانده</small><strong>{capacity.availableUsers}</strong></div>
          </div>
          {capacity.isOverLimit && <p className="workspace-error">تعداد کاربران و دعوت‌های در انتظار از ظرفیت فعلی بیشتر است؛ دعوت جدید تا کاهش مصرف یا افزایش ظرفیت مسدود است.</p>}
        </section>}
        <section className="users-panel">
          <div className="users-panel-heading"><span><Plus size={19} /></span><div><h2>دعوت عضو جدید</h2><p>یک لینک اختصاصی بسازید و برای فرد ارسال کنید. عضویت فقط پس از تأیید پیامک فعال می‌شود.</p></div></div>
          <div className="users-add-form">
            <label>نام و نام خانوادگی<input value={inviteFullName} onChange={(e) => setInviteFullName(e.target.value)} maxLength={200} required /></label>
            <label>شماره موبایل<input value={inviteMobile} onChange={(e) => setInviteMobile(e.target.value)} inputMode="tel" dir="ltr" maxLength={20} required /></label>
            <label>نقش کاربر
              <select value={roleId} onChange={(e) => setRoleId(e.target.value)}>
                {roles.map((role) => <option key={role.roleId} value={role.roleId}>{roleLabels[role.name] || role.name}</option>)}
              </select>
            </label>
            <button className="users-primary" type="button" onClick={() => void createInvitation()} disabled={inviteBusy || !inviteFullName.trim() || !inviteMobile.trim() || capacity?.availableUsers === 0}><Plus size={16} />{inviteBusy ? "در حال ساخت..." : "ایجاد لینک دعوت"}</button>
          </div>
          {inviteUrl && <div className="users-invite-link"><label>لینک دعوت (اعتبار ۷ روز)</label><input readOnly value={inviteUrl} dir="ltr" onFocus={(e) => e.currentTarget.select()} /><button type="button" className="users-primary" onClick={() => { void navigator.clipboard.writeText(inviteUrl).then(() => setNotice("لینک دعوت کپی شد.")); }}>کپی لینک</button></div>}
        </section>

        <section className="users-panel">
          <div className="users-list-heading"><div className="users-panel-heading"><span><ShieldCheck size={19} /></span><div><h2>دعوت‌نامه‌ها</h2><p>دعوت‌های ایجادشده و وضعیت آن‌ها</p></div></div><span className="users-count">{invitations.length} دعوت</span></div>
          {invitations.length === 0 ? <div className="users-empty">دعوت‌نامه‌ای ایجاد نشده است.</div> : <div className="users-table-wrap"><table className="users-table"><thead><tr><th>نقش</th><th>ایجاد</th><th>انقضا</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>
            {invitations.map((invite) => {
              const status = invite.acceptedAt ? "پذیرفته‌شده" : invite.revokedAt ? "لغوشده" : invite.isExpired ? "منقضی‌شده" : "در انتظار";
              return <tr key={invite.invitationId}><td>{roleLabels[invite.roleName] || invite.roleName}</td><td>{new Date(invite.createdAt).toLocaleDateString("fa-IR")}</td><td>{new Date(invite.expiresAt).toLocaleDateString("fa-IR")}</td><td>{status}</td><td>{!invite.acceptedAt && !invite.revokedAt && status === "در انتظار" && <button className="users-toggle users-toggle-off" onClick={() => void revokeInvitation(invite.invitationId)}>لغو دعوت</button>}</td></tr>;
            })}
          </tbody></table></div>}
        </section>

        <section className="users-panel">
          <div className="users-list-heading"><div className="users-panel-heading"><span><Users size={19} /></span><div><h2>اعضای تیم</h2><p>وضعیت عضویت و نقش هر عضو</p></div></div><span className="users-count">{members.length} عضو</span></div>
          {loading ? <div className="users-empty">در حال دریافت فهرست اعضا...</div> : members.length === 0 ? <div className="users-empty"><CircleUserRound size={28} /><strong>هنوز عضوی ثبت نشده است</strong><span>از فرم بالا برای افزودن اعضای تیم استفاده کنید.</span></div> : (
            <div className="users-table-wrap"><table className="users-table">
              <thead><tr><th>کاربر</th><th>شماره موبایل</th><th>نقش</th><th>وضعیت</th><th>عملیات</th></tr></thead>
              <tbody>{members.map((member) => <tr key={member.tenantUserId}>
                <td><strong>{member.fullName}</strong>{member.email && <small dir="ltr">{member.email}</small>}{member.isOwner && <small>مالک کسب‌وکار</small>}</td>
                <td dir="ltr" className="users-mobile">{member.mobile || "—"}</td>
                <td>{member.isOwner ? <span className="users-owner-label">مالک کسب‌وکار</span> : <select className="users-role-select" aria-label={`نقش ${member.fullName}`} value={member.tenantRoleId || ""} disabled={changingId === member.tenantUserId || !member.isActive} onChange={(e) => { if (e.target.value) void updateMember(member, { roleId: e.target.value }); }}><option value="" disabled>انتخاب نقش</option>{roles.map((role) => <option key={role.roleId} value={role.roleId}>{roleLabels[role.name] || role.name}</option>)}</select>}</td>
                <td><span className={`users-status ${member.isActive ? "users-status-active" : "users-status-off"}`}>{member.isActive ? "فعال" : "غیرفعال"}</span></td>
                <td>{member.isOwner ? <div className="users-member-actions"><span className="users-owner-label">مالک کسب‌وکار</span><span className="users-owner-label">رمز عبور فقط توسط صاحب حساب و از طریق OTP قابل تغییر است.</span></div> : <div className="users-member-actions"><span className="users-owner-label">نقش از فهرست بالا قابل تغییر است</span><button className={`users-toggle ${member.isActive ? "users-toggle-off" : "users-toggle-on"}`} disabled={changingId === member.tenantUserId} onClick={() => void toggleMember(member)}><UserRoundX size={14} />{changingId === member.tenantUserId ? "در حال ثبت..." : member.isActive ? "غیرفعال‌کردن" : "فعال‌کردن"}</button></div>}</td>
              </tr>)}</tbody>
            </table></div>
          )}
          <p className="users-footnote">کاربر جدید پس از دریافت لینک دعوت، شماره موبایل خود را با کد پیامکی تأیید و رمز عبور شخصی خود را تعیین می‌کند. مالک نمی‌تواند برای دیگران رمز تعیین کند. غیرفعال‌کردن عضویت، حساب اصلی او را حذف نمی‌کند.</p>
        </section>
      </section>
    </main>
  );
}
