# Part 2: System Design — Reliable Shopify Webhook Processing Architecture

> **Assignment:** Code To Couture — Backend Developer Technical Assignment (`BE-CTC-2026`)
> **Problem Statement:** Design a simple, reliable architecture for receiving and processing webhook events from a Shopify store (e.g., `orders/create`, `orders/updated`, `products/update`) that stays resilient even when a downstream service is briefly unavailable.

---

## Architecture Diagram

![Reliable Shopify Webhook Processing Architecture](./shopify-webhook-architecture.png)

*(Editable vector source: [`shopify-webhook-architecture.svg`](./shopify-webhook-architecture.svg))*

---

## Core Design Principles

1. **Decouple ingestion from processing:** Shopify expects a `2xx` response within **5 seconds**. Doing downstream business work (database updates, ERP/CRM sync, emails) inline risks timeouts, duplicate deliveries, and lost events during brief outages.
2. **Assume at-least-once delivery:** Shopify can deliver the same webhook more than once, and events can arrive **out of order**. Consumers must be **idempotent** and aware of event timestamps.
3. **Never silently drop an event:** Persist raw events before acknowledging, buffer work in a durable queue, isolate poison messages in a Dead Letter Queue (DLQ), and run periodic reconciliation against the Shopify Admin API.

---

## 1. Receiving, Verifying & Queuing Incoming Webhooks

When Shopify sends a `POST /webhooks/shopify` request:

1. **Edge protection (HTTPS Load Balancer / WAF):** Terminates TLS, enforces request size caps (e.g., 2 MB max), and applies generous IP-based rate limits against abuse while allowing legitimate Shopify bursts.
2. **Preserve the raw body & verify HMAC:**
   - Capture the **exact raw request bytes** before JSON parsing.
   - Compute `HMAC-SHA256(rawBody, SHOPIFY_WEBHOOK_SECRET)` (base64-encoded) and compare it against `X-Shopify-Hmac-Sha256` using a **constant-time comparison** (`crypto.timingSafeEqual`).
   - Invalid or missing signatures immediately return `401 Unauthorized` and increment a security metric (never queued or retried).
3. **Persist to durable Inbox table (`webhook_events` in PostgreSQL):**
   - Extract `X-Shopify-Webhook-Id`, `X-Shopify-Topic`, `X-Shopify-Shop-Domain`, and `updated_at` from the payload.
   - Execute `INSERT INTO webhook_events (...) VALUES (...) ON CONFLICT (webhook_id) DO NOTHING`.
   - Store the row with `status = 'received'` and the raw JSON payload so we always have an audit trail and can replay any event later.
4. **Enqueue onto a durable queue (AWS SQS or Redis/BullMQ):**
   - Publish a lightweight job message containing `{ webhookId, shopDomain, topic }` to the **Primary Queue**.
   - **Transactional Outbox safety net:** What if the process crashes *after* writing to PostgreSQL but *before* publishing to SQS? A lightweight relay/poller checks for rows stuck in `status = 'received'` older than ~15 seconds and publishes them to the queue.
5. **Acknowledge fast (`200 OK`):**
   - Respond with `200 OK` right after step 3–4 completes (target latency: **< 250 ms p95**).
   - If the database itself is temporarily unavailable, return `503 Service Unavailable` so Shopify automatically retries (up to 19 times over 48 hours).

### Minimal Schema (`webhook_events`)

```sql
CREATE TABLE webhook_events (
  webhook_id        TEXT PRIMARY KEY,          -- X-Shopify-Webhook-Id (idempotency key)
  shop_domain       TEXT NOT NULL,
  topic             TEXT NOT NULL,             -- e.g. orders/create, products/update
  resource_id       TEXT,                      -- Shopify order/product GID or ID
  event_updated_at  TIMESTAMPTZ,               -- Shopify payload updated_at for ordering
  payload           JSONB NOT NULL,
  status            TEXT NOT NULL DEFAULT 'received',
                    -- received | processing | done | failed | dead
  attempts          INT NOT NULL DEFAULT 0,
  last_error        TEXT,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at      TIMESTAMPTZ,
  enqueued_at       TIMESTAMPTZ
);

CREATE INDEX idx_webhook_events_pending ON webhook_events (status, received_at)
  WHERE status IN ('received', 'failed');
```

