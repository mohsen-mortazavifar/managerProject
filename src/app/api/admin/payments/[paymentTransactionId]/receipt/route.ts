import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ paymentTransactionId: string }> }) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  const { paymentTransactionId } = await context.params;
  if (!/^[1-9]\d{0,18}$/.test(paymentTransactionId)) {
    return NextResponse.json({ error: "شناسه پرداخت معتبر نیست." }, { status: 400 });
  }

  let failureStage: "connection" | "query" = "connection";

  try {
    const pool = await getSqlPool();

    failureStage = "query";
    const result = await pool.request().input("paymentId", sql.BigInt, paymentTransactionId).query(
      "SELECT ReceiptData, ReceiptFileName, ReceiptContentType " +
      "FROM dbo.PaymentTransactions " +
      "WHERE PaymentTransactionId = @paymentId AND ReceiptData IS NOT NULL;"
    );

    const row = result.recordset[0] as {
      ReceiptData: Buffer;
      ReceiptFileName: string | null;
      ReceiptContentType: string | null;
    } | undefined;

    if (!row) {
      return NextResponse.json({ error: "فایل رسید پیدا نشد." }, { status: 404 });
    }

    const safeName = String(row.ReceiptFileName || "receipt").replace(/[\u0000-\u001F\u007F"\\]/g, "_");
    const asciiFileName = safeName.replace(/[^\x20-\x7E]/g, "_");
    const encodedFileName = encodeURIComponent(safeName).replace(/[!'()*]/g, (char) =>
      "%" + char.charCodeAt(0).toString(16).toUpperCase()
    );
    const allowedContentTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
    const contentType = allowedContentTypes.includes(row.ReceiptContentType || "")
      ? row.ReceiptContentType!
      : "application/octet-stream";

    return new NextResponse(new Uint8Array(row.ReceiptData), {
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": "inline; filename=\"" + asciiFileName + "\"; filename*=UTF-8''" + encodedFileName,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error: unknown) {
    const details = error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : { message: String(error) };

    console.error("[admin-payment-receipt] Failed to load receipt.", {
      paymentTransactionId,
      stage: failureStage,
      ...details,
      ...(typeof error === "object" && error !== null
        ? {
            code: "code" in error ? error.code : undefined,
            number: "number" in error ? error.number : undefined,
          }
        : {}),
    });

    return NextResponse.json(
      { error: "دریافت رسید با خطای سرور مواجه شد." },
      { status: 500 },
    );
  }
}
