import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ requestId: string }> }) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;
  const { requestId } = await context.params;
  if (!/^[1-9]\d{0,18}$/.test(requestId))
    return NextResponse.json({ error: "شناسه درخواست معتبر نیست." }, { status: 400 });
  try {
    const pool = await getSqlPool();
    const result = await pool.request().input("requestId", sql.BigInt, requestId).query(`
      SELECT ReceiptData, ReceiptFileName, ReceiptContentType
      FROM dbo.SmsTopUpRequests
      WHERE SmsTopUpRequestId=@requestId AND ReceiptData IS NOT NULL;
    `);
    const row = result.recordset[0] as
      | { ReceiptData: Buffer; ReceiptFileName: string; ReceiptContentType: string }
      | undefined;
    if (!row) return NextResponse.json({ error: "فایل رسید پیدا نشد." }, { status: 404 });
    const safeName = String(row.ReceiptFileName || "sms-topup-receipt").replace(/["\\\r\n]/g, "_");
    const contentType = ["image/jpeg","image/png","image/webp","application/pdf"].includes(row.ReceiptContentType)
      ? row.ReceiptContentType : "application/octet-stream";
    return new NextResponse(new Uint8Array(row.ReceiptData), {
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `inline; filename="${safeName}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("SMS top-up receipt retrieval failed", error);
    return NextResponse.json({ error: "دریافت رسید ممکن نشد." }, { status: 503 });
  }
}
