import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ tenantId: string }> };
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function PATCH(request: Request, context: Context) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  const { tenantId } = await context.params;
  if (!/^[1-9]\d{0,18}$/.test(tenantId)) return json({ error: "شناسه کسب‌وکار معتبر نیست." }, 400);

  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "بدنه درخواست معتبر نیست." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "بدنه درخواست معتبر نیست." }, 400);
  const extraUsers = (body as { extraUsers?: unknown }).extraUsers;
  if (typeof extraUsers !== "number" || !Number.isSafeInteger(extraUsers) || extraUsers < 0 || extraUsers > 10000) {
    return json({ error: "ظرفیت اضافه باید عدد صحیح بین صفر تا ۱۰٬۰۰۰ باشد." }, 400);
  }

  try {
    const pool = await getSqlPool();
    const result = await pool.request()
      .input("tenantId", sql.BigInt, tenantId)
      .input("extraUsers", sql.Int, extraUsers)
      .input("actorUserId", sql.BigInt, auth.user.userId)
      .query(`
        SET XACT_ABORT ON;
        BEGIN TRANSACTION;
        DECLARE @OldExtraUsers INT, @PlanMaxUsers INT;
        SELECT @OldExtraUsers = ExtraUsers, @PlanMaxUsers = PlanMaxUsers
        FROM dbo.Tenants WITH (UPDLOCK, HOLDLOCK)
        WHERE TenantId = @tenantId AND DeletedAt IS NULL;
        IF @PlanMaxUsers IS NULL THROW 51201, 'TENANT_NOT_FOUND', 1;

        UPDATE dbo.Tenants
        SET ExtraUsers = @extraUsers, UpdatedAt = SYSUTCDATETIME()
        WHERE TenantId = @tenantId;

        IF @OldExtraUsers <> @extraUsers AND OBJECT_ID(N'dbo.SystemEventLogs', N'U') IS NOT NULL
        BEGIN
          INSERT INTO dbo.SystemEventLogs
            (EventType, Severity, EntityType, EntityId, Message, Details, ActorUserId, CreatedAt)
          VALUES
            (N'Tenant.UserCapacityChanged', N'Info', N'Tenant', CONVERT(NVARCHAR(100), @tenantId),
             N'ظرفیت اضافه کاربران کسب‌وکار تغییر کرد.',
             CONCAT(N'OldExtraUsers=', @OldExtraUsers, N'; NewExtraUsers=', @extraUsers,
                    N'; PlanMaxUsers=', @PlanMaxUsers, N'; MaxUsers=', @PlanMaxUsers + @extraUsers),
             @actorUserId, SYSUTCDATETIME());
        END;

        SELECT PlanMaxUsers, ExtraUsers, PlanMaxUsers + ExtraUsers AS MaxUsers
        FROM dbo.Tenants WHERE TenantId = @tenantId;
        COMMIT TRANSACTION;
      `);
    const row = result.recordset[0];
    if (!row) return json({ error: "کسب‌وکار پیدا نشد." }, 404);
    return json({
      capacity: {
        planMaxUsers: Number(row.PlanMaxUsers),
        extraUsers: Number(row.ExtraUsers),
        maxUsers: Number(row.MaxUsers),
      },
    });
  } catch {
    return json({ error: "ذخیره ظرفیت اضافه انجام نشد." }, 503);
  }
}
