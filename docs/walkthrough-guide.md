# Walkthrough Video Script & Submission Email Template

## 8–12 Minute Screen-Recorded Video Guide (Loom / Google Drive)

Keep it clear, calm, and structured — hit **every item the brief asks for**:

### 0:00 – 1:00 | Intro & Overview
- Introduce yourself briefly.
- Show the GitHub repository structure and mention the tech stack: TypeScript, Express, Zod, SQLite (`better-sqlite3`), Vitest/Supertest, OpenAPI/Swagger, Docker.
- Show the live deployed URL (`/health` returning `200 OK` with `"database": "connected"`).

### 1:00 – 4:00 | Live API Demo (Postman / curl / Swagger `/docs`)

Hit your **live deployed URL** in real time:
1. Show `POST /api/v1/orders` **without** `X-API-Key` → `401 Unauthorized`.
2. Show `POST /api/v1/orders` with invalid payload → `400 Bad Request` (`VALIDATION_ERROR` with field details).
3. Create a valid order with `X-API-Key` and `Idempotency-Key` → `201 Created` (highlight server-side total calculation, timestamps, `pending` status).
4. Replay the **exact same request** with the same `Idempotency-Key` → `201 Created` with `Idempotency-Replayed: true` (same order ID, no duplicate).
5. Change the payload while reusing the same `Idempotency-Key` → `409 Conflict` (`IDEMPOTENCY_KEY_REUSED`).
6. `GET /api/v1/orders` (list with pagination/filters) and `GET /api/v1/orders/:id`.
7. `PATCH /api/v1/orders/:id` trying `pending → shipped` → `409 Conflict`; then `pending → paid` → `200 OK`.
8. `POST /api/v1/orders/:id/cancel` with a reason → `200 OK` (`cancelledAt` populated); retry cancel → `409 Conflict`.
9. Run `BASE_URL=<live-url> API_KEY=<key> TOTAL=30 node scripts/load-test.mjs` live in terminal to show `201` turning into `429 Too Many Requests` with `Retry-After`.

### 4:00 – 7:00 | Code Walkthrough
Quickly open and explain:
- `src/domain/money.ts` — why integer minor units avoid floating-point rounding bugs.
- `src/domain/orderStateMachine.ts` — explicit lifecycle transition & editability rules.
- `src/services/orderService.ts` + `src/db/orderRepository.ts` — atomic SQLite transactions for order + line items + idempotency key canonical hashing.
- `src/middleware/auth.ts` — SHA-256 + `crypto.timingSafeEqual` key verification.
- `src/services/rateLimiter.ts` — sliding-window log algorithm and headers.
- Run `npm test` (21/21 passing).
- Mention 2 honest trade-offs (ephemeral SQLite → managed Postgres in prod; in-memory rate limiter → Redis in prod).

### 7:00 – 10:30 | Part 2: System Design Diagram Walkthrough
Open `docs/shopify-webhook-architecture.png` and explain in your own words:
1. **Ingestion & durability:** Raw body HMAC-SHA256 verification (`timingSafeEqual`), `webhook_events` Postgres inbox table with `UNIQUE(webhook_id)`, enqueue to SQS/BullMQ (plus outbox relay safety net), return `200 OK` in <250 ms.
2. **Retries & resilience:** Transient vs permanent error classification, exponential backoff + full jitter (30s → 2m → 8m → 30m → 2h), circuit breaker during downstream outages, DLQ after max retries + Ops Replay CLI.
3. **Deduplication & ordering:** 3 layers (ingestion PK, worker atomic claim `UPDATE ... WHERE status IN ('received','failed')`, downstream idempotent upsert) + `event_updated_at` check for out-of-order events.
4. **Monitoring & alerts:** Structured JSON logs, key metrics (ACK latency, HMAC failures, queue depth, oldest message age, DLQ depth), alert thresholds, and hourly reconciliation cron fallback.

### 10:30 – 11:00 | Wrap-Up
- Summarize what you built and thank the reviewers.

---

## Submission Email Template

**To:** `ashutosh@codetocouture.com`, `hr@codetocouture.com`  
**Subject:** `BE-CTC-2026 | Backend Developer Technical Assignment Submission - <Your Full Name>`

> ⚠️ **Important:** Do NOT remove `BE-CTC-2026` from the subject line.

```text
Hi Ashutosh and Code To Couture Team,

Please find my submission for the Backend Developer Technical Assignment (BE-CTC-2026).

Links & Proof of Work:
- GitHub Repository: https://github.com/Lakshit68/CToC-Backend
- Live Deployed API Base URL: https://ctoc-backend-n1dq.onrender.com
- Interactive Swagger / OpenAPI Docs: https://ctoc-backend-n1dq.onrender.com/docs
- Raw OpenAPI 3.1 Spec: https://ctoc-backend-n1dq.onrender.com/openapi.json
- Postman Collection (in repo): https://github.com/Lakshit68/CToC-Backend/blob/main/postman/order-management-api.postman_collection.json
- System Design Write-Up & Architecture Diagram: https://github.com/Lakshit68/CToC-Backend/blob/main/docs/system-design.md
- Walkthrough Video (8-12 min): <Loom or shared Google Drive link>

Demo API Key (for testing write endpoints on the live URL):
- Header: X-API-Key: <your-demo-api-key>

Bonus Features Implemented:
1. Idempotency: Optional Idempotency-Key header on POST /api/v1/orders using canonical SHA-256 payload hashing inside an atomic DB transaction (replays with Idempotency-Replayed: true; rejects mismatched payload with 409 Conflict).
2. Rate Limiting: Sliding-window rate limiter on write endpoints returning 429 Too Many Requests with Retry-After and X-RateLimit-* headers.

Load Test Output / Screenshot:
- Attached screenshot (or pasted terminal output) of scripts/load-test.mjs run against the live deployed URL showing rate limiting kicking in with HTTP 429.

Thank you for the opportunity — I look forward to your feedback!

Best regards,
<Your Full Name>
<Phone Number>
<LinkedIn / Portfolio URL>
```
