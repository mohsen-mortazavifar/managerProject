import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireAuth } from "@/lib/auth/guard";
import { hasSmsEntitlementForTenant } from "@/lib/auth/subscription";
import { hasTenantSecurityPermission } from "@/lib/tenant-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
type Context = { params: Promise<{ tenantId: string; requestId: string }> };

function fail(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: Context) {
  const auth = await requireAuth(request);
  if (!auth.ok) return auth.response;
  const { tenantId, requestId } = await context.params;
  if (!/^\d{1,19}$/.test(tenantId) || BigInt(tenantId) <= 0n ||
      !/^[1-9]\d{0,18}$/.test(requestId)) return fail("شناسه تعمیرگاه یا درخواست معتبر نیست.", 400);

  let form: FormData;
  try { form = await request.formData(); } catch { return fail("فرم ارسال‌شده معتبر نیست.", 400); }
  const file = form.get("receipt");
  if (!(file instanceof File) || file.size === 0) return fail("فایل رسید را انتخاب کنید.", 400);
  if (file.size > MAX_FILE_SIZE) return fail("حجم رسید باید حداکثر ۵ مگابایت باشد.", 413);
  if (!allowedTypes.has(file.type)) return fail("فرمت رسید باید JPG، PNG، WEBP یا PDF باشد.", 415);

  const bytes = Buffer.from(await file.arrayBuffer());
  const isPdf = bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isWebp = bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
  if (!(isPdf || isPng || isJpeg || isWebp)) return fail("محتوای فایل با فرمت اعلام‌شده مطابقت ندارد.", 415);
  const contentType = isPdf ? "application/pdf" : isPng ? "image/png" : isJpeg ? "image/jpeg" : "image/webp";
  const fileName = file.name.replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 255);
  const digest = createHash("sha256").update(bytes).digest();

  try {
    const pool = await getSqlPool();
    const membership = await pool.request()
      .input("userId", sql.BigInt, auth.user.userId)
      .input("tenantId", sql.BigInt, tenantId)
      .query(`
        SELECT TOP (1) tu.IsOwner
        FROM dbo.TenantUsers tu
        INNER JOIN dbo.Tenants t ON t.TenantId = tu.TenantId
        WHERE tu.UserId=@userId AND tu.TenantId=@tenantId
          AND tu.IsActive=1
          AND t.DeletedAt IS NULL AND t.Status=N'Active';
      `);
    const member = membership.recordset[0];
    if (!member) return fail("عضویت فعال در این تعمیرگاه پیدا نشد.", 403);
    if (!member.IsOwner &&
        !(await hasTenantSecurityPermission(tenantId, auth.user.userId, "sms-wallet.manage"))) {
      return fail("مجوز بارگذاری رسید شارژ پیامک را ندارید.", 403);
    }
    if (!(await hasSmsEntitlementForTenant(tenantId))) {
      return fail("این کسب‌وکار مجوز فعال استفاده از سرویس پیامک را ندارد.", 403);
    }

    const updated = await pool.request()
      .input("requestId", sql.BigInt, requestId)
      .input("tenantId", sql.BigInt, tenantId)
      .input("data", sql.VarBinary(sql.MAX), bytes)
      .input("fileName", sql.NVarChar(255), fileName)
      .input("contentType", sql.NVarChar(100), contentType)
      .input("sha256", sql.VarBinary(32), digest)
      .query(`
        UPDATE dbo.SmsTopUpRequests
        SET ReceiptData=@data, ReceiptFileName=@fileName,
            ReceiptContentType=@contentType, ReceiptSha256=@sha256,
            ReceiptUploadedAt=SYSUTCDATETIME(), UpdatedAt=SYSUTCDATETIME()
        WHERE SmsTopUpRequestId=@requestId AND TenantId=@tenantId AND Status=N'Pending';
        SELECT @@ROWCOUNT AS Changed;
      `);
    if (updated.recordset[0]?.Changed !== 1)
      return fail("درخواست پیدا نشد یا قبلاً تعیین تکلیف شده است.", 409);
    return NextResponse.json({ requestId, receiptUploaded: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("SMS top-up receipt upload failed", error);
    return fail("ذخیره رسید انجام نشد. Migration رسید کیف پول پیامک را بررسی کنید.", 503);
  }
}
