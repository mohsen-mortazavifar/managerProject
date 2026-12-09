import { timingSafeEqual } from "node:crypto";

/** Trusts only server-to-server calls carrying the configured Repair integration key. */
export function isRepairIntegrationRequest(request: Request): boolean {
  const expected = process.env.REPAIR_INTEGRATION_SECRET?.trim() ?? "";
  const supplied = request.headers.get("x-repair-integration-key") ?? "";
  if (Buffer.byteLength(expected, "utf8") < 32) return false;
  const expectedBytes = Buffer.from(expected, "utf8");
  const suppliedBytes = Buffer.from(supplied, "utf8");
  return expectedBytes.length === suppliedBytes.length &&
    timingSafeEqual(expectedBytes, suppliedBytes);
}
