import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ requestId: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  const { requestId } = await context.params;
  if (!/^\d{1,19}$/.test(requestId) || BigInt(requestId) <= 0n) {
    return NextResponse.json({ error: "شناسه درخواست معتبر نیست." }, { status: 400 });
  }

  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 });
  }

  const input = body as { decision?: unknown; description?: unknown };
  const decision = input.decision === "Approve" ? "Approved" :
    input.decision === "Reject" ? "Rejected" : null;
  if (!decision) return NextResponse.json({ error: "تصمیم باید Approve یا Reject باشد." }, { status: 400 });
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 500) : "";

  const pool = await getSqlPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const requestRow = await new sql.Request(transaction)
      .input("requestId", sql.BigInt, requestId)
      .query(`
        SELECT CONVERT(VARCHAR(30), SmsTopUpRequestId) AS SmsTopUpRequestId,
               CONVERT(VARCHAR(30), SmsWalletId) AS SmsWalletId,
               CONVERT(VARCHAR(30), TenantId) AS TenantId,
               CONVERT(VARCHAR(30), AmountToman) AS AmountToman, Status,
               CONVERT(VARCHAR(30), WalletTransactionId) AS WalletTransactionId
        FROM dbo.SmsTopUpRequests WITH (UPDLOCK, HOLDLOCK)
        WHERE SmsTopUpRequestId = @requestId;
      `);
    const row = requestRow.recordset[0];
    if (!row) {
      await transaction.rollback();
      return NextResponse.json({ error: "درخواست شارژ پیدا نشد." }, { status: 404 });
    }
    if (row.Status !== "Pending") {
      if (row.Status === decision) {
        await transaction.commit();
        return NextResponse.json({
          requestId,
          status: decision,
          walletTransactionId: row.WalletTransactionId == null ? null : String(row.WalletTransactionId),
          duplicate: true,
        }, { headers: { "Cache-Control": "no-store" } });
      }
      await transaction.rollback();
      return NextResponse.json({ error: "این درخواست با تصمیم دیگری قبلاً تعیین تکلیف شده است." }, { status: 409 });
    }

    let walletTransactionId: string | null = null;
    if (decision === "Approved") {
      const amount = String(row.AmountToman);
      await new sql.Request(transaction)
        .input("walletId", sql.BigInt, row.SmsWalletId)
        .input("amount", sql.BigInt, amount)
        .query(`
          UPDATE dbo.SmsWallets
          SET PaidBalanceToman = PaidBalanceToman + @amount,
              UpdatedAt = SYSUTCDATETIME()
          WHERE SmsWalletId = @walletId;
          IF @@ROWCOUNT <> 1 THROW 51201, 'SMS wallet was not found.', 1;
        `);

      const ledger = await new sql.Request(transaction)
        .input("walletId", sql.BigInt, row.SmsWalletId)
        .input("tenantId", sql.BigInt, row.TenantId)
        .input("amount", sql.BigInt, amount)
        .input("requestId", sql.BigInt, requestId)
        .input("idempotencyKey", sql.NVarChar(200), `sms-topup-request:\${requestId}`)
        .input("actorId", sql.BigInt, auth.user.userId)
        .query(`
          INSERT dbo.SmsWalletTransactions
            (SmsWalletId, TenantId, TransactionType, PaidBalanceDeltaToman,
             AmountToman, IdempotencyKey, Description, CreatedByUserId)
          OUTPUT INSERTED.SmsWalletTransactionId
          VALUES
            (@walletId, @tenantId, N'TopUp', @amount, @amount,
             @idempotencyKey, CONCAT(N'Approved top-up request #', @requestId), @actorId);
        `);
      walletTransactionId = String(ledger.recordset[0].SmsWalletTransactionId);
    }

    await new sql.Request(transaction)
      .input("requestId", sql.BigInt, requestId)
      .input("status", sql.NVarChar(20), decision)
      .input("description", sql.NVarChar(500), description || null)
      .input("actorId", sql.BigInt, auth.user.userId)
      .input("walletTransactionId", sql.BigInt, walletTransactionId)
      .query(`
        UPDATE dbo.SmsTopUpRequests
        SET Status = @status,
            AdminDescription = @description,
            DecidedByUserId = @actorId,
            DecidedAt = SYSUTCDATETIME(),
            WalletTransactionId = @walletTransactionId,
            UpdatedAt = SYSUTCDATETIME()
        WHERE SmsTopUpRequestId = @requestId AND Status = N'Pending';
        IF @@ROWCOUNT <> 1 THROW 51202, 'Top-up request state changed unexpectedly.', 1;
      `);

    await transaction.commit();
    return NextResponse.json({
      requestId,
      status: decision,
      walletTransactionId,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    try { await transaction.rollback(); } catch { /* transaction may already be closed */ }
    console.error("PATCH SMS top-up decision failed", error);
    return NextResponse.json({ error: "ثبت تصمیم درخواست شارژ ممکن نشد." }, { status: 503 });
  }
}
