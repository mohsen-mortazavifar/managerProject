import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const status = (searchParams.get("status") || "Pending").trim();
  if (!["Pending", "Approved", "Rejected", "Cancelled", "All"].includes(status)) {
    return NextResponse.json({ error: "وضعیت درخواست معتبر نیست." }, { status: 400 });
  }

  try {
    const pool = await getSqlPool();
    const result = await pool.request()
      .input("status", sql.NVarChar(20), status)
      .query(`
        SELECT TOP (200)
          CONVERT(VARCHAR(30), r.SmsTopUpRequestId) AS SmsTopUpRequestId,
          CONVERT(VARCHAR(30), r.TenantId) AS TenantId, t.Name AS TenantName, t.Code AS TenantCode,
          CONVERT(VARCHAR(30), r.AmountToman) AS AmountToman, r.TrackingNumber, r.ReceiptFileKey, r.Status,
          r.TenantDescription, r.AdminDescription, r.CreatedAt, r.DecidedAt, r.ReceiptUploadedAt,
          r.DecidedByUserId, r.WalletTransactionId
        FROM dbo.SmsTopUpRequests r
        INNER JOIN dbo.Tenants t ON t.TenantId = r.TenantId
        WHERE (@status = N'All' OR r.Status = @status)
        ORDER BY CASE WHEN r.Status = N'Pending' THEN 0 ELSE 1 END,
                 r.CreatedAt DESC, r.SmsTopUpRequestId DESC;
      `);
    return NextResponse.json({
      requests: result.recordset.map(row => ({ ...row, amountToman: String(row.AmountToman) })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("GET SMS top-up admin queue failed", error);
    return NextResponse.json({ error: "دریافت درخواست‌های شارژ ممکن نشد." }, { status: 503 });
  }
}
