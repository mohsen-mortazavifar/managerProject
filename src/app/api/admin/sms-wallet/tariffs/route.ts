import { NextResponse } from "next/server";
import { getSqlPool, sql } from "@/lib/db";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  try {
    const pool = await getSqlPool();
    const result = await pool.request().query(`
      SELECT N'Base' AS Scope, CAST(NULL AS BIGINT) AS TenantId,
             Encoding, CONVERT(VARCHAR(30), PricePerSegmentToman) AS PricePerSegmentToman, Version, ValidFrom, ValidTo
      FROM dbo.SmsBaseTariffs
      UNION ALL
      SELECT N'Tenant', TenantId, Encoding, CONVERT(VARCHAR(30), PricePerSegmentToman) AS PricePerSegmentToman, Version, ValidFrom, ValidTo
      FROM dbo.SmsTenantTariffs
      ORDER BY ValidFrom DESC;
    `);
    return NextResponse.json({
      tariffs: result.recordset.map(row => ({
        ...row,
        pricePerSegmentToman: String(row.PricePerSegmentToman),
        tenantId: row.TenantId == null ? null : String(row.TenantId),
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("GET SMS tariffs failed", error);
    return NextResponse.json({ error: "دریافت تعرفه‌های پیامک ممکن نشد." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "بدنه درخواست معتبر نیست." }, { status: 400 });
  }

  const input = body as {
    scope?: unknown; tenantId?: unknown; encoding?: unknown;
    pricePerSegmentToman?: unknown; version?: unknown;
  };
  const scope = input.scope === "Tenant" ? "Tenant" : input.scope === "Base" ? "Base" : null;
  const encoding = input.encoding === "GSM7" || input.encoding === "UCS2" ? input.encoding : null;
  const priceText = typeof input.pricePerSegmentToman === "string"
    ? input.pricePerSegmentToman.trim()
    : typeof input.pricePerSegmentToman === "number" && Number.isSafeInteger(input.pricePerSegmentToman)
      ? String(input.pricePerSegmentToman) : "";
  const version = typeof input.version === "string" ? input.version.trim() : "";

  if (!scope || !encoding || !/^\d{1,15}$/.test(priceText) || version.length < 1 || version.length > 50) {
    return NextResponse.json({ error: "اطلاعات تعرفه معتبر نیست." }, { status: 400 });
  }
  if (scope === "Tenant" &&
      (typeof input.tenantId !== "string" || !/^\d{1,19}$/.test(input.tenantId) || BigInt(input.tenantId) <= 0n)) {
    return NextResponse.json({ error: "شناسه تعمیرگاه برای تعرفه اختصاصی الزامی است." }, { status: 400 });
  }

  const pool = await getSqlPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    if (scope === "Base") {
      await new sql.Request(transaction)
        .input("encoding", sql.NVarChar(10), encoding)
        .query(`
          UPDATE dbo.SmsBaseTariffs
          SET ValidTo = SYSUTCDATETIME()
          WHERE Encoding = @encoding AND ValidTo IS NULL;
        `);
      await new sql.Request(transaction)
        .input("encoding", sql.NVarChar(10), encoding)
        .input("price", sql.BigInt, priceText)
        .input("version", sql.NVarChar(50), version)
        .input("actorId", sql.BigInt, auth.user.userId)
        .query(`
          INSERT dbo.SmsBaseTariffs
            (Encoding, PricePerSegmentToman, Version, ValidFrom, ChangedByUserId)
          VALUES(@encoding, @price, @version, SYSUTCDATETIME(), @actorId);
        `);
    } else {
      const tenantId = input.tenantId as string;
      const tenant = await new sql.Request(transaction)
        .input("tenantId", sql.BigInt, tenantId)
        .query("SELECT TenantId FROM dbo.Tenants WHERE TenantId=@tenantId AND DeletedAt IS NULL;");
      if (!tenant.recordset[0]) {
        await transaction.rollback();
        return NextResponse.json({ error: "تعمیرگاه پیدا نشد." }, { status: 404 });
      }
      await new sql.Request(transaction)
        .input("tenantId", sql.BigInt, tenantId)
        .input("encoding", sql.NVarChar(10), encoding)
        .query(`
          UPDATE dbo.SmsTenantTariffs
          SET ValidTo = SYSUTCDATETIME()
          WHERE TenantId = @tenantId AND Encoding = @encoding AND ValidTo IS NULL;
        `);
      await new sql.Request(transaction)
        .input("tenantId", sql.BigInt, tenantId)
        .input("encoding", sql.NVarChar(10), encoding)
        .input("price", sql.BigInt, priceText)
        .input("version", sql.NVarChar(50), version)
        .input("actorId", sql.BigInt, auth.user.userId)
        .query(`
          INSERT dbo.SmsTenantTariffs
            (TenantId, Encoding, PricePerSegmentToman, Version, ValidFrom, ChangedByUserId)
          VALUES(@tenantId, @encoding, @price, @version, SYSUTCDATETIME(), @actorId);
        `);
    }

    await transaction.commit();
    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    try { await transaction.rollback(); } catch { /* already closed */ }
    console.error("POST SMS tariff failed", error);
    return NextResponse.json({ error: "ثبت تعرفه پیامک ممکن نشد." }, { status: 503 });
  }
}