---

## 2. Handling Retries When Processing Fails

A separate **Webhook Worker Pool** pulls messages from the Primary Queue and calls downstream services (Order API, Catalog/Inventory Service, Notifications/CRM).

### Classify Errors: Transient vs Permanent

| Error Type | Examples | Action |
|---|---|---|
| **Transient (Retryable)** | Network timeout, `ECONNREFUSED`, HTTP `429`, HTTP `500`/`502`/`503`/`504`, DB deadlock | Retry with exponential backoff + jitter |
| **Permanent (Non-retryable)** | Malformed payload, missing required field, invalid topic/schema, HTTP `400`/`422` | Do **not** retry blindly — mark `dead` and move straight to DLQ |

### Exponential Backoff with Full Jitter

To avoid a **thundering herd** when a downstream service recovers from an outage, retries use exponential backoff with randomized jitter up to a maximum attempt count (e.g., **5 attempts**):

```text
delay = random_uniform(0, min(CAP_MS, BASE_MS * 2^(attempt - 1)))
```

Typical schedule (before jitter):
`Attempt 1: 30s` → `Attempt 2: 2m` → `Attempt 3: 8m` → `Attempt 4: 30m` → `Attempt 5: 2h` → **Dead Letter Queue (DLQ)**.

In AWS SQS this is implemented with per-retry `ChangeMessageVisibility` (or a redrive policy with `maxReceiveCount = 5`). In BullMQ it is built in via `{ attempts: 5, backoff: { type: 'exponential', delay: 30000 } }`.

### Circuit Breaker & Backpressure

If a downstream service (e.g., Order Service or ERP) starts failing consistently (e.g., >50% errors over 20 calls):
- The worker opens a **circuit breaker** for that downstream handler, temporarily pausing outbound calls and leaving messages buffered in the queue.
- After a cooldown period (e.g., 30 seconds), it sends a single probe request (**half-open**). Once healthy, normal draining resumes.
- This prevents exhausting retry budgets and prevents our own workers from hammering a struggling dependency.

### Dead Letter Queue (DLQ) & Safe Replay

When an event exhausts all retries (or hits a permanent error):
1. It lands in the **DLQ** and its inbox row is marked `status = 'dead'` with `last_error`.
2. An immediate alert fires to Slack / PagerDuty.
3. Engineers inspect the stored payload and error reason, fix the root cause (e.g., deploy a parser fix or wait for vendor recovery), and run a **Replay CLI / Admin API** that resets `status = 'received'`, `attempts = 0`, and re-enqueues the job onto the Primary Queue.

---

## 3. Avoiding Duplicate Processing (Idempotency & Ordering)

Duplicate processing can happen at **three** distinct layers. We protect against all three:

1. **Ingestion deduplication (`X-Shopify-Webhook-Id`):**
   - Every Shopify webhook delivery carries a unique `X-Shopify-Webhook-Id` header that remains **identical across Shopify retries**.
   - The `PRIMARY KEY (webhook_id)` constraint ensures duplicates are ignored atomically on insert; ingestion still returns `200 OK` so Shopify stops retrying.
2. **Worker-level atomic claim & state guard:**
   - Before executing business logic, a worker executes an atomic conditional update inside a transaction:
     ```sql
     UPDATE webhook_events
     SET status = 'processing', attempts = attempts + 1
     WHERE webhook_id = $1
       AND status IN ('received', 'failed')
     RETURNING *;
     ```
   - If zero rows are returned (already `done` or actively `processing` by another worker), the worker logs `duplicate_skipped` and ACKs the message.
   - Upon success, `status` is set to `'done'` and `processed_at = NOW()`.
