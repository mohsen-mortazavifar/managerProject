import { NextResponse } from "next/server";
import { requireSystemAdmin } from "@/lib/auth/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getTaskFlowConfig() {
  const baseUrl = process.env.TASKFLOW_API_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.TASKFLOW_API_KEY?.trim();
  if (!baseUrl || !apiKey) throw new Error("TASKFLOW_API_URL and TASKFLOW_API_KEY must be configured.");
  const url = new URL(baseUrl);
  if (process.env.NODE_ENV === "production" && url.protocol !== "https:")
    throw new Error("TASKFLOW_API_URL must use HTTPS in production.");
  return { baseUrl, apiKey };
}

async function forwardTaskFlowResponse(response: Response) {
  const data = await response.json().catch(() => ({ error: "TaskFlow returned an invalid response." }));

  // A 401 from TaskFlow means the server-to-server credential failed.
  // It must not be interpreted by the browser as an expired administrator session.
  if (response.status === 401) {
    console.error("TaskFlow rejected the managerProject service credential.");
    return NextResponse.json(
      { error: "احراز هویت ارتباط با TaskFlow ناموفق است. تنظیمات کلید سرویس را بررسی کنید." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(data, {
    status: response.status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  const auth = await requireSystemAdmin(request);
  if (!auth.ok) return auth.response;

  try {
    const { baseUrl, apiKey } = getTaskFlowConfig();
    const incoming = new URL(request.url);
    const target = new URL("/api/sms/reconciliation/needs-review", baseUrl);
    target.search = incoming.search;
    const response = await fetch(target, {
      headers: { "x-taskflow-api-key": apiKey, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    return await forwardTaskFlowResponse(response);
  } catch (error) {
    console.error("GET ambiguous SMS reconciliation queue failed", error);
    return NextResponse.json({ error: "ارتباط با TaskFlow برقرار نشد. تنظیمات اتصال را بررسی کنید." }, { status: 503 });
  }
}
