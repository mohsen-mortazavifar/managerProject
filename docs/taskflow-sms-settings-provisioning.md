# Automatic TaskFlow SMS settings provisioning

This integration initializes `dbo.TenantSmsSettings` in the central TaskFlow database after a new tenant database has been provisioned successfully.

## Flow

1. ManagerProject's tenant provisioning worker creates the tenant database and applies its tenant migrations.
2. In the same Repair_Master transaction that activates the tenant database and completes the `CreateTenantDatabase` job, it inserts a row into `dbo.TenantTaskFlowSmsProvisioning`.
3. The provisioning worker claims that row independently and calls TaskFlow `POST /api/tenant-sms-settings` using the server-to-server `x-taskflow-api-key` header.
4. TaskFlow creates a missing `TenantSmsSettings` row with `IsEnabled=1`, `ProviderCode=ParsGreen`, and the configured sender number.
5. Existing TaskFlow settings are returned unchanged. Repeated requests therefore do not re-enable a deliberately disabled tenant or overwrite its sender/provider configuration.
6. ManagerProject records success or schedules a retry with backoff. A worker crash after TaskFlow commits is safe because the TaskFlow endpoint is idempotent.

TaskFlow's .NET Worker and SMS submission logic are not changed by this integration.

## Deployment

### 1. TaskFlow

Deploy the `feature/sms-manual-retry-billing` branch containing `POST /api/tenant-sms-settings`.

The endpoint uses the existing TaskFlow `TASKFLOW_API_KEY` and the existing `dbo.TenantSmsSettings` table created by `database/002_schema.sql`. No TaskFlow database migration is required.

### 2. ManagerProject database

Run this migration once against the central `Repair_Master` database:

`database/master-migrations/20261206_taskflow_sms_settings_provisioning.sql`

It creates the durable integration queue `dbo.TenantTaskFlowSmsProvisioning`.

### 3. ManagerProject environment

Configure these variables for the provisioning worker:

- `TASKFLOW_API_BASE_URL`: base HTTPS URL of the deployed TaskFlow web API, without a path.
- `TASKFLOW_API_KEY`: exactly the same secret configured as TaskFlow `TASKFLOW_API_KEY`.
- `PARSPACK_SMS_NUMBER`: the verified ParsGreen sender number to initialize new tenants with.

Keep the TaskFlow API key server-side. Do not use a `NEXT_PUBLIC_*` variable.

### 4. Restart the ManagerProject provisioning worker

The worker processes the existing database-provisioning queue first, then processes pending TaskFlow SMS settings registrations. A TaskFlow outage does not roll back or repeat tenant database creation.

## Retry and diagnostics

The queue stores one row per TenantId. States are `Pending`, `Running`, `RetryScheduled`, `Succeeded`, and `Failed`. The worker uses a lease to prevent two instances from provisioning the same Tenant simultaneously and retries transient failures with backoff. After the configured maximum attempts, the row is marked `Failed` and `LastError` contains the last failure.

Inspect status with:

```sql
SELECT TenantId, Status, AttemptCount, MaxAttempts, NextAttemptAt,
       WorkerId, LockedUntil, LastError, CreatedAt, UpdatedAt, CompletedAt
FROM dbo.TenantTaskFlowSmsProvisioning
ORDER BY CreatedAt DESC;
```

This flow applies automatically to tenants whose database provisioning completes after deployment. Existing tenants are not backfilled or modified by this change.
