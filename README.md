# Code To Couture — Order Management API (`BE-CTC-2026`)

Backend Developer Technical Assignment submission for **Code To Couture**.

- **Part 1:** Simplified Order Management REST API (TypeScript, Express, Zod, SQLite, Swagger/OpenAPI, Postman collection, unit & integration tests, Docker/Render/Railway configs)
  - **Bonus 1:** `Idempotency-Key` support on order creation (atomic + payload-hash conflict detection)
  - **Bonus 2:** Sliding-window rate limiting on write endpoints (`429 Too Many Requests` + `Retry-After` & `X-RateLimit-*` headers)
- **Part 2:** [System Design Write-Up: Reliable Shopify Webhook Processing](./docs/system-design.md) with embedded [architecture diagram PNG](./docs/shopify-webhook-architecture.png)

---

## Live Deployment

- **Live Base URL:** https://ctoc-backend-n1dq.onrender.com
- **Interactive Swagger Docs:** https://ctoc-backend-n1dq.onrender.com/docs
- **OpenAPI 3.1 Spec:** https://ctoc-backend-n1dq.onrender.com/openapi.json
- **Health Check:** https://ctoc-backend-n1dq.onrender.com/health

---

## Quick Start (Local)

### Prerequisites
- Node.js `>= 20`
- npm `>= 10`

### 1. Install & Configure
```bash
npm install
cp .env.example .env
```
Edit `.env` and set a strong `API_KEY` (or leave the default for local testing).

### 2. Run in Development
```bash
npm run dev
```
The server starts on `http://localhost:3000`. Open:
- Swagger UI: `http://localhost:3000/docs`
- OpenAPI JSON: `http://localhost:3000/openapi.json`
- Health check: `http://localhost:3000/health`

### 3. Build & Run Production Bundle
```bash
npm run typecheck
npm run build
npm start
```

### 4. Run Tests
```bash
npm test
```
Runs both unit tests (`tests/domain.test.ts`: integer money math, state machine transitions, Zod validation, canonical hashing, sliding-window rate limiter, constant-time API key check) and HTTP integration tests (`tests/api.test.ts`: full CRUD lifecycle, auth, validation errors, idempotency replay & conflict, rate limiting).

### 5. Run with Docker
```bash
docker build -t ctc-order-api .
docker run --rm -p 3000:3000 -e API_KEY=your-secret-api-key ctc-order-api
```

---

## Authentication

All **write operations** (`POST`, `PATCH`) require the `X-API-Key` header matching the `API_KEY` environment variable:

```http
X-API-Key: <your-api-key>
```

- Missing or invalid keys return `401 Unauthorized`.
- Keys are verified using SHA-256 + `crypto.timingSafeEqual` to avoid timing side channels.
- Read endpoints (`GET /health`, `GET /api/v1/orders`, `GET /api/v1/orders/:id`, `GET /docs`, `GET /openapi.json`) are open for easy reviewer inspection.

---

## API Endpoints

| Method | Path | Auth | Rate Limited | Description |
|---|---|---|---|---|
| `GET` | `/health` | No | No | Service & database health check |
| `GET` | `/docs` | No | No | Interactive Swagger UI |
| `GET` | `/openapi.json` | No | No | Raw OpenAPI 3.1 specification |
| `POST` | `/api/v1/orders` | `X-API-Key` | Yes | Create order (supports `Idempotency-Key`) |
| `GET` | `/api/v1/orders` | No | No | List orders (`?status=&email=&page=&limit=`) |
| `GET` | `/api/v1/orders/:id` | No | No | Read single order by UUID |
| `PATCH` | `/api/v1/orders/:id` | `X-API-Key` | Yes | Update status, notes, or customer/items (`pending` only) |
| `POST` | `/api/v1/orders/:id/cancel` | `X-API-Key` | Yes | Cancel a `pending` or `paid` order (optional `reason`) |

### Order Status Lifecycle
```text
pending ──► paid ──► shipped (terminal)
   │          │
   ▼          ▼
cancelled (terminal)
```
- Customer details and line items can only be modified while status is `pending`.
- `shipped` and `cancelled` orders cannot be transitioned or cancelled again (`409 Conflict`).

### Example `curl` Workflow

```bash
export BASE_URL="http://localhost:3000"
export API_KEY="dev-api-key-change-me"

# 1. Create order with Idempotency-Key
curl -i -X POST "$BASE_URL/api/v1/orders" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $API_KEY" \
  -H "Idempotency-Key: checkout-demo-001" \
  -d '{
    "customer": {
      "name": "Aarav Sharma",
      "email": "aarav.sharma@example.com",
      "phone": "+91-9876543210",
      "shippingAddress": "2nd Floor, Kehar Singh Estate, Saidulajab, Delhi 110030"
    },
    "items": [
      { "product": "Handwoven Silk Kurta - Ivory", "quantity": 2, "price": 4999.50 },
      { "product": "Embroidered Pocket Square", "quantity": 1, "price": 799.25 }
    ],
    "currency": "INR",
    "notes": "Gift wrap requested"
  }'

# 2. List orders
curl "$BASE_URL/api/v1/orders?status=pending&page=1&limit=10"

# 3. Get single order
curl "$BASE_URL/api/v1/orders/<ORDER_ID>"

# 4. Update order status to paid
curl -X PATCH "$BASE_URL/api/v1/orders/<ORDER_ID>" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $API_KEY" \
  -d '{ "status": "paid" }'

# 5. Cancel order
curl -X POST "$BASE_URL/api/v1/orders/<ORDER_ID>/cancel" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $API_KEY" \
  -d '{ "reason": "Customer requested size exchange" }'
```

