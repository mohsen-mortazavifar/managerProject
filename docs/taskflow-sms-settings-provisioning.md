# Tenant SMS activation from ManagerProject

ManagerProject reads and changes each tenant's SMS activation directly in the central TaskFlow SQL Server database. This flow does not call a TaskFlow HTTP API.

## UI and behavior

The `/tenants` page displays the current `dbo.TenantSmsSettings.IsEnabled` value for each tenant.

- Enabling an existing row updates only `IsEnabled` and `UpdatedAt`.
- Enabling a tenant without a settings row inserts one using the provider, sender number, and optional limits configured in ManagerProject's server-side environment.
- Disabling an existing row updates only `IsEnabled` and `UpdatedAt`; provider, sender number, and limits remain unchanged.
- If the TaskFlow SQL connection is unavailable, the switch is disabled and the page displays a warning.

## ManagerProject environment

Set these variables in the server-side `.env`:

- `TASKFLOW_DB_SERVER`: SQL Server host.
- `TASKFLOW_DB_PORT`: TCP port; defaults to 1433.
- `TASKFLOW_DB_NAME`: database name; defaults to `TaskFlow`.
- `TASKFLOW_DB_USER`: dedicated SQL login.
- `TASKFLOW_DB_PASSWORD`: password.
- `TASKFLOW_DB_ENCRYPT`: defaults to `true`.
- `TASKFLOW_DB_TRUST_SERVER_CERTIFICATE`: defaults to `false`; only enable for a trusted certificate in a controlled environment.
- `TASKFLOW_SMS_PROVIDER_CODE`: provider code for a newly inserted settings row; defaults to `ParsGreen`.
- `PARSPACK_SMS_NUMBER`: verified sender number used only when inserting a missing row.
- `TASKFLOW_SMS_MAX_PER_MINUTE`: optional positive integer; blank stores NULL.
- `TASKFLOW_SMS_DAILY_LIMIT`: optional positive integer; blank stores NULL.

Never expose these variables through `NEXT_PUBLIC_*`.

## SQL permissions

Create a dedicated SQL login and map it to the TaskFlow database. Grant only the required permissions:

```sql
GRANT SELECT, INSERT ON dbo.TenantSmsSettings TO [taskflow_sms_manager];
GRANT UPDATE (IsEnabled, UpdatedAt) ON dbo.TenantSmsSettings TO [taskflow_sms_manager];
```

Do not grant `db_owner`. The TaskFlow Worker remains responsible for processing and sending SMS.

## Provisioning worker

ManagerProject's provisioning worker no longer creates TaskFlow SMS settings through an HTTP API or enqueues `TenantTaskFlowSmsProvisioning` jobs. The old queue table/migration is intentionally not dropped automatically because it may already exist in deployed databases. It is no longer used by the worker.

## Existing tenants

Existing tenants are read from `TenantSmsSettings`. If a tenant has no row, the UI shows SMS as disabled; the row is created only when an administrator explicitly enables SMS.