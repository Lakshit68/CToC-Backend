import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { createApp, type AppInstance } from '../src/app.js';
import type { AppConfig } from '../src/config.js';

const TEST_API_KEY = 'test-api-key-123456';

function buildConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    nodeEnv: 'test',
    logLevel: 'silent',
    apiKey: TEST_API_KEY,
    databasePath: ':memory:',
    rateLimitWindowMs: 60_000,
    rateLimitMaxWrites: 50,
    corsOrigin: '*',
    idempotencyTtlHours: 24,
    ...overrides,
  };
}

const sampleOrder = {
  customer: {
    name: 'Aarav Sharma',
    email: 'Aarav.Sharma@Example.com',
    phone: '+91-9876543210',
    shippingAddress: 'Saidulajab, New Delhi 110030',
  },
  items: [
    { product: 'Handwoven Silk Kurta', quantity: 2, price: 4999.5 },
    { product: 'Embroidered Pocket Square', quantity: 1, price: 799.25 },
  ],
  notes: 'Gift wrap please',
};

describe('Order Management API (integration)', () => {
  let instance: AppInstance;

  beforeEach(() => {
    instance = createApp(buildConfig());
  });

  afterEach(() => {
    instance.close();
  });

  it('serves health check and OpenAPI spec', async () => {
    const health = await request(instance.app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({ status: 'ok', database: 'connected' });

    const spec = await request(instance.app).get('/openapi.json');
    expect(spec.status).toBe(200);
    expect(spec.body.openapi).toBe('3.1.0');
    expect(spec.body.paths['/api/v1/orders']).toBeDefined();
  });

  it('protects write endpoints with X-API-Key', async () => {
    const missing = await request(instance.app).post('/api/v1/orders').send(sampleOrder);
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe('UNAUTHORIZED');

    const invalid = await request(instance.app)
      .post('/api/v1/orders')
      .set('X-API-Key', 'wrong-key')
      .send(sampleOrder);
    expect(invalid.status).toBe(401);
    expect(invalid.body.error.code).toBe('UNAUTHORIZED');
  });

  it('runs the full order lifecycle: create, read, list, update, cancel', async () => {
    // 1. Create
    const createRes = await request(instance.app)
      .post('/api/v1/orders')
      .set('X-API-Key', TEST_API_KEY)
      .send(sampleOrder);

    expect(createRes.status).toBe(201);
    const created = createRes.body.data;
    expect(created.id).toBeTruthy();
    expect(created.status).toBe('pending');
    expect(created.customer.email).toBe('aarav.sharma@example.com');
    expect(created.currency).toBe('INR');
    expect(created.totalItems).toBe(3);
    expect(created.totalAmount).toBe(10798.25);
    expect(created.items).toHaveLength(2);
    expect(created.items[0].subtotal).toBe(9999);
    expect(created.createdAt).toBeTruthy();
    expect(created.updatedAt).toBeTruthy();

    // 2. Read single (public)
    const getRes = await request(instance.app).get(`/api/v1/orders/${created.id}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.id).toBe(created.id);

    // 3. List with filters
    const listRes = await request(instance.app).get('/api/v1/orders?status=pending&page=1&limit=10');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);
    expect(listRes.body.pagination).toMatchObject({ page: 1, limit: 10, total: 1, totalPages: 1 });

    // 4. Update items while pending
    const updateItemsRes = await request(instance.app)
      .patch(`/api/v1/orders/${created.id}`)
      .set('X-API-Key', TEST_API_KEY)
      .send({
        items: [{ product: 'Handwoven Silk Kurta', quantity: 1, price: 4999.5 }],
        notes: 'Updated note',
      });
    expect(updateItemsRes.status).toBe(200);
    expect(updateItemsRes.body.data.totalAmount).toBe(4999.5);
    expect(updateItemsRes.body.data.totalItems).toBe(1);
    expect(updateItemsRes.body.data.notes).toBe('Updated note');

    // 5. Reject pending -> shipped shortcut
    const invalidJump = await request(instance.app)
      .patch(`/api/v1/orders/${created.id}`)
      .set('X-API-Key', TEST_API_KEY)
      .send({ status: 'shipped' });
    expect(invalidJump.status).toBe(409);
    expect(invalidJump.body.error.code).toBe('INVALID_STATUS_TRANSITION');

    // 6. Move pending -> paid
    const paidRes = await request(instance.app)
      .patch(`/api/v1/orders/${created.id}`)
      .set('X-API-Key', TEST_API_KEY)
      .send({ status: 'paid' });
    expect(paidRes.status).toBe(200);
    expect(paidRes.body.data.status).toBe('paid');

    // 7. Reject editing items after paid
    const editAfterPaid = await request(instance.app)
      .patch(`/api/v1/orders/${created.id}`)
      .set('X-API-Key', TEST_API_KEY)
      .send({ items: [{ product: 'Other Item', quantity: 1, price: 100 }] });
    expect(editAfterPaid.status).toBe(409);
    expect(editAfterPaid.body.error.code).toBe('ORDER_NOT_EDITABLE');

    // 8. Cancel paid order
    const cancelRes = await request(instance.app)
      .post(`/api/v1/orders/${created.id}/cancel`)
      .set('X-API-Key', TEST_API_KEY)
      .send({ reason: 'Customer requested size exchange' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('cancelled');
    expect(cancelRes.body.data.cancelReason).toBe('Customer requested size exchange');
    expect(cancelRes.body.data.cancelledAt).toBeTruthy();

    // 9. Reject cancelling twice
    const cancelAgain = await request(instance.app)
      .post(`/api/v1/orders/${created.id}/cancel`)
      .set('X-API-Key', TEST_API_KEY);
    expect(cancelAgain.status).toBe(409);
    expect(cancelAgain.body.error.code).toBe('ORDER_ALREADY_CANCELLED');
  });

  it('prevents cancelling a shipped order', async () => {
    const created = await request(instance.app)
      .post('/api/v1/orders')
      .set('X-API-Key', TEST_API_KEY)
      .send(sampleOrder);
    const id = created.body.data.id;

    await request(instance.app)
      .patch(`/api/v1/orders/${id}`)
      .set('X-API-Key', TEST_API_KEY)
      .send({ status: 'paid' });
    await request(instance.app)
      .patch(`/api/v1/orders/${id}`)
      .set('X-API-Key', TEST_API_KEY)
      .send({ status: 'shipped' });

    const cancelShipped = await request(instance.app)
      .post(`/api/v1/orders/${id}/cancel`)
      .set('X-API-Key', TEST_API_KEY);
    expect(cancelShipped.status).toBe(409);
    expect(cancelShipped.body.error.code).toBe('ORDER_ALREADY_SHIPPED');
  });

  it('returns sensible 400 and 404 errors', async () => {
    const badUuid = await request(instance.app).get('/api/v1/orders/not-a-uuid');
    expect(badUuid.status).toBe(400);
    expect(badUuid.body.error.code).toBe('VALIDATION_ERROR');

    const missing = await request(instance.app).get('/api/v1/orders/00000000-0000-4000-8000-000000000000');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');

    const badJson = await request(instance.app)
      .post('/api/v1/orders')
      .set('X-API-Key', TEST_API_KEY)
      .set('Content-Type', 'application/json')
      .send('{broken json');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe('INVALID_JSON');

    const unknownRoute = await request(instance.app).get('/api/v1/does-not-exist');
    expect(unknownRoute.status).toBe(404);
  });

  it('supports Idempotency-Key replay and rejects payload mismatch', async () => {
    const key = 'order-checkout-2026-001';

    const first = await request(instance.app)
      .post('/api/v1/orders')
      .set('X-API-Key', TEST_API_KEY)
      .set('Idempotency-Key', key)
      .send(sampleOrder);
    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();

    // Exact retry (with different key ordering) replays same order without duplicate
    const reordered = {
      notes: sampleOrder.notes,
      items: sampleOrder.items,
      customer: sampleOrder.customer,
    };
    const replay = await request(instance.app)
      .post('/api/v1/orders')
      .set('X-API-Key', TEST_API_KEY)
      .set('Idempotency-Key', key)
      .send(reordered);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.data.id).toBe(first.body.data.id);

    // Ensure only 1 order was stored
    const list = await request(instance.app).get('/api/v1/orders');
    expect(list.body.pagination.total).toBe(1);

    // Reusing key with different payload returns 409
    const mismatch = await request(instance.app)
      .post('/api/v1/orders')
      .set('X-API-Key', TEST_API_KEY)
      .set('Idempotency-Key', key)
      .send({
        ...sampleOrder,
        notes: 'Different payload!',
      });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('enforces rate limiting on write endpoints while allowing reads', async () => {
    instance.close();
    instance = createApp(buildConfig({ rateLimitMaxWrites: 3, rateLimitWindowMs: 60_000 }));

    for (let i = 0; i < 3; i += 1) {
      const res = await request(instance.app)
        .post('/api/v1/orders')
        .set('X-API-Key', TEST_API_KEY)
        .send(sampleOrder);
      expect(res.status).toBe(201);
      expect(res.headers['x-ratelimit-limit']).toBe('3');
      expect(res.headers['x-ratelimit-remaining']).toBe(String(2 - i));
    }

    const blocked = await request(instance.app)
      .post('/api/v1/orders')
      .set('X-API-Key', TEST_API_KEY)
      .send(sampleOrder);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Read endpoint remains unaffected
    const readRes = await request(instance.app).get('/api/v1/orders');
    expect(readRes.status).toBe(200);
    expect(readRes.body.pagination.total).toBe(3);
  });
});
