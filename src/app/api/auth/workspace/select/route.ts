import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { createAccessToken, JWT_TTL_SECONDS } from "@/lib/auth/jwt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  if (auth.user.isPlatformUser) {
    return NextResponse.json({ error: "کاربران پلتفرم فضای کاری انتخاب نمی‌کنند." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 400 });
  }
  const tenantId = body && typeof body === "object" && !Array.isArray(body)
    ? (body as { tenantId?: unknown }).tenantId : undefined;
  if (typeof tenantId !== "string" || !/^\d{1,19}$/.test(tenantId)) {
    return NextResponse.json({ error: "شناسه فضای کاری معتبر نیست." }, { status: 400 });
  }

  try {
    const pool = await getSqlPool();
    const result = await pool.request()
      .input("userId", sql.BigInt, auth.user.userId)
      .input("tenantId", sql.BigInt, tenantId)
      .query(`
        SELECT TOP (1) tu.IsOwner, t.Status, t.Name
        FROM dbo.TenantUsers tu
        INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
        WHERE tu.UserId = @userId AND tu.TenantId = @tenantId
          AND tu.IsActive = 1 AND t.DeletedAt IS NULL
          AND t.Status IN (N'Active', N'Pending');
      `);
    const membership = result.recordset[0];
    if (!membership || (membership.Status !== "Active" && !Boolean(membership.IsOwner))) {
      return NextResponse.json({ error: "عضویت فعال در این فضای کاری وجود ندارد." }, { status: 403 });
    }

    const accessToken = createAccessToken({ ...auth.user, tenantId });
    return NextResponse.json({
      tokenType: "Bearer",
      accessToken,
      expiresIn: JWT_TTL_SECONDS,
      workspace: { tenantId, name: String(membership.Name), status: String(membership.Status) },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "انتخاب فضای کاری انجام نشد." }, { status: 503 });
  }
}