### Postman Collection
Import [`postman/order-management-api.postman_collection.json`](./postman/order-management-api.postman_collection.json) into Postman, then update the collection variables:
- `baseUrl` → your deployed URL
- `apiKey` → your deployed `API_KEY`

---

## Bonus Features

### 1. Idempotency (`Idempotency-Key` header)
- Optional on `POST /api/v1/orders` (validated: 1–128 chars, `[A-Za-z0-9._:-]+`).
- Computes a deterministic **SHA-256 hash** of the canonicalized (key-sorted) request body.
- Inside a single SQLite transaction, the order row and `(key, request_hash, order_id, status_code, response_body, expires_at)` record are written atomically.
- **Same key + same payload:** returns the original cached order (`201 Created`) with header `Idempotency-Replayed: true` — no duplicate order is created.
- **Same key + different payload:** returns `409 Conflict` (`IDEMPOTENCY_KEY_REUSED`).
- Keys expire after `IDEMPOTENCY_TTL_HOURS` (default: `24` hours).

### 2. Rate Limiting on Write Endpoints
- Implemented in [`src/services/rateLimiter.ts`](./src/services/rateLimiter.ts) using a **sliding-window log** algorithm.
- Applied only to write endpoints (`POST`, `PATCH`), keyed by `clientIP:apiKeyPrefix` (configurable via `RATE_LIMIT_WINDOW_MS` and `RATE_LIMIT_MAX_WRITES`; default `20` writes per `60` seconds).
- Every write response includes `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`.
- Exceeding the limit returns `429 Too Many Requests` with `Retry-After` (in seconds) and a structured JSON error envelope.

### Running the Load Test
```bash
BASE_URL="https://<your-deployed-url>" API_KEY="<your-key>" TOTAL=30 CONCURRENCY=6 node scripts/load-test.mjs
```
Or locally:
```bash
API_KEY="dev-api-key-change-me" TOTAL=30 node scripts/load-test.mjs
```
Prints the HTTP status breakdown (`201` vs `429`), throughput, p50/p95/max latency, and a sample `429` response body with `Retry-After`.

---

## Design Choices & Trade-Offs

### Design Choices
1. **Layered architecture:** Clear separation between `domain/` (pure types, exact money math, state machine, Zod schemas, errors), `db/` (SQLite repository & transactions), `services/` (business orchestration, idempotency hashing, rate limiter), `middleware/` (request ID, auth, rate limit, error handler), and `routes/`.
2. **Exact integer money math:** Prices and line subtotals are stored and summed as integer minor units (paise/cents) to eliminate floating-point drift (e.g., `0.1 + 0.2 === 0.30`). Totals are always calculated server-side.
3. **Structured error envelope:** Every error returns `{ error: { code, message, details?, requestId } }` with accurate HTTP status codes (`400`, `401`, `404`, `409`, `429`, `500`) and zero leaked stack traces.
4. **Structured logging with secret redaction:** Pino logs include `requestId` and redact `x-api-key` and `authorization` headers automatically.
5. **SQLite WAL + foreign keys + transactions:** Gives ACID guarantees, concurrent reads alongside writes, and zero external database setup for reviewers running locally.

### Trade-Offs Made Under Time Pressure
1. **SQLite vs PostgreSQL:** Chosen for zero-dependency local setup and instant free-tier hosting. *Limitation:* Free-tier hosts like Render use ephemeral disks, so data resets on redeploy/spin-down. In production, swap `OrderRepository` behind the same interface for managed PostgreSQL (e.g., Supabase/RDS/Neon) with connection pooling and proper migration tooling (Prisma/Drizzle/node-pg-migrate).
2. **In-memory rate limiter vs Redis:** Simple, fast, and trivially unit-testable for a single instance. *Limitation:* Not shared across multiple replicas and resets on restart. In production, replace `SlidingWindowRateLimiter` with a Redis-backed sliding window (Lua script or Upstash/Redis rate-limit store).
3. **Single static API key vs JWT / multi-tenant keys:** Keeps authentication straightforward for reviewers while demonstrating timing-safe validation. In production, support scoped per-client API keys stored hashed in the DB (with rotation/revocation) or OAuth2/JWT with RBAC.
4. **No background TTL sweeper:** Expired idempotency keys are cleaned lazily on lookup. In production, add a periodic cleanup cron or Redis TTL.
5. **Synchronous order writes:** Appropriate for a simplified CRUD API; for real payment/fulfillment side effects, pair writes with a transactional outbox and async workers (see [Part 2 System Design](./docs/system-design.md)).

