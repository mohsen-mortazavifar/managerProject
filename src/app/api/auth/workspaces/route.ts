import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  if (auth.user.isPlatformUser) {
    return NextResponse.json({ error: "این فهرست مخصوص کاربران فضای کسب‌وکار است." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const pool = await getSqlPool();
    const result = await pool.request().input("userId", sql.BigInt, auth.user.userId).query(`
      SELECT
        t.TenantId, t.Name, t.Code, t.Status,
        tu.TenantUserId, tu.IsOwner, tu.JoinedAt,
        db.DatabaseName, db.DatabaseReady,
        CASE WHEN EXISTS (
          SELECT 1 FROM dbo.Subscriptions s
          WHERE s.TenantId = t.TenantId AND s.Status = N'Active'
            AND s.StartsAt <= SYSUTCDATETIME() AND s.EndsAt > SYSUTCDATETIME()
        ) THEN 1 ELSE 0 END AS HasActiveSubscription,
        roles.RoleNames
      FROM dbo.TenantUsers tu
      INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
      OUTER APPLY (
        SELECT TOP (1) td.DatabaseName, td.IsActive AS DatabaseReady
        FROM dbo.TenantDatabases td
        WHERE td.TenantId = t.TenantId
        ORDER BY td.IsActive DESC, td.TenantDatabaseId DESC
      ) db
      OUTER APPLY (
        SELECT STRING_AGG(r.Name, N',') AS RoleNames
        FROM dbo.UserRoles ur
        INNER JOIN dbo.Roles r ON r.RoleId = ur.RoleId
        WHERE ur.TenantUserId = tu.TenantUserId
      ) roles
      WHERE tu.UserId = @userId
        AND tu.IsActive = 1
        AND t.DeletedAt IS NULL
        AND t.Status IN (N'Active', N'Pending')
      ORDER BY tu.IsOwner DESC, t.Name, t.TenantId;
    `);

    return NextResponse.json({
      workspaces: result.recordset.map(row => ({
        tenantId: String(row.TenantId),
        tenantUserId: String(row.TenantUserId),
        name: String(row.Name),
        code: String(row.Code),
        status: String(row.Status),
        isOwner: Boolean(row.IsOwner),
        joinedAt: row.JoinedAt,
        databaseReady: Boolean(row.DatabaseReady),
        databaseName: row.DatabaseName == null ? null : String(row.DatabaseName),
        hasActiveSubscription: Boolean(row.HasActiveSubscription),
        roles: row.RoleNames ? String(row.RoleNames).split(",") : [],
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "دریافت فهرست فضاهای کاری ممکن نشد." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
