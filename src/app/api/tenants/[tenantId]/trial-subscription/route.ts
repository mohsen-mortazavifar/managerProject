import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";
import { notifyRepairSubscriptionCacheInvalidation } from "@/lib/auth/repair-cache-invalidation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ tenantId: string }> };
const fail = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request, context: Context) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  const { tenantId } = await context.params;
  if (!/^[1-9]\\d{0,18}$/.test(tenantId)) return fail("شناسه کسب‌وکار معتبر نیست.", 400);

  let body: unknown;
  try { body = await request.json(); } catch { return fail("بدنه درخواست معتبر نیست.", 400); }
  const planId = (body as { subscriptionPlanId?: unknown } | null)?.subscriptionPlanId;
  if (typeof planId !== "string" || !/^[1-9]\\d{0,18}$/.test(planId))
    return fail("شناسه پلن آزمایشی معتبر نیست.", 400);

  try {
    const pool = await getSqlPool();
    const result = await pool.request()
      .input("tenantId", sql.BigInt, tenantId)
      .input("planId", sql.BigInt, planId)
      .input("reviewerId", sql.BigInt, auth.user.userId)
      .query(`
        SET XACT_ABORT ON;
        BEGIN TRANSACTION;

        DECLARE
          @TenantStatus NVARCHAR(30),
          @PlanName NVARCHAR(120),
          @DurationDays INT,
          @PlanMaxUsers INT,
          @SubscriptionId BIGINT,
          @TrialRequestId BIGINT,
          @StartAt DATETIME2(3),
          @EndAt DATETIME2(3),
          @ActiveEndsAt DATETIME2(3),
          @SubscriptionStatus NVARCHAR(30);

        SELECT @TenantStatus=Status
        FROM dbo.Tenants WITH (UPDLOCK,HOLDLOCK)
        WHERE TenantId=@tenantId AND DeletedAt IS NULL;

        IF @TenantStatus IS NULL THROW 51201,'TENANT_NOT_FOUND',1;
        IF @TenantStatus=N'Suspended' THROW 51202,'TENANT_SUSPENDED',1;

        SELECT @PlanName=Name,@DurationDays=DurationDays,@PlanMaxUsers=MaxUsers
        FROM dbo.SubscriptionPlans WITH (UPDLOCK,HOLDLOCK)
        WHERE SubscriptionPlanId=@planId AND IsActive=1 AND IsTrial=1 AND Price=0 AND DiscountPercent=0;

        IF @PlanName IS NULL THROW 51203,'TRIAL_PLAN_NOT_AVAILABLE',1;

        UPDATE dbo.Subscriptions
        SET Status=N'Expired',UpdatedAt=SYSUTCDATETIME()
        WHERE TenantId=@tenantId AND Status IN (N'Active',N'Reserved') AND EndsAt<=SYSUTCDATETIME();

        IF EXISTS (
          SELECT 1 FROM dbo.Subscriptions WITH (UPDLOCK,HOLDLOCK)
          WHERE TenantId=@tenantId AND Status=N'Reserved'
        ) THROW 51204,'RESERVED_SUBSCRIPTION_EXISTS',1;

        IF EXISTS (
          SELECT 1 FROM dbo.Subscriptions s WITH (UPDLOCK,HOLDLOCK)
          LEFT JOIN dbo.PaymentTransactions pt WITH (UPDLOCK,HOLDLOCK) ON pt.SubscriptionId=s.SubscriptionId
          WHERE s.TenantId=@tenantId AND (
            s.Status=N'PendingApproval' OR
            (s.Status=N'PendingPayment' AND pt.Status=N'Pending' AND pt.Gateway=N'Manual')
          )
        ) THROW 51205,'PENDING_SUBSCRIPTION_EXISTS',1;

        IF EXISTS (SELECT 1 FROM dbo.TenantTrialRequests WITH (UPDLOCK,HOLDLOCK) WHERE TenantId=@tenantId)
          OR EXISTS (
            SELECT 1 FROM dbo.Subscriptions s
            INNER JOIN dbo.SubscriptionPlans p ON p.SubscriptionPlanId=s.SubscriptionPlanId
            WHERE s.TenantId=@tenantId AND p.IsTrial=1
          )
          THROW 51206,'TRIAL_ALREADY_USED',1;

        SELECT TOP(1) @ActiveEndsAt=EndsAt
        FROM dbo.Subscriptions WITH (UPDLOCK,HOLDLOCK)
        WHERE TenantId=@tenantId AND Status=N'Active' AND StartsAt<=SYSUTCDATETIME() AND EndsAt>SYSUTCDATETIME()
        ORDER BY EndsAt DESC;

        IF @ActiveEndsAt IS NULL
        BEGIN
          SET @StartAt=SYSUTCDATETIME();
          SET @SubscriptionStatus=N'Active';
        END
        ELSE
        BEGIN
          SET @StartAt=@ActiveEndsAt;
          SET @SubscriptionStatus=N'Reserved';
        END;

        SET @EndAt=DATEADD(day,@DurationDays,@StartAt);

        INSERT INTO dbo.Subscriptions
          (TenantId,SubscriptionPlanId,Status,StartsAt,EndsAt,PriceAtSubscription,CreatedAt,UpdatedAt)
        VALUES
          (@tenantId,@planId,@SubscriptionStatus,@StartAt,@EndAt,0,SYSUTCDATETIME(),SYSUTCDATETIME());

        SET @SubscriptionId=SCOPE_IDENTITY();

        INSERT INTO dbo.TenantTrialRequests
          (TenantId,SubscriptionPlanId,SubscriptionId,Status,RequestedAt,ReviewedAt,ReviewedByUserId,ReviewNote)
        VALUES
          (@tenantId,@planId,@SubscriptionId,N'Approved',SYSUTCDATETIME(),SYSUTCDATETIME(),@reviewerId,N'اختصاص مستقیم پلن آزمایشی توسط مدیر سیستم');

        SET @TrialRequestId=SCOPE_IDENTITY();

        IF @SubscriptionStatus=N'Active'
          UPDATE dbo.Tenants SET PlanMaxUsers=@PlanMaxUsers,UpdatedAt=SYSUTCDATETIME()
          WHERE TenantId=@tenantId AND PlanMaxUsers<>@PlanMaxUsers;

        COMMIT TRANSACTION;

        SELECT @SubscriptionId AS SubscriptionId,@TrialRequestId AS TrialRequestId,
          @SubscriptionStatus AS Status,@StartAt AS StartsAt,@EndAt AS EndsAt,@PlanName AS PlanName;
      `);

    const row = result.recordset[0];
    await notifyRepairSubscriptionCacheInvalidation(tenantId);
    return NextResponse.json({
      subscription: {
        subscriptionId: String(row.SubscriptionId),
        trialRequestId: String(row.TrialRequestId),
        status: String(row.Status),
        startsAt: row.StartsAt,
        endsAt: row.EndsAt,
        planName: String(row.PlanName)
      }
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (cause) {
    const error = cause as { number?: number };
    if (error.number === 51201) return fail("کسب‌وکار پیدا نشد.", 404);
    if (error.number === 51202) return fail("برای کسب‌وکار معلق امکان اختصاص پلن وجود ندارد.", 409);
    if (error.number === 51203) return fail("پلن آزمایشی فعال و معتبری با این شناسه پیدا نشد.", 409);
    if (error.number === 51204) return fail("این کسب‌وکار از قبل یک اشتراک رزرو دارد.", 409);
    if (error.number === 51205) return fail("برای این کسب‌وکار یک سفارش یا درخواست اشتراک باز وجود دارد. ابتدا آن را تعیین تکلیف کنید.", 409);
    if (error.number === 51206) return fail("این کسب‌وکار قبلاً درخواست یا اشتراک آزمایشی داشته است.", 409);
    return fail("اختصاص پلن آزمایشی انجام نشد. ساختار دیتابیس و Migrationهای اشتراک را بررسی کنید.", 503);
  }
}
