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
    const data = await response.json().catch(() => ({ error: "TaskFlow returned an invalid response." }));
    return NextResponse.json(data, { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("GET ambiguous SMS reconciliation queue failed", error);
    return NextResponse.json({ error: "ارتباط با TaskFlow برقرار نشد. تنظیمات اتصال را بررسی کنید." }, { status: 503 });
  }
}
