"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, LoaderCircle, LogOut, ShieldCheck } from "lucide-react";

type Workspace = {
  tenantId: string;
  name: string;
  code: string;
  status: string;
  isOwner: boolean;
  databaseReady: boolean;
  hasActiveSubscription: boolean;
  roles: string[];
};

export default function WorkspaceSelectPage() {
  const router = useRouter();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selecting, setSelecting] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const token = sessionStorage.getItem("repairMasterAccessToken");
      if (!token) { router.replace("/owner-login"); return; }
      try {
        const response = await fetch("/api/auth/workspaces", {
          headers: { Authorization: "Bearer " + token }, cache: "no-store"
        });
        const result = await response.json() as { workspaces?: Workspace[]; error?: string };
        if (!response.ok) throw new Error(result.error || "دریافت فهرست فضاهای کاری ممکن نشد.");
        const items = result.workspaces || [];
        if (cancelled) return;
        setWorkspaces(items);
        if (items.length === 0) setError("این حساب در هیچ فضای کاری عضویت فعالی ندارد.");
        if (items.length === 1) await choose(items[0].tenantId, token);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "ارتباط با سرور برقرار نشد.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [router]);

  async function choose(tenantId: string, existingToken?: string) {
    const token = existingToken || sessionStorage.getItem("repairMasterAccessToken");
    if (!token) { router.replace("/owner-login"); return; }
    setSelecting(tenantId);
    setError("");
    try {
      const response = await fetch("/api/auth/workspace/select", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ tenantId })
      });
      const result = await response.json() as { accessToken?: string; error?: string; workspace?: { status: string } };
      if (!response.ok || !result.accessToken) throw new Error(result.error || "انتخاب فضای کاری انجام نشد.");
      sessionStorage.setItem("repairMasterAccessToken", result.accessToken);
      router.replace(result.workspace?.status === "Pending" ? "/onboarding" : "/workspace");
    } catch (e) {
      setError(e instanceof Error ? e.message : "انتخاب فضای کاری انجام نشد.");
      setSelecting("");
    }
  }

  async function logout() {
    const token = sessionStorage.getItem("repairMasterAccessToken");
    if (token) {
      try { await fetch("/api/auth/logout", { method: "POST", headers: { Authorization: "Bearer " + token } }); } catch {}
    }
    sessionStorage.removeItem("repairMasterAccessToken");
    router.replace("/owner-login");
  }

  return (
    <main className="workspace-page" dir="rtl">
      <header className="workspace-topbar">
        <div className="workspace-brand"><span>RM</span><div><strong>Repair Master</strong><small>انتخاب فضای کاری</small></div></div>
        <button className="workspace-logout" onClick={() => void logout()}><LogOut size={16} /> خروج</button>
      </header>
      <section className="workspace-content">
        <div className="workspace-welcome">
          <div>
            <span className="workspace-eyebrow">حساب کاربری چندفضایی</span>
            <h1>فضای کاری موردنظر را انتخاب کنید</h1>
            <p>شما می‌توانید در چند کسب‌وکار عضویت داشته باشید. انتخاب یک فضا، عضویت شما در فضاهای دیگر را تغییر نمی‌دهد.</p>
          </div>
          <div className="workspace-ready"><ShieldCheck size={18} /><span>عضویت‌های فعال حساب</span></div>
        </div>
        {error && <div className="workspace-error" role="alert">{error}</div>}
        {loading ? <p className="auth-description"><LoaderCircle className="animate-spin" size={18} /> در حال دریافت فضاهای کاری...</p> : (
          <section className="workspace-module-grid">
            {workspaces.map(item => (
              <button key={item.tenantId} type="button" className="workspace-module-card workspace-module-card-link"
                onClick={() => void choose(item.tenantId)} disabled={!!selecting}>
                <span><Building2 size={21} /></span>
                <div><h3>{item.name}</h3><p>{item.isOwner ? "مالک کسب‌وکار" : item.roles.join("، ") || "عضو کسب‌وکار"}</p></div>
                <small>{selecting === item.tenantId ? "در حال ورود..." : item.status === "Active" ? "فعال" : "در انتظار راه‌اندازی"}</small>
              </button>
            ))}
          </section>
        )}
      </section>
    </main>
  );
}
