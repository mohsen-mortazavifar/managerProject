# SMS Wallet and Billing

## Ownership

- Repair_Master.dbo.SmsWallets owns paid/bonus balances and reserved amounts.
- Repair_Master.dbo.SmsWalletTransactions is the immutable wallet ledger. It records balance and reservation deltas with a unique idempotency key.
- Repair_Master.dbo.SmsTopUpRequests owns manual top-up requests and approval state.
- Repair_Master.dbo.SmsBaseTariffs and SmsTenantTariffs hold versioned segment prices.
- TaskFlow dbo.SmsMessages remains the operational message record and stores encoding, segment count, price snapshot, reservation ID and settlement state.
- Tenant notification.SmsLogs remains the local delivery-history projection. No SmsUsageRecords table is introduced.

## Migration and activation order

1. Back up Repair_Master.
2. Execute database/master-migrations/20261130_sms_wallet_billing.sql manually against Repair_Master. The managerProject master-migration directory is not currently run by the tenant migration worker.
3. Configure base tariffs for both GSM7 and UCS2 through /admin/sms-wallet. No monetary tariff is seeded automatically.
4. Apply TaskFlow central migration database/012_sms_wallet_billing_execution.sql against the central TaskFlow database.
5. Deploy the matching TaskFlow Worker build with TenantRegistry:ConnectionString pointing to Repair_Master and SmsBilling:Enabled=false.
6. Create a funded test wallet using a manual top-up request or a bonus credit. Test reservation, capture, release, insufficient balance and retry/reconciliation.
7. Only after successful end-to-end tests, set SmsBilling:Enabled=true and restart the Worker.

## Financial rules

- All amounts are integer Toman (BIGINT).
- Reservation allocates bonus credit first, then paid credit.
- Provider acceptance captures the reservation. A definitive provider rejection releases it.
- An ambiguous provider outcome keeps the reservation for manual reconciliation; it is never blindly resent.
- TaskFlow's wallet reconciliation service retries capture/release after a cross-database interruption.
- SmsWalletTransactions is the financial source of truth. TaskFlow billing columns are operational snapshots, not a second ledger.
- Each send attempt has its own reservation ID. A definitive rejection releases that attempt; an explicitly requeued message receives a new reservation ID.
- A filtered unique index permits at most one Capture transaction per TenantId + TaskFlowSmsMessageId, so multiple attempts can never create multiple successful charges for one logical SMS.
- Retry uses the same logical SMS identity; it must not create a second charge.

## API endpoints

Tenant-facing authenticated APIs:
- GET /api/sms-wallet/{tenantId}
- POST /api/sms-wallet/{tenantId}/topups

System-admin APIs:
- GET /api/admin/sms-wallet/topups
- PATCH /api/admin/sms-wallet/topups/{requestId}
- GET|POST /api/admin/sms-wallet/tariffs
- POST /api/admin/sms-wallet/{tenantId}/bonus

The initial manual top-up flow records amount and bank tracking number. Receipt-file upload is not part of this first implementation yet.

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
