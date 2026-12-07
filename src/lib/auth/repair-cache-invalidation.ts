/** Best-effort invalidation of the single-process Repair subscription cache. */
export async function notifyRepairSubscriptionCacheInvalidation(tenantId: string | number): Promise<void> {
  const baseUrl = process.env.REPAIR_APP_URL?.trim().replace(/\/+$/, "");
  const integrationSecret = process.env.REPAIR_INTEGRATION_SECRET?.trim() ?? "";
  if (!baseUrl || Buffer.byteLength(integrationSecret, "utf8") < 32) return;

  try {
    const response = await fetch(`${baseUrl}/api/internal/subscription/cache/invalidate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-repair-integration-key": integrationSecret,
      },
      body: JSON.stringify({ tenantId: String(tenantId) }),
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) {
      console.warn("Repair subscription cache invalidation was not accepted", {
        tenantId: String(tenantId),
        status: response.status,
      });
    }
  } catch (error) {
    // The Repair cache has a 30-second hard TTL, so a failed notification must
    // never roll back a payment/trial decision that already committed.
    console.warn("Repair subscription cache invalidation failed", {
      tenantId: String(tenantId),
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
}
