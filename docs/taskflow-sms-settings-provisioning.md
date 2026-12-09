# Tenant SMS activation from ManagerProject

ManagerProject activates or deactivates a tenant's SMS sending directly in the central TaskFlow SQL Server database. There is no TaskFlow HTTP API dependency in this flow.

## UI behavior

The `/tenants` page reads each tenant's `dbo.TenantSmsSettings.IsEnabled` value and displays an activation switch.

- Turning the switch on updates an existing row's `IsEnabled` value to 1.
- If no row exists, ManagerProject creates it with `ProviderCode`, `SenderNumber`, and optional rate limits from server environment variables.
- Turning the switch off updates only `IsEnabled`; provider, sender, and rate-limit settings are preserved.
- If the TaskFlow database connection is unavailable, the switch is disabled and the page displays a configuration warning.

## ManagerProject environment

Configure these variables in the server-side ManagerProject `.env`:

- `TASKFLOW_DB_SERVER`: SQL Server host for TaskFlow.
- `TASKFLOW_DB_PORT`: SQL Server TCP port; defaults to 1433.
- `TASKFLOW_DB_NAME`: central TaskFlow database name; defaults to `TaskFlow`.
- `TASKFLOW_DB_USER`: dedicated SQL login.
- `TASKFLOW_DB_PASSWORD`: password for that login.
- `TASKFLOW_DB_ENCRYPT`: use `true` for encrypted SQL connections; defaults to true.
- `TASKFLOW_DB_TRUST_SERVER_CERTIFICATE`: normally `false`; set true only for a trusted self-signed certificate in a controlled environment.
- `TASKFLOW_SMS_PROVIDER_CODE`: provider code used only when creating a missing settings row; defaults to `ParsGreen`.
- `PARSPACK_SMS_NUMBER`: sender number used only when creating a missing settings row.
- `TASKFLOW_SMS_MAX_PER_MINUTE`: optional positive integer; empty means NULL.
- `TASKFLOW_SMS_DAILY_LIMIT`: optional positive integer; empty means NULL.

Do not use `NEXT_PUBLIC_*` names for any of these values.

## SQL permissions

Create a dedicated SQL login for ManagerProject. Grant only the permissions needed on `dbo.TenantSmsSettings`:

```sql
GRANT SELECT, INSERT ON dbo.TenantSmsSettings TO [taskflow_sms_manager];
GRANT UPDATE (IsEnabled, UpdatedAt) ON dbo.TenantSmsSettings TO [taskflow_sms_manager];
```

The login must not be a database owner or have `db_owner` membership. The TaskFlow Worker continues to own SMS processing and sending.

## Important

The existing `TenantTaskFlowSmsProvisioning` table/migration may remain in databases from the previous API-based experiment, but the current ManagerProject provisioning worker no longer enqueues or processes those jobs. Do not drop the table automatically because it may already exist.