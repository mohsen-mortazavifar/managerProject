# SMS Wallet and Billing

## Ownership

- Repair_Master.dbo.SmsWallets owns paid/bonus balances and reserved amounts.
- Repair_Master.dbo.SmsWalletTransactions is the immutable wallet ledger. It records balance and reservation deltas with a unique idempotency key.
- Repair_Master.dbo.SmsTopUpRequests owns manual top-up requests and approval state.
- Repair_Master.dbo.SmsBaseTariffs and SmsTenantTariffs hold versioned segment prices.
- TaskFlow dbo.SmsMessages remains the operational message record and stores encoding, segment count, price snapshot, reservation ID and settlement state.
- Tenant notification.SmsLogs remains the local delivery-history projection. No SmsUsageRecords table is introduced.

## Migration and activation order

1. Ensure the tenant subscription and SMS wallet schema migrations have been applied.
2. Execute `database/master-migrations/20261130_sms_wallet_billing.sql` manually against Repair_Master. The managerProject master-migration directory is not currently run by the tenant migration worker.
3. Execute `database/master-migrations/20261201_sms_topup_receipts.sql` against Repair_Master to enable receipt attachments.
4. Apply tenant migration `V31_20261206_AddReceptionSmsPermissions.sql` to grant the Reception role SMS history, single-message retry, and wallet view/top-up permissions.
5. Configure base tariffs for both GSM7 and UCS2 through /admin/sms-wallet. No monetary tariff is seeded automatically.
6. Apply TaskFlow central migrations 012 and 013 in order against the central TaskFlow database.
7. Deploy the matching TaskFlow Worker build with TenantRegistry:ConnectionString pointing to Repair_Master and SmsBilling:Enabled=false.
8. Create a funded test wallet using a manual top-up request or a bonus credit. Test reservation, capture, release, insufficient balance, retry and manual reconciliation.
9. Only after successful end-to-end tests, set SmsBilling:Enabled=true and restart the Worker.

## Financial rules

- All amounts are integer Toman (BIGINT).
- Reservation allocates bonus credit first, then paid credit.
- Provider acceptance captures the reservation. A definitive provider rejection releases it.
- An ambiguous provider outcome keeps the reservation for manual reconciliation; it is never blindly resent.
- TaskFlow's wallet reconciliation service retries capture/release after a cross-database interruption.
- SmsWalletTransactions is the financial source of truth. TaskFlow billing columns are operational snapshots, not a second ledger.
- Each send attempt has its own reservation ID. A definitive rejection releases that attempt; an explicitly requeued message receives a fresh reservation ID only when it is a genuinely new send attempt.
- An insufficient-balance send is retried by a background service after wallet funds become available. The same logical SmsMessageId is retained; a new Job and idempotency key are created transactionally. Automatic requeue is bounded to 10 attempts and never applies to ambiguous provider submissions.
- Actual provider cost remains NULL unless imported from a verified ParsGreen statement/invoice or other authoritative settlement source. The import endpoint requires a source and reference and rejects conflicting second imports; it does not calculate cost from the tenant tariff.
- Ambiguous submissions can be reviewed through the internal TaskFlow API. A manual decision requires evidence and causes the existing wallet reconciliation worker to capture or release the held reservation.

## API endpoints

Tenant-facing authenticated APIs:
- GET /api/sms-wallet/{tenantId}
- GET /api/sms-wallet/{tenantId}/entitlement
- POST /api/sms-wallet/{tenantId}/topups
- POST /api/sms-wallet/{tenantId}/topups/{requestId}/receipt

System-admin APIs:
- GET /api/admin/sms-wallet/topups
- PATCH /api/admin/sms-wallet/topups/{requestId}
- GET /api/admin/sms-wallet/topups/{requestId}/receipt
- GET|POST /api/admin/sms-wallet/tariffs
- POST /api/admin/sms-wallet/{tenantId}/bonus

The managerProject server must also be configured with `TASKFLOW_API_URL` (internal HTTPS base URL) and `TASKFLOW_API_KEY` (the same secret configured in TaskFlow). These variables are server-only; never expose the TaskFlow API key to browser code. The protected operator console is `/admin/sms-reconciliation`.

SMS entitlement requires an active tenant subscription whose plan has `MaxSmsPerMonth > 0`, an active tenant, and an enabled wallet. Here `MaxSmsPerMonth` is used as the plan's SMS-feature switch; this change does not add monthly usage-count enforcement.

The Repair application checks this entitlement immediately before creating each customer SMS outbox record. If entitlement is disabled or the Manager API cannot provide a valid response, no SMS record or send job is created; the underlying repair operation continues. Entitlement is enforced in the application message-creation path; no SQL trigger is required.

Direct Master wallet/top-up/receipt calls remain owner-only. The Repair application may delegate an authenticated server-to-server request using `x-repair-integration-key`; configure Repair's `MASTER_REPAIR_INTEGRATION_KEY` to exactly match Master's `REPAIR_INTEGRATION_SECRET` (server-only, at least 32 bytes). Master still validates the bearer token and active tenant membership, while Repair enforces the user's `notifications.*` and `sms-wallet.*` permissions before proxying. Reception receives all-tenant SMS history, single-message retry, wallet viewing, and top-up-request permissions through V31.

The top-up receipt accepts JPG, PNG, WEBP or PDF up to 5 MB and applies only to pending top-up requests. Admin retrieval requires system-admin authorization. Receipt bytes are stored in Repair_Master with SHA-256 metadata.

## SQL permissions for TaskFlow Worker

The SQL principal configured in TaskFlow Worker's TenantRegistry:ConnectionString must already be able to read dbo.TenantDatabases. Grant only the additional billing permissions it needs in Repair_Master (replace the principal name):

```sql
GRANT SELECT ON dbo.SmsPricingProfiles TO [TaskFlowWorkerUser];
GRANT SELECT ON dbo.SmsBaseTariffs TO [TaskFlowWorkerUser];
GRANT SELECT ON dbo.SmsTenantTariffs TO [TaskFlowWorkerUser];
GRANT EXECUTE ON dbo.usp_SmsWallet_Reserve TO [TaskFlowWorkerUser];
GRANT EXECUTE ON dbo.usp_SmsWallet_FinalizeReservation TO [TaskFlowWorkerUser];
```

Do not grant the Worker direct UPDATE/INSERT/DELETE permissions on wallet tables. Wallet balance changes must go through the atomic stored procedures.

Provider cost fields are intentionally nullable. Do not populate ActualProviderCostToman from the tenant tariff or estimated charge. It may be filled only from an authoritative ParsGreen cost response/report after its unit (Toman/Rial/other) is verified.
