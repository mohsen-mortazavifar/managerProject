import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ smsMessageId: string }> };

function keyFingerprint(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);
}

export async function POST(request: Request, context: Context) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  const { smsMessageId } = await context.params;
  if (!/^[1-9]\d{0,18}$/.test(smsMessageId))
    return NextResponse.json({ error: "شناسه پیامک معتبر نیست." }, { status: 400 });

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body))
    return NextResponse.json({ error: "اطلاعات تعیین تکلیف معتبر نیست." }, { status: 400 });

  try {
    const baseUrl = process.env.TASKFLOW_API_URL?.trim().replace(/\/+$/, "");
    const apiKey = process.env.TASKFLOW_API_KEY?.trim();
    if (!baseUrl || !apiKey) throw new Error("TASKFLOW_API_URL and TASKFLOW_API_KEY must be configured.");

    const target = new URL(\`/api/sms/reconciliation/\${encodeURIComponent(smsMessageId)}\`, baseUrl);
    if (process.env.NODE_ENV === "production" && target.protocol !== "https:")
      throw new Error("TASKFLOW_API_URL must use HTTPS in production.");

    const response = await fetch(target, {
      method: "POST",
      headers: {
        "x-taskflow-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });

    const data = await response.json().catch(() => ({ error: "TaskFlow returned an invalid response." }));

    if (response.status === 401 || response.status === 403) {
      console.error("TaskFlow rejected managerProject service credentials during reconciliation.", {
        upstreamStatus: response.status,
        apiKeyFingerprint: keyFingerprint(apiKey),
      });
      return NextResponse.json(
        { error: "ارتباط امن با TaskFlow احراز هویت نشد. مقدار کلید سرویس دو برنامه را بررسی کنید." },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(data, {
      status: response.status,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("POST ambiguous SMS reconciliation failed", error);
    return NextResponse.json({ error: "ارتباط با TaskFlow برقرار نشد. تنظیمات اتصال را بررسی کنید." }, { status: 503 });
  }
}