---

## Project Structure

```text
├── src/
│   ├── config.ts                  # Validated environment config (Zod)
│   ├── logger.ts                  # Pino structured logger with redaction
│   ├── app.ts                     # Express app factory
│   ├── server.ts                  # HTTP server + graceful shutdown
│   ├── domain/
│   │   ├── types.ts               # Core TypeScript domain types
│   │   ├── money.ts               # Integer minor-unit currency helpers
│   │   ├── orderStateMachine.ts   # Allowed transitions & editability rules
│   │   ├── validation.ts          # Zod request/query/header schemas
│   │   └── errors.ts              # Typed HTTP AppError subclasses
│   ├── db/
│   │   ├── database.ts            # SQLite connection, WAL pragmas, schema
│   │   └── orderRepository.ts     # Atomic CRUD, filtering, idempotency table
│   ├── services/
│   │   ├── orderService.ts        # Business logic & canonical payload hashing
│   │   └── rateLimiter.ts         # Sliding-window rate limiter
│   ├── middleware/
│   │   ├── requestId.ts           # X-Request-Id tracing
│   │   ├── auth.ts                # Constant-time X-API-Key verification
│   │   ├── rateLimit.ts           # Write-endpoint rate-limit middleware
│   │   └── errorHandler.ts        # Global error & 404 envelope formatter
│   ├── routes/
│   │   ├── health.ts              # GET /health
│   │   └── orders.ts              # /api/v1/orders endpoints
│   └── docs/
│       └── openapi.ts             # OpenAPI 3.1 spec served at /openapi.json & /docs
├── tests/
│   ├── domain.test.ts             # Unit tests (14 tests)
│   └── api.test.ts                # Integration tests (7 tests)
├── scripts/
│   └── load-test.mjs              # Burst load test showing 429 rate limiting
├── postman/
│   └── order-management-api.postman_collection.json
├── docs/
│   ├── system-design.md           # Part 2: Shopify webhook design write-up
│   ├── shopify-webhook-architecture.png  # Embedded diagram image
│   ├── shopify-webhook-architecture.svg  # Editable diagram source
│   └── walkthrough-guide.md       # 8-12 min video script & email template
├── Dockerfile
├── render.yaml
└── railway.json
```

---

## Deploying to Render / Railway (Free Tier)

### Option A: Render (`render.yaml` included)
1. Push this repository to GitHub.
2. Go to [Render Dashboard](https://dashboard.render.com) → **New +** → **Blueprint** (or **Web Service**).
3. Connect the GitHub repo — `render.yaml` automatically configures:
   - Build command: `npm install && npm run build`
   - Start command: `npm start`
   - Health check: `/health`
   - Auto-generated `API_KEY` (or override it with your preferred demo key in the **Environment** tab so reviewers can test writes!).
4. Once live, verify `https://<your-service>.onrender.com/health` and `/docs`.

### Option B: Railway (`railway.json` included)
1. Push this repository to GitHub.
2. Create a new Railway project from the repo (`Dockerfile` builder is auto-detected).
3. Add environment variable `API_KEY` (and optionally `RATE_LIMIT_MAX_WRITES=20`).
4. Generate a public domain in Settings → Networking.

---

## Submission Checklist

- [x] REST API with create, read, update, cancel order endpoints + timestamps
- [x] API key auth protecting write operations (`X-API-Key`)
- [x] Input validation & sensible structured error responses
- [x] Unit & integration tests passing (`21/21`)
- [x] Bonus: Idempotency (`Idempotency-Key`)
- [x] Bonus: Rate limiting (`429` + `Retry-After`)
- [x] Interactive OpenAPI/Swagger docs (`/docs`, `/openapi.json`)
- [x] Exported Postman collection JSON
- [x] Load-test script (`scripts/load-test.mjs`)
- [x] Part 2 system design write-up with embedded PNG architecture diagram
- [x] Dockerfile, `render.yaml`, `railway.json`
- [x] Push repo to GitHub (`https://github.com/Lakshit68/CToC-Backend`)
- [x] Deploy to Render (`https://ctoc-backend-n1dq.onrender.com`)
- [ ] Run `scripts/load-test.mjs` against the **live URL** and capture screenshot/output
- [x] Update Postman collection `baseUrl` to the **live URL**
- [ ] Verify Postman/Swagger write endpoints with your deployed `API_KEY`
- [ ] Record 8–12 min walkthrough video (Loom / Google Drive link) — see [`docs/walkthrough-guide.md`](./docs/walkthrough-guide.md)
- [ ] Send email to `ashutosh@codetocouture.com` and `hr@codetocouture.com` with subject containing **`BE-CTC-2026`**