3. **Downstream idempotency (defense in depth):**
   - Even if a worker crashes *after* calling a downstream API but *before* marking the DB row `done`, the retry must still be safe:
     - **Order updates:** Upsert keyed on `(shop_domain, shopify_order_id)` rather than blind `INSERT`.
     - **Notifications (email/WhatsApp):** Pass `Idempotency-Key: <webhook_id>` or record a sent-notification unique key `(order_id, template_type)`.
     - **Our Order Management API (Part 1):** Already implements `Idempotency-Key` on `POST /api/v1/orders` for this exact reason.

### Handling Out-of-Order Events

If Shopify delivers `orders/updated` (`updated_at = 10:05`) *before* an earlier retry (`updated_at = 10:02`):
- When updating the domain record, only apply the update if `incoming.event_updated_at >= existing.shopify_updated_at`.
- Older snapshots are safely acknowledged and recorded as `ignored_stale` so state never regresses.

---

## 4. Monitoring, Alerting & Operational Readiness

To know immediately when something is going wrong — and diagnose it in minutes — we instrument **four pillars**:

### A. Structured Logs & Distributed Tracing
Every log line emits JSON with consistent correlation fields:
`request_id`, `webhook_id`, `shop_domain`, `topic`, `resource_id`, `attempt`, `status`, `duration_ms`, and `error_code` (never logging customer PII like full addresses or raw tokens).

### B. Key Metrics (Dashboards)

| Category | Metrics |
|---|---|
| **Ingestion** | Request rate by topic, `2xx`/`4xx`/`5xx` rate, **HMAC validation failures**, ACK latency p50/p95/p99 |
| **Queue Health** | Primary queue depth, **oldest message age (processing lag)**, outbox relay backlog |
| **Workers** | Processing throughput, success rate, retry count, `duplicate_skipped` count, `ignored_stale` count, downstream latency by target service |
| **Failures** | **DLQ depth**, DLQ ingress rate, circuit breaker state (`open`/`half_open`/`closed`) |

### C. Concrete Alert Thresholds

| Alert | Threshold | Severity | First Action |
|---|---|---|---|
| **DLQ non-empty** | `dlq_depth > 0` for 1 min | High (Slack + Pager) | Inspect `last_error` in `webhook_events`; fix bug or replay |
| **Queue lag growing** | `oldest_message_age > 5 min` | High | Check downstream latency / worker autoscaling / circuit breaker |
| **HMAC failure spike** | `hmac_401_count > 10 / 5 min` | Medium | Verify webhook secret rotation or possible spoofed traffic |
| **Ingestion 5xx rate** | `5xx_rate > 1%` for 5 min | Critical | Check DB health, connection pool saturation, memory |
| **Silent webhook drop** | `0` webhooks for 30+ min during business hours | Medium | Verify Shopify webhook subscription status & run reconciliation |
| **High retry rate** | `retries / total > 10%` for 10 min | Medium | Check downstream dependency health |

### D. Periodic Reconciliation Fallback

Webhooks are fast, but no webhook pipeline is 100% immune to missed subscriptions or extended vendor incidents. An hourly cron job queries Shopify's Admin API (`updated_at_min = last_run - 10m`) and enqueues any order/product updates missing locally — using the exact same idempotent pipeline.

---

## Summary of Trade-Offs (Keeping It Simple First)

- **Start small, scale horizontally:** On day one, a single Express/Node service + PostgreSQL + BullMQ (Redis) handles thousands of webhooks/min reliably with low ops overhead. As volume grows, move the ingestion API to serverless/autoscaled containers and replace BullMQ with managed AWS SQS + DLQ without changing the worker contract.
- **Database inbox adds one extra write on ingestion**, which is a deliberate trade-off: ~5–10 ms of extra latency buys complete durability, auditability, deduplication, and trivial manual replay.
- **Webhook payload retention:** Archive or purge `webhook_events` payloads older than 30–90 days (keeping PII compliance / GDPR deletion requests in mind).
