# Subscription status worker

The subscription worker performs time-based status reconciliation. It is a housekeeping process, not the source of truth for whether a tenant may use Repair. Effective access is resolved from the subscription validity dates and payment/trial eligibility; a paid or approved `Reserved` subscription is effective as soon as `StartsAt` is reached, even if the worker has not yet changed its status to `Active`. The Next.js API must not mutate subscription statuses as a side effect of a GET request.

## What it does

- Marks `Active` subscriptions as `Expired` when `EndsAt <= SYSUTCDATETIME()`.
- Marks expired `Reserved` subscriptions as `Expired`.
- Activates at most one eligible `Reserved` subscription per tenant when its start time has arrived, its end time has not passed, and payment is confirmed (`PaymentTransactions.Status = 'Paid'`) or an approved free trial is recorded.
- Uses a SQL Server application lock so two worker instances do not perform the reconciliation concurrently.
- Polls every 60 seconds by default. Set `SUBSCRIPTION_WORKER_POLL_MS` to change the interval.

The worker does not mark a paid subscription as paid; payment confirmation remains the responsibility of the payment review/payment callback flow.

## Effective access and Repair cache

- `src/lib/auth/subscription.ts` resolves the current entitlement from `StartsAt`, `EndsAt`, status, and confirmed payment/approved trial records.
- Repair calls `POST /api/auth/repair/subscription-access` through the authenticated server-to-server integration.
- Repair caches the result in its single Node.js process for at most 30 seconds, and the cache expires earlier at the next subscription/grace-period boundary.
- Payment approval and trial review send a best-effort cache invalidation request to Repair. If Repair is temporarily unavailable, its 30-second TTL is the fallback.
- The worker remains enabled to reconcile persisted statuses and expired reservations. Its 60-second polling delay must not delay access to a paid subscription whose start time has arrived.
- The three-day read-only grace period and renewal-only restriction are enforced by Repair API authorization, not by this worker. TaskFlow SMS delivery is not coupled to subscription access.

## Local run

Use the same SQL Server connection variables as the application in `.env.local`, then start the worker in a separate terminal:

```bash
npm run subscription:worker
```

Run a single reconciliation cycle for a manual check:

```bash
npm run subscription:worker -- --once
```

## Production deployment

Run the worker as a separate, continuously running background process on a server with access to the master SQL Server database. Do not rely on a Next.js page request or serverless function to keep it alive. Configure the process supervisor or Windows service/task management to start it on boot and restart it if it exits. Keep its environment variables and logs available to the operations team.

The worker uses `DB_NAME` if configured, otherwise `Repair_Master`. Ensure `DB_SERVER`, `DB_USER`, `DB_PASSWORD`, and any required TLS settings match the production database.
