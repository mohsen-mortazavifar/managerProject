import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";
import { notifyRepairSubscriptionCacheInvalidation } from "@/lib/auth/repair-cache-invalidation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const status = params.get("status");

  try {
    const pool = await getSqlPool();
    const result = await pool.request()
      .input("status", sql.NVarChar(30), status === "Pending" || status === "Paid" || status === "Failed" || status === "Refunded" ? status : null)
      .query(`
        SELECT TOP (500)
          pt.PaymentTransactionId, pt.TenantId, t.Name AS TenantName,
          s.SubscriptionId, s.Status AS SubscriptionStatus, s.StartsAt, s.EndsAt,
          p.Name AS PlanName, s.PriceAtSubscription AS PlanAmount, pt.Amount, pt.Status, pt.Gateway, pt.GatewayTransactionId,
          pt.PaidAt, pt.CreatedAt, pt.ReceiptUploadedAt, pt.ReceiptFileName, pt.ReceiptNote,
          CASE WHEN pt.ReceiptUploadedAt IS NOT NULL THEN pt.Amount ELSE NULL END AS ActualPaidAmount,
          CASE WHEN pt.ReceiptData IS NULL THEN CAST(0 AS bit) ELSE CAST(1 AS bit) END AS HasReceipt
        FROM dbo.PaymentTransactions pt
        INNER JOIN dbo.Tenants t ON t.TenantId = pt.TenantId
        INNER JOIN dbo.Subscriptions s ON s.SubscriptionId = pt.SubscriptionId
        INNER JOIN dbo.SubscriptionPlans p ON p.SubscriptionPlanId = s.SubscriptionPlanId
        WHERE (@status IS NULL OR pt.Status = @status)
        ORDER BY CASE WHEN pt.Status = N'Pending' THEN 0 ELSE 1 END, pt.CreatedAt DESC;
      `);

    return NextResponse.json({
      payments: result.recordset.map(row => ({
        paymentTransactionId: String(row.PaymentTransactionId),
        tenantId: String(row.TenantId),
        tenantName: String(row.TenantName),
        subscriptionId: String(row.SubscriptionId),
        subscriptionStatus: String(row.SubscriptionStatus),
        startsAt: row.StartsAt,
        endsAt: row.EndsAt,
        planName: String(row.PlanName),
        amount: Number(row.PlanAmount),
        status: String(row.Status),
        gateway: String(row.Gateway),
        gatewayTransactionId: row.GatewayTransactionId == null ? "" : String(row.GatewayTransactionId),
        paidAt: row.PaidAt,
        createdAt: row.CreatedAt,
        hasReceipt: Boolean(row.HasReceipt),
        receiptUploadedAt: row.ReceiptUploadedAt,
        receiptFileName: row.ReceiptFileName == null ? "" : String(row.ReceiptFileName),
        receiptNote: row.ReceiptNote == null ? "" : String(row.ReceiptNote),
        actualPaidAmount: row.ActualPaidAmount == null ? null : Number(row.ActualPaidAmount),
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail("دریافت پرداخت‌ها ممکن نشد.", 503);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try { body = await request.json(); } catch { return fail("بدنه درخواست معتبر نیست.", 400); }

  const input = body as {
    paymentTransactionId?: unknown;
    status?: unknown;
    gatewayTransactionId?: unknown;
    startsAt?: unknown;
  } | null;

  if (!input || typeof input.paymentTransactionId !== "string" || !/^[1-9]\d{0,18}$/.test(input.paymentTransactionId)) {
    return fail("شناسه پرداخت معتبر نیست.", 400);
  }
  if (input.status !== "Paid" && input.status !== "Failed" && input.status !== "Refunded") {
    return fail("وضعیت پرداخت معتبر نیست.", 400);
  }

  const gatewayTransactionId = typeof input.gatewayTransactionId === "string" ? input.gatewayTransactionId.trim() : "";
  if (gatewayTransactionId.length > 200) return fail("شناسه تراکنش حداکثر ۲۰۰ کاراکتر است.", 400);

  let requestedStartsAt: Date | null = null;
  if (input.startsAt !== undefined && input.startsAt !== null && input.startsAt !== "") {
    if (typeof input.startsAt !== "string") return fail("تاریخ شروع مؤثر معتبر نیست.", 400);
    const parsed = new Date(input.startsAt);
    if (Number.isNaN(parsed.getTime())) return fail("تاریخ شروع مؤثر معتبر نیست.", 400);
    requestedStartsAt = parsed;
  }

  try {
    const pool = await getSqlPool();
    const result = await pool.request()
      .input("paymentId", sql.BigInt, input.paymentTransactionId)
      .input("status", sql.NVarChar(30), input.status)
      .input("gatewayTransactionId", sql.NVarChar(200), gatewayTransactionId || null)
      .input("requestedStartsAt", sql.DateTime2(3), requestedStartsAt)
      .input("actorUserId", sql.BigInt, auth.user.userId)
      .query(`
        SET XACT_ABORT ON;
        BEGIN TRANSACTION;

        DECLARE
          @Now DATETIME2(3) = SYSUTCDATETIME(),
          @CurrentStatus NVARCHAR(30),
          @SubscriptionId BIGINT,
          @DurationDays INT,
          @PlanMaxUsers INT,
          @PlanId BIGINT,
          @TenantId BIGINT,
          @StartsAt DATETIME2(3),
          @EndsAt DATETIME2(3),
          @TargetStatus NVARCHAR(30),
          @HasReceipt BIT,
          @Gateway NVARCHAR(50);

        SELECT
          @CurrentStatus = pt.Status,
          @SubscriptionId = pt.SubscriptionId,
          @TenantId = pt.TenantId,
          @PlanId = s.SubscriptionPlanId,
          @HasReceipt = CASE WHEN pt.ReceiptData IS NULL THEN 0 ELSE 1 END,
          @Gateway = pt.Gateway
        FROM dbo.PaymentTransactions pt WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN dbo.Subscriptions s ON s.SubscriptionId = pt.SubscriptionId
        WHERE pt.PaymentTransactionId = @paymentId;

        IF @CurrentStatus IS NULL THROW 51002, 'PAYMENT_NOT_FOUND', 1;
        IF @CurrentStatus <> N'Pending' THROW 51003, 'PAYMENT_NOT_PENDING', 1;

        IF @status = N'Paid'
        BEGIN
          IF @Gateway = N'Manual' AND ISNULL(@HasReceipt, 0) = 0
            THROW 51006, 'PAYMENT_RECEIPT_REQUIRED', 1;

          UPDATE dbo.Subscriptions
          SET Status = N'Expired', UpdatedAt = @Now
          WHERE TenantId = @TenantId AND Status = N'Active' AND EndsAt <= @Now;

          UPDATE dbo.Subscriptions
          SET Status = N'Expired', UpdatedAt = @Now
          WHERE TenantId = @TenantId AND Status = N'Reserved' AND EndsAt <= @Now;

          IF EXISTS (
            SELECT 1 FROM dbo.Subscriptions WITH (UPDLOCK, HOLDLOCK)
            WHERE TenantId = @TenantId AND Status = N'Reserved'
              AND SubscriptionId <> @SubscriptionId
          ) THROW 51005, 'RESERVED_SUBSCRIPTION_EXISTS', 1;

          SELECT @DurationDays = DurationDays, @PlanMaxUsers = MaxUsers
          FROM dbo.SubscriptionPlans
          WHERE SubscriptionPlanId = @PlanId;

          IF @requestedStartsAt IS NOT NULL
          BEGIN
            SET @StartsAt = @requestedStartsAt;
          END
          ELSE
          BEGIN
            -- Preserve continuity when the previous subscription ended within
            -- the agreed three-day grace window. Outside that window, default
            -- to payment confirmation time; an operator may still choose a
            -- validated custom effective date in the admin UI.
            SELECT TOP (1) @StartsAt = EndsAt
            FROM dbo.Subscriptions WITH (UPDLOCK, HOLDLOCK)
            WHERE TenantId = @TenantId
              AND SubscriptionId <> @SubscriptionId
              AND Status = N'Active'
              AND EndsAt > @Now
            ORDER BY EndsAt DESC;

            IF @StartsAt IS NULL
            BEGIN
              SELECT TOP (1) @StartsAt = EndsAt
              FROM dbo.Subscriptions WITH (UPDLOCK, HOLDLOCK)
              WHERE TenantId = @TenantId
                AND SubscriptionId <> @SubscriptionId
                AND Status IN (N'Active', N'Expired')
                AND EndsAt <= @Now
                AND DATEADD(day, 3, EndsAt) > @Now
              ORDER BY EndsAt DESC, StartsAt DESC, SubscriptionId DESC;
            END;

            IF @StartsAt IS NULL SET @StartsAt = @Now;
          END;

          SET @EndsAt = DATEADD(day, @DurationDays, @StartsAt);
          IF @EndsAt <= @Now THROW 51008, 'SUBSCRIPTION_PERIOD_ALREADY_ENDED', 1;

          IF EXISTS (
            SELECT 1
            FROM dbo.Subscriptions existing WITH (UPDLOCK, HOLDLOCK)
            WHERE existing.TenantId = @TenantId
              AND existing.SubscriptionId <> @SubscriptionId
              AND existing.Status <> N'Cancelled'
              AND existing.StartsAt < @EndsAt
              AND existing.EndsAt > @StartsAt
          ) THROW 51007, 'SUBSCRIPTION_PERIOD_OVERLAP', 1;

          SET @TargetStatus = CASE WHEN @StartsAt <= @Now THEN N'Active' ELSE N'Reserved' END;

          UPDATE dbo.Subscriptions
          SET Status = @TargetStatus,
              StartsAt = @StartsAt,
              EndsAt = @EndsAt,
              UpdatedAt = @Now
          WHERE SubscriptionId = @SubscriptionId;

          IF @TargetStatus = N'Active'
          BEGIN
            UPDATE dbo.Tenants
            SET PlanMaxUsers = @PlanMaxUsers, UpdatedAt = @Now
            WHERE TenantId = @TenantId AND PlanMaxUsers <> @PlanMaxUsers;
          END;
        END
        ELSE IF @status = N'Failed'
        BEGIN
          UPDATE dbo.Subscriptions
          SET Status = N'Cancelled', UpdatedAt = @Now
          WHERE SubscriptionId = @SubscriptionId;
        END
        ELSE
          THROW 51004, 'REFUND_REQUIRES_PAID_TRANSACTION', 1;

        UPDATE dbo.PaymentTransactions
        SET Status = @status,
            GatewayTransactionId = COALESCE(@gatewayTransactionId, GatewayTransactionId),
            PaidAt = CASE WHEN @status = N'Paid' THEN @Now ELSE PaidAt END
        WHERE PaymentTransactionId = @paymentId;

        IF @status = N'Paid' AND OBJECT_ID(N'dbo.SystemEventLogs', N'U') IS NOT NULL
        BEGIN
          INSERT INTO dbo.SystemEventLogs(
            EventType, Severity, EntityType, EntityId, Message, Details, ActorUserId, CreatedAt
          )
          VALUES (
            N'Subscription.EffectivePeriodAssigned', N'Info', N'Subscription',
            CONVERT(NVARCHAR(100), @SubscriptionId),
            CASE
              WHEN @requestedStartsAt IS NULL
                THEN CONCAT(N'دوره اشتراک کسب‌وکار #', @TenantId, N' طبق زمان‌بندی خودکار تعیین شد.')
              ELSE CONCAT(N'تاریخ شروع مؤثر اشتراک کسب‌وکار #', @TenantId, N' توسط مدیر انتخاب شد.')
            END,
            CONCAT(
              N'StartsAt=', CONVERT(NVARCHAR(33), @StartsAt, 126),
              N'; EndsAt=', CONVERT(NVARCHAR(33), @EndsAt, 126),
              N'; Source=', CASE WHEN @requestedStartsAt IS NULL THEN N'Automatic' ELSE N'OperatorSelected' END
            ),
            @actorUserId, @Now
          );
        END;

        COMMIT TRANSACTION;

        SELECT
          @TenantId AS TenantId,
          @SubscriptionId AS SubscriptionId,
          @status AS Status,
          @StartsAt AS StartsAt,
          @EndsAt AS EndsAt;
      `);

    const payment = result.recordset[0];
    await notifyRepairSubscriptionCacheInvalidation(payment.TenantId);

    return NextResponse.json({
      payment: {
        tenantId: String(payment.TenantId),
        subscriptionId: String(payment.SubscriptionId),
        status: String(payment.Status),
        startsAt: payment.StartsAt,
        endsAt: payment.EndsAt,
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (cause) {
    const error = cause as { number?: number };
    if (error.number === 51002) return fail("پرداخت پیدا نشد.", 404);
    if (error.number === 51003) return fail("فقط پرداخت در انتظار بررسی قابل تغییر است.", 409);
    if (error.number === 51004) return fail("برای بازپرداخت، ابتدا باید تراکنش پرداخت‌شده و گردش مالی تعریف شود.", 409);
    if (error.number === 51005) return fail("این کسب‌وکار از قبل اشتراک رزرو دارد؛ ابتدا وضعیت آن را مشخص کنید.", 409);
    if (error.number === 51006) return fail("برای تأیید پرداخت دستی، ابتدا باید رسید پرداخت ثبت شود.", 409);
    if (error.number === 51007) return fail("بازه انتخاب‌شده با یک اشتراک دیگر هم‌پوشانی دارد. تاریخ شروع را اصلاح کنید.", 409);
    if (error.number === 51008) return fail("با تاریخ انتخاب‌شده، دوره اشتراک پیش از تأیید پرداخت به پایان می‌رسد.", 409);
    return fail("به‌روزرسانی وضعیت پرداخت انجام نشد.", 503);
  }
}
