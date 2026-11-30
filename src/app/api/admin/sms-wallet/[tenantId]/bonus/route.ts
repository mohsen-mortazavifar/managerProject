import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ tenantId: string }> };

export async function POST(request: Request, context: RouteContext) {
  const auth = await requireSystemAdmin(request);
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

  const input = body as { amountToman?: unknown; description?: unknown; idempotencyKey?: unknown };
  const amount = typeof input.amountToman === "string" ? input.amountToman.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 500) : "";
  const clientKey = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
  if (!/^[1-9]\d{0,14}$/.test(amount) || !/^[A-Za-z0-9:_-]{12,150}$/.test(clientKey)) {
    return NextResponse.json({ error: "مبلغ یا شناسه یکتای عملیات معتبر نیست." }, { status: 400 });
  }

  const idempotencyKey = `sms-bonus:${tenantId}:${clientKey}`;
  const pool = await getSqlPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const existing = await new sql.Request(transaction)
      .input("idempotencyKey", sql.NVarChar(200), idempotencyKey)
      .query(`
          SELECT CONVERT(VARCHAR(30), SmsWalletTransactionId) AS SmsWalletTransactionId,
                 CONVERT(VARCHAR(30), TenantId) AS TenantId,
                 TransactionType, CONVERT(VARCHAR(30), AmountToman) AS AmountToman
          FROM dbo.SmsWalletTransactions WITH (UPDLOCK, HOLDLOCK)
          WHERE IdempotencyKey = @idempotencyKey;
        `);
    if (existing.recordset[0]) {
      const row = existing.recordset[0];
      if (String(row.TenantId) !== tenantId || row.TransactionType !== "Bonus" || String(row.AmountToman) !== amount) {
        await transaction.rollback();
        return NextResponse.json({ error: "شناسه یکتای عملیات قبلاً با اطلاعات متفاوت استفاده شده است." }, { status: 409 });
      }
      await transaction.commit();
      return NextResponse.json({
        success: true,
        walletTransactionId: String(row.SmsWalletTransactionId),
        duplicate: true,
      }, { headers: { "Cache-Control": "no-store" } });
    }

    const wallet = await new sql.Request(transaction)
      .input("tenantId", sql.BigInt, tenantId)
      .query(`
        IF NOT EXISTS (SELECT 1 FROM dbo.SmsWallets WITH (UPDLOCK, HOLDLOCK) WHERE TenantId=@tenantId)
          INSERT dbo.SmsWallets(TenantId) VALUES(@tenantId);
        SELECT SmsWalletId FROM dbo.SmsWallets WHERE TenantId=@tenantId;
      `);
    const walletId = wallet.recordset[0]?.SmsWalletId;
    if (!walletId) throw new Error("SMS wallet could not be initialized.");

    await new sql.Request(transaction)
      .input("walletId", sql.BigInt, walletId)
      .input("amount", sql.BigInt, amount)
      .query(`
        UPDATE dbo.SmsWallets
        SET BonusBalanceToman = BonusBalanceToman + @amount,
            UpdatedAt = SYSUTCDATETIME()
        WHERE SmsWalletId = @walletId;
        IF @@ROWCOUNT <> 1 THROW 51211, 'SMS wallet was not found.', 1;
      `);

    const inserted = await new sql.Request(transaction)
      .input("walletId", sql.BigInt, walletId)
      .input("tenantId", sql.BigInt, tenantId)
      .input("amount", sql.BigInt, amount)
      .input("idempotencyKey", sql.NVarChar(200), idempotencyKey)
      .input("description", sql.NVarChar(500), description || null)
      .input("actorId", sql.BigInt, auth.user.userId)
      .query(`
        INSERT dbo.SmsWalletTransactions
          (SmsWalletId, TenantId, TransactionType, BonusBalanceDeltaToman,
           AmountToman, IdempotencyKey, Description, CreatedByUserId)
        OUTPUT CONVERT(VARCHAR(30), INSERTED.SmsWalletTransactionId) AS SmsWalletTransactionId
        VALUES
          (@walletId, @tenantId, N'Bonus', @amount, @amount,
           @idempotencyKey, @description, @actorId);
      `);
    await transaction.commit();
    return NextResponse.json({
      success: true,
      walletTransactionId: inserted.recordset[0].SmsWalletTransactionId,
      duplicate: false,
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    try { await transaction.rollback(); } catch { /* already closed */ }
    console.error("POST SMS bonus credit failed", error);
    return NextResponse.json({ error: "اعطای اعتبار هدیه ممکن نشد." }, { status: 503 });
  }
}
