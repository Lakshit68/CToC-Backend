import { describe, it, expect } from 'vitest';
import { toMinorUnits, fromMinorUnits, calculateOrderTotals } from '../src/domain/money.js';
import {
  assertCanCancel,
  assertCanEditDetails,
  assertValidTransition,
  canTransition,
} from '../src/domain/orderStateMachine.js';
import { createOrderSchema, updateOrderSchema, idempotencyKeySchema } from '../src/domain/validation.js';
import { hashCanonicalPayload } from '../src/services/orderService.js';
import { SlidingWindowRateLimiter } from '../src/services/rateLimiter.js';
import { isValidApiKey } from '../src/middleware/auth.js';

describe('money utilities', () => {
  it('avoids floating-point drift on decimal totals', () => {
    // Classic JS trap: 0.1 + 0.2 = 0.30000000000000004
    const totals = calculateOrderTotals([
      { product: 'Button Set', quantity: 1, price: 0.1 },
      { product: 'Thread Spool', quantity: 1, price: 0.2 },
    ]);
    expect(totals.totalAmountMinor).toBe(30);
    expect(fromMinorUnits(totals.totalAmountMinor)).toBe(0.3);
    expect(totals.totalItems).toBe(2);
  });

  it('multiplies quantity and price in integer minor units', () => {
    const totals = calculateOrderTotals([
      { product: 'Silk Kurta', quantity: 3, price: 1999.99 },
      { product: 'Pocket Square', quantity: 2, price: 499.5 },
    ]);
    expect(totals.totalAmountMinor).toBe(3 * 199999 + 2 * 49950);
    expect(fromMinorUnits(totals.totalAmountMinor)).toBe(6998.97);
    expect(totals.totalItems).toBe(5);
  });

  it('converts finite amounts to minor units and rejects non-finite numbers', () => {
    expect(toMinorUnits(19.9)).toBe(1990);
    expect(() => toMinorUnits(Number.NaN)).toThrow(RangeError);
    expect(() => toMinorUnits(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('order state machine', () => {
  it('allows valid lifecycle transitions', () => {
    expect(canTransition('pending', 'paid')).toBe(true);
    expect(canTransition('pending', 'cancelled')).toBe(true);
    expect(canTransition('paid', 'shipped')).toBe(true);
    expect(canTransition('paid', 'cancelled')).toBe(true);
    expect(canTransition('pending', 'pending')).toBe(true);
    expect(() => assertValidTransition('pending', 'paid')).not.toThrow();
  });

  it('rejects invalid lifecycle transitions', () => {
    expect(canTransition('pending', 'shipped')).toBe(false);
    expect(canTransition('shipped', 'cancelled')).toBe(false);
    expect(canTransition('shipped', 'paid')).toBe(false);
    expect(canTransition('cancelled', 'paid')).toBe(false);
    expect(canTransition('cancelled', 'pending')).toBe(false);
    expect(() => assertValidTransition('pending', 'shipped')).toThrow(/Cannot transition order/);
    expect(() => assertValidTransition('shipped', 'paid')).toThrow(/terminal status/);
  });

  it('enforces cancellation and editability rules', () => {
    expect(() => assertCanCancel('pending')).not.toThrow();
    expect(() => assertCanCancel('paid')).not.toThrow();
    expect(() => assertCanCancel('shipped')).toThrow(/cannot be cancelled/i);
    expect(() => assertCanCancel('cancelled')).toThrow(/already cancelled/i);

    expect(() => assertCanEditDetails('pending')).not.toThrow();
    expect(() => assertCanEditDetails('paid')).toThrow(/only be modified while order status is 'pending'/i);
    expect(() => assertCanEditDetails('shipped')).toThrow();
    expect(() => assertCanEditDetails('cancelled')).toThrow();
  });
});

describe('validation schemas', () => {
  it('accepts valid createOrder payload and defaults currency to INR', () => {
    const parsed = createOrderSchema.parse({
      customer: { name: 'Rhea Kapoor', email: 'rhea@example.com' },
      items: [{ product: 'Linen Blazer', quantity: 1, price: 8500 }],
    });
    expect(parsed.currency).toBe('INR');
  });

  it('rejects empty items, fractional quantity, negative price, and >2 decimals', () => {
    expect(
      createOrderSchema.safeParse({
        customer: { name: 'A', email: 'a@example.com' },
        items: [],
      }).success,
    ).toBe(false);

    expect(
      createOrderSchema.safeParse({
        customer: { name: 'A', email: 'a@example.com' },
        items: [{ product: 'Scarf', quantity: 1.5, price: 100 }],
      }).success,
    ).toBe(false);

    expect(
      createOrderSchema.safeParse({
        customer: { name: 'A', email: 'a@example.com' },
        items: [{ product: 'Scarf', quantity: 1, price: -5 }],
      }).success,
    ).toBe(false);

    expect(
      createOrderSchema.safeParse({
        customer: { name: 'A', email: 'a@example.com' },
        items: [{ product: 'Scarf', quantity: 1, price: 10.999 }],
      }).success,
    ).toBe(false);
  });

  it('requires at least one field in updateOrderSchema', () => {
    expect(updateOrderSchema.safeParse({}).success).toBe(false);
    expect(updateOrderSchema.safeParse({ status: 'paid' }).success).toBe(true);
  });

  it('validates idempotency keys', () => {
    expect(idempotencyKeySchema.safeParse('ord-req_2026:01.a').success).toBe(true);
    expect(idempotencyKeySchema.safeParse('').success).toBe(false);
    expect(idempotencyKeySchema.safeParse('has spaces').success).toBe(false);
    expect(idempotencyKeySchema.safeParse('x'.repeat(129)).success).toBe(false);
  });
});

describe('canonical payload hashing', () => {
  it('produces identical hash regardless of object key order', () => {
    const a = { customer: { name: 'Maya', email: 'maya@example.com' }, currency: 'INR', items: [] };
    const b = { currency: 'INR', items: [], customer: { email: 'maya@example.com', name: 'Maya' } };
    expect(hashCanonicalPayload(a)).toBe(hashCanonicalPayload(b));
  });

  it('produces different hash when values differ', () => {
    const a = { items: [{ product: 'Kurta', quantity: 1, price: 100 }] };
    const b = { items: [{ product: 'Kurta', quantity: 2, price: 100 }] };
    expect(hashCanonicalPayload(a)).not.toBe(hashCanonicalPayload(b));
  });
});

describe('SlidingWindowRateLimiter', () => {
  it('allows up to maxRequests then blocks with Retry-After until window slides', () => {
    let now = 10_000;
    const limiter = new SlidingWindowRateLimiter(3, 5_000, () => now);

    expect(limiter.consume('client-1')).toMatchObject({ allowed: true, remaining: 2 });
    now += 1_000;
    expect(limiter.consume('client-1')).toMatchObject({ allowed: true, remaining: 1 });
    now += 1_000;
    expect(limiter.consume('client-1')).toMatchObject({ allowed: true, remaining: 0 });

    const blocked = limiter.consume('client-1');
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBe(3);

    // Different client is isolated
    expect(limiter.consume('client-2').allowed).toBe(true);

    // Move past first timestamp expiry (10_000 + 5_000 = 15_000)
    now = 15_001;
    expect(limiter.consume('client-1')).toMatchObject({ allowed: true, remaining: 0 });
  });
});

describe('API key verification', () => {
  it('accepts exact key and rejects missing or mismatched keys', () => {
    expect(isValidApiKey('secret-key-123', 'secret-key-123')).toBe(true);
    expect(isValidApiKey('secret-key-124', 'secret-key-123')).toBe(false);
    expect(isValidApiKey(undefined, 'secret-key-123')).toBe(false);
    expect(isValidApiKey('', 'secret-key-123')).toBe(false);
  });
});
