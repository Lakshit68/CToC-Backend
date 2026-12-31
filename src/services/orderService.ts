import crypto from 'node:crypto';
import type { OrderRepository } from '../db/orderRepository.js';
import type { Order, OrderListResult } from '../domain/types.js';
import { calculateOrderTotals } from '../domain/money.js';
import {
  assertCanCancel,
  assertCanEditDetails,
  assertValidTransition,
} from '../domain/orderStateMachine.js';
import { ConflictError, NotFoundError } from '../domain/errors.js';
import type {
  CancelOrderInput,
  CreateOrderInput,
  ListOrdersQuery,
  UpdateOrderInput,
} from '../domain/validation.js';

export interface CreateOrderResult {
  order: Order;
  replayed: boolean;
  statusCode: number;
}

export class OrderService {
  constructor(
    private readonly repository: OrderRepository,
    private readonly options: { idempotencyTtlHours: number } = { idempotencyTtlHours: 24 },
  ) {}

  public createOrder(input: CreateOrderInput, idempotencyKey?: string): CreateOrderResult {
    const now = new Date().toISOString();
    const normalizedInput: CreateOrderInput = {
      ...input,
      customer: {
        ...input.customer,
        email: input.customer.email.toLowerCase(),
      },
    };

    if (idempotencyKey) {
      const requestHash = hashCanonicalPayload(normalizedInput);
      const existing = this.repository.findIdempotencyKey(idempotencyKey, now);

      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new ConflictError(
            'IDEMPOTENCY_KEY_REUSED',
            'This Idempotency-Key was already used with a different request payload.',
          );
        }
        return {
          order: JSON.parse(existing.responseBody) as Order,
          replayed: true,
          statusCode: existing.statusCode,
        };
      }

      const { lineItems, totalAmountMinor, totalItems } = calculateOrderTotals(normalizedInput.items);
      const order = this.repository.createWithIdempotency(
        {
          id: crypto.randomUUID(),
          customer: normalizedInput.customer,
          lineItems,
          currency: normalizedInput.currency,
          totalAmountMinor,
          totalItems,
          notes: normalizedInput.notes ?? null,
          now,
        },
        {
          key: idempotencyKey,
          requestHash,
          statusCode: 201,
          ttlHours: this.options.idempotencyTtlHours,
        },
      );

      return { order, replayed: false, statusCode: 201 };
    }

    const { lineItems, totalAmountMinor, totalItems } = calculateOrderTotals(normalizedInput.items);
    const order = this.repository.create({
      id: crypto.randomUUID(),
      customer: normalizedInput.customer,
      lineItems,
      currency: normalizedInput.currency,
      totalAmountMinor,
      totalItems,
      notes: normalizedInput.notes ?? null,
      now,
    });

    return { order, replayed: false, statusCode: 201 };
  }

  public getOrderById(id: string): Order {
    const order = this.repository.findById(id);
    if (!order) {
      throw new NotFoundError('Order', id);
    }
    return order;
  }

  public listOrders(query: ListOrdersQuery): OrderListResult {
    return this.repository.list(query);
  }

  public updateOrder(id: string, input: UpdateOrderInput): Order {
    const existing = this.getOrderById(id);
    const now = new Date().toISOString();

    const isEditingDetails = input.customer !== undefined || input.items !== undefined;
    if (isEditingDetails) {
      assertCanEditDetails(existing.status);
    }

    if (input.status !== undefined) {
      assertValidTransition(existing.status, input.status);
    }

    const totals = input.items ? calculateOrderTotals(input.items) : undefined;
    const transitioningToCancelled = input.status === 'cancelled' && existing.status !== 'cancelled';

    return this.repository.update(id, {
      customer: input.customer
        ? { ...input.customer, email: input.customer.email.toLowerCase() }
        : undefined,
      lineItems: totals?.lineItems,
      totalAmountMinor: totals?.totalAmountMinor,
      totalItems: totals?.totalItems,
      status: input.status,
      notes: input.notes,
      cancelledAt: transitioningToCancelled ? now : undefined,
      now,
    });
  }

  public cancelOrder(id: string, input?: CancelOrderInput): Order {
    const existing = this.getOrderById(id);
    assertCanCancel(existing.status);

    const now = new Date().toISOString();
    return this.repository.update(id, {
      status: 'cancelled',
      cancelReason: input?.reason ?? null,
      cancelledAt: now,
      now,
    });
  }
}

/**
 * Computes a deterministic SHA-256 hash of a JSON payload by sorting object keys
 * recursively so logically identical payloads produce the same digest.
 */
export function hashCanonicalPayload(payload: unknown): string {
  const canonical = stableStringify(payload);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}
