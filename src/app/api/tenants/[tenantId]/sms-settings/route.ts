import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { getTaskFlowSqlPool, taskFlowSql } from "@/lib/taskflow-db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ tenantId: string }> };

async function parseTenantId(context: RouteContext): Promise<string | null> {
  const { tenantId } = await context.params;
  return /^[1-9]\d{0,18}$/.test(tenantId) ? tenantId : null;
}

function optionalPositiveInt(name: string): number | null {
  const raw = String(process.env[name] || "").trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer when configured.`);
  }
  return value;
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  const tenantId = await parseTenantId(context);
  if (!tenantId) {
    return NextResponse.json({ error: "شناسه کسب‌وکار معتبر نیست." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || typeof (body as { enabled?: unknown }).enabled !== "boolean") {
    return NextResponse.json({ error: "وضعیت فعال‌سازی پیامک معتبر نیست." }, { status: 400 });
  }

  const enabled = (body as { enabled: boolean }).enabled;

  try {
    const managerPool = await getSqlPool();
    const tenantResult = await managerPool.request()
      .input("tenantId", sql.BigInt, tenantId)
      .query("SELECT TenantId FROM dbo.Tenants WHERE TenantId = @tenantId AND DeletedAt IS NULL;");
    if (!tenantResult.recordset.length) {
      return NextResponse.json({ error: "کسب‌وکار پیدا نشد." }, { status: 404 });
    }

    const providerCode = String(process.env.TASKFLOW_SMS_PROVIDER_CODE || "ParsGreen").trim();
    if (!providerCode || providerCode.length > 50) {
      return NextResponse.json({ error: "TASKFLOW_SMS_PROVIDER_CODE معتبر نیست." }, { status: 500 });
    }

    const senderNumber = String(process.env.PARSPACK_SMS_NUMBER || "").trim() || null;
    const maxPerMinute = optionalPositiveInt("TASKFLOW_SMS_MAX_PER_MINUTE");
    const dailyLimit = optionalPositiveInt("TASKFLOW_SMS_DAILY_LIMIT");

    const taskFlowPool = await getTaskFlowSqlPool();
    const transaction = new taskFlowSql.Transaction(taskFlowPool);
    await transaction.begin(taskFlowSql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const result = await new taskFlowSql.Request(transaction)
        .input("tenantId", taskFlowSql.BigInt, tenantId)
        .input("enabled", taskFlowSql.Bit, enabled)
        .input("providerCode", taskFlowSql.NVarChar(50), providerCode)
        .input("senderNumber", taskFlowSql.NVarChar(30), senderNumber)
        .input("maxPerMinute", taskFlowSql.Int, maxPerMinute)
        .input("dailyLimit", taskFlowSql.Int, dailyLimit)
        .query(`
          IF EXISTS (
            SELECT 1
            FROM dbo.TenantSmsSettings WITH (UPDLOCK, HOLDLOCK)
            WHERE TenantId = @tenantId
          )
          BEGIN
            UPDATE dbo.TenantSmsSettings
            SET IsEnabled = @enabled,
                UpdatedAt = SYSUTCDATETIME()
            WHERE TenantId = @tenantId;
          END
          ELSE IF @enabled = 1
          BEGIN
            IF @senderNumber IS NULL
              THROW 51051, 'PARSPACK_SMS_NUMBER_NOT_CONFIGURED_FOR_NEW_TENANT_SMS_SETTINGS', 1;

            INSERT INTO dbo.TenantSmsSettings
              (TenantId, IsEnabled, ProviderCode, SenderNumber, MaxPerMinute, DailyLimit, UpdatedAt)
            VALUES
              (@tenantId, 1, @providerCode, @senderNumber, @maxPerMinute, @dailyLimit, SYSUTCDATETIME());
          END;

          SELECT TenantId, IsEnabled
          FROM dbo.TenantSmsSettings
          WHERE TenantId = @tenantId;
        `);
      await transaction.commit();

      const row = result.recordset[0];
      return NextResponse.json({
        tenantId,
        smsEnabled: row ? Boolean(row.IsEnabled) : false,
        settingsExists: Boolean(row),
      }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      try { await transaction.rollback(); } catch { /* transaction may already be closed */ }
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("PARSPACK_SMS_NUMBER_NOT_CONFIGURED_FOR_NEW_TENANT_SMS_SETTINGS")) {
      return NextResponse.json({
        error: "برای فعال‌سازی پیامک این کسب‌وکار، ابتدا PARSPACK_SMS_NUMBER را در تنظیمات سرور مشخص کنید.",
      }, { status: 400 });
    }
    if (message.includes("TASKFLOW_SMS_MAX_PER_MINUTE") || message.includes("TASKFLOW_SMS_DAILY_LIMIT")) {
      return NextResponse.json({ error: "محدودیت‌های پیامک در تنظیمات سرور معتبر نیستند." }, { status: 500 });
    }
    return NextResponse.json({
      error: "تغییر وضعیت پیامک انجام نشد. اتصال مستقیم به دیتابیس TaskFlow و دسترسی جدول TenantSmsSettings را بررسی کنید.",
    }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
