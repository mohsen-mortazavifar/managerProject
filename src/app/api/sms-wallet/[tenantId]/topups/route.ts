import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { isRepairIntegrationRequest } from "@/lib/auth/repair-integration";
import { getTenantSmsEntitlement } from "@/lib/auth/sms-entitlement";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ tenantId: string }> };

export async function POST(request: Request, context: RouteContext) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;

  const { tenantId } = await context.params;
  if (!/^\d{1,19}$/.test(tenantId) || BigInt(tenantId) <= 0n) {
    return NextResponse.json({ error: "شناسه تعمیرگاه معتبر نیست." }, { status: 400 });
  }

  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 });
  }

  const input = body as { amountToman?: unknown; trackingNumber?: unknown; description?: unknown; idempotencyKey?: unknown };
  const amountText = typeof input.amountToman === "string"
    ? input.amountToman.trim()
    : typeof input.amountToman === "number" && Number.isSafeInteger(input.amountToman)
      ? String(input.amountToman) : "";
  const trackingNumber = typeof input.trackingNumber === "string" ? input.trackingNumber.trim().slice(0, 100) : "";
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 500) : "";
  const idempotencyKey = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
  if (!/^[1-9]\d{0,14}$/.test(amountText) || !/^[A-Za-z0-9:_-]{12,150}$/.test(idempotencyKey)) {
    return NextResponse.json({ error: "مبلغ یا شناسه یکتای درخواست معتبر نیست." }, { status: 400 });
  }

  try {
    const pool = await getSqlPool();
    const membership = await pool.request()
      .input("userId", sql.BigInt, auth.user.userId)
      .input("tenantId", sql.BigInt, tenantId)
      .query(`
        SELECT TOP (1) tu.IsOwner
        FROM dbo.TenantUsers tu
        INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
        WHERE tu.UserId = @userId AND tu.TenantId = @tenantId
          AND tu.IsActive = 1
          AND t.DeletedAt IS NULL AND t.Status = N'Active';
      `);
    if (!membership.recordset[0] ||
        (!Boolean(membership.recordset[0].IsOwner) && !isRepairIntegrationRequest(request))) {
      return NextResponse.json({ error: "ثبت درخواست شارژ فقط برای مالک یا کاربر مجاز از طریق سامانه تعمیرات امکان‌پذیر است." }, { status: 403 });
    }

    const smsEntitlement = await getTenantSmsEntitlement(tenantId);
    if (!smsEntitlement.enabled) {
      return NextResponse.json({
        error: "پلن فعال کسب‌وکار مجوز ارسال پیامک ندارد یا کیف پول پیامک غیرفعال است.",
        code: smsEntitlement.reason ?? "SMS_ENTITLEMENT_REQUIRED",
      }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }

    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input("tenantId", sql.BigInt, tenantId)
        .input("idempotencyKey", sql.NVarChar(200), idempotencyKey)
        .query(`
          SELECT CONVERT(VARCHAR(30), SmsTopUpRequestId) AS SmsTopUpRequestId,
                 CONVERT(VARCHAR(30), AmountToman) AS AmountToman, Status, CreatedAt
          FROM dbo.SmsTopUpRequests WITH (UPDLOCK, HOLDLOCK)
          WHERE TenantId = @tenantId AND IdempotencyKey = @idempotencyKey;
        `);
      if (existing.recordset[0]) {
        const row = existing.recordset[0];
        if (String(row.AmountToman) !== amountText) {
          await transaction.rollback();
          return NextResponse.json({ error: "شناسه یکتای درخواست قبلاً با مبلغ دیگری استفاده شده است." }, { status: 409 });
        }
        await transaction.commit();
        return NextResponse.json({
          request: {
            id: String(row.SmsTopUpRequestId),
            amountToman: String(row.AmountToman),
            status: row.Status,
            createdAt: row.CreatedAt,
          },
          duplicate: true,
        }, { headers: { "Cache-Control": "no-store" } });
      }

      const wallet = await new sql.Request(transaction)
        .input("tenantId", sql.BigInt, tenantId)
        .query(`
          IF NOT EXISTS (SELECT 1 FROM dbo.SmsWallets WITH (UPDLOCK, HOLDLOCK) WHERE TenantId = @tenantId)
            INSERT dbo.SmsWallets(TenantId) VALUES(@tenantId);
          SELECT SmsWalletId FROM dbo.SmsWallets WHERE TenantId = @tenantId;
        `);
      const smsWalletId = wallet.recordset[0]?.SmsWalletId;
      if (!smsWalletId) throw new Error("SMS wallet could not be initialized.");

      const inserted = await new sql.Request(transaction)
        .input("walletId", sql.BigInt, smsWalletId)
        .input("tenantId", sql.BigInt, tenantId)
        .input("amount", sql.BigInt, amountText)
        .input("trackingNumber", sql.NVarChar(100), trackingNumber || null)
        .input("description", sql.NVarChar(500), description || null)
        .input("idempotencyKey", sql.NVarChar(200), idempotencyKey)
        .query(`
          INSERT dbo.SmsTopUpRequests
            (SmsWalletId, TenantId, AmountToman, TrackingNumber, TenantDescription, IdempotencyKey)
          OUTPUT CONVERT(VARCHAR(30), INSERTED.SmsTopUpRequestId) AS SmsTopUpRequestId,
                 CONVERT(VARCHAR(30), INSERTED.AmountToman) AS AmountToman,
                 INSERTED.Status, INSERTED.CreatedAt
          VALUES (@walletId, @tenantId, @amount, @trackingNumber, @description, @idempotencyKey);
        `);
      await transaction.commit();
      const row = inserted.recordset[0];
      return NextResponse.json({
        request: {
          id: String(row.SmsTopUpRequestId),
          amountToman: String(row.AmountToman),
          status: row.Status,
          createdAt: row.CreatedAt,
        },
      }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  } catch (error) {
    console.error("POST SMS top-up request failed", error);
    return NextResponse.json({ error: "ثبت درخواست شارژ پیامک ممکن نشد." }, { status: 503 });
  }
}
