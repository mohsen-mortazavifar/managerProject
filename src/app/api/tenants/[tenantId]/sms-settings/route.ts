import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { getTaskFlowSqlPool, taskFlowSql } from "@/lib/taskflow-db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ tenantId: string }> };

function optionalLimit(name: string): number | null {
  const raw = String(process.env[name] || "").trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name}_INVALID`);
  return value;
}

export async function PATCH(request: Request, context: Context) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  const { tenantId } = await context.params;
  if (!/^[1-9]\d{0,18}$/.test(tenantId)) {
    return NextResponse.json({ error: "شناسه کسب‌وکار معتبر نیست." }, { status: 400 });
  }

  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 }); }
  if (!body || typeof body !== "object" || typeof (body as { enabled?: unknown }).enabled !== "boolean") {
    return NextResponse.json({ error: "وضعیت فعال‌سازی پیامک معتبر نیست." }, { status: 400 });
  }

  const enabled = (body as { enabled: boolean }).enabled;
  try {
    const managerPool = await getSqlPool();
    const tenant = await managerPool.request().input("tenantId", sql.BigInt, tenantId)
      .query("SELECT TenantId FROM dbo.Tenants WHERE TenantId=@tenantId AND DeletedAt IS NULL;");
    if (!tenant.recordset.length) return NextResponse.json({ error: "کسب‌وکار پیدا نشد." }, { status: 404 });

    const providerCode = String(process.env.TASKFLOW_SMS_PROVIDER_CODE || "ParsGreen").trim();
    const senderNumber = String(process.env.PARSPACK_SMS_NUMBER || "").trim() || null;
    if (!providerCode || providerCode.length > 50) throw new Error("TASKFLOW_SMS_PROVIDER_CODE_INVALID");
    const maxPerMinute = optionalLimit("TASKFLOW_SMS_MAX_PER_MINUTE");
    const dailyLimit = optionalLimit("TASKFLOW_SMS_DAILY_LIMIT");

    const pool = await getTaskFlowSqlPool();
    const tx = new taskFlowSql.Transaction(pool);
    await tx.begin(taskFlowSql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const result = await new taskFlowSql.Request(tx)
        .input("tenantId", taskFlowSql.BigInt, tenantId)
        .input("enabled", taskFlowSql.Bit, enabled)
        .input("providerCode", taskFlowSql.NVarChar(50), providerCode)
        .input("senderNumber", taskFlowSql.NVarChar(30), senderNumber)
        .input("maxPerMinute", taskFlowSql.Int, maxPerMinute)
        .input("dailyLimit", taskFlowSql.Int, dailyLimit)
        .query(`
          IF EXISTS (SELECT 1 FROM dbo.TenantSmsSettings WITH (UPDLOCK, HOLDLOCK) WHERE TenantId=@tenantId)
          BEGIN
            UPDATE dbo.TenantSmsSettings
            SET IsEnabled=@enabled, UpdatedAt=SYSUTCDATETIME()
            WHERE TenantId=@tenantId;
          END
          ELSE IF @enabled=1
          BEGIN
            IF @senderNumber IS NULL
              THROW 51051, 'PARSPACK_SMS_NUMBER_NOT_CONFIGURED', 1;
            INSERT INTO dbo.TenantSmsSettings
              (TenantId, IsEnabled, ProviderCode, SenderNumber, MaxPerMinute, DailyLimit, UpdatedAt)
            VALUES
              (@tenantId, 1, @providerCode, @senderNumber, @maxPerMinute, @dailyLimit, SYSUTCDATETIME());
          END;
          SELECT TenantId, IsEnabled FROM dbo.TenantSmsSettings WHERE TenantId=@tenantId;
        `);
      await tx.commit();
      const row = result.recordset[0];
      return NextResponse.json({ tenantId, smsEnabled: row ? Boolean(row.IsEnabled) : false },
        { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await tx.rollback(); } catch { /* transaction may already be closed */ }
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("PARSPACK_SMS_NUMBER_NOT_CONFIGURED")) {
      return NextResponse.json({ error: "برای ایجاد تنظیمات این کسب‌وکار، PARSPACK_SMS_NUMBER را در فایل .env تنظیم کنید." }, { status: 400 });
    }
    if (message.includes("_INVALID")) {
      return NextResponse.json({ error: "مقادیر تنظیمات پیامک در فایل .env معتبر نیستند." }, { status: 500 });
    }
    return NextResponse.json({ error: "اتصال به دیتابیس TaskFlow یا دسترسی TenantSmsSettings ناموفق بود." },
      { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
