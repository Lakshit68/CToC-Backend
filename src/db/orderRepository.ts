import crypto from 'node:crypto';
import type { SqliteDatabase } from './database.js';
import type { Customer, Order, OrderItem, OrderListResult, OrderStatus } from '../domain/types.js';
import { fromMinorUnits, type ComputedLineItem } from '../domain/money.js';
import type { ListOrdersQuery } from '../domain/validation.js';

interface OrderRow {
  id: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  customer_shipping_address: string | null;
  status: OrderStatus;
  currency: string;
  total_amount_minor: number;
  total_items: number;
  notes: string | null;
  cancel_reason: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
}

interface OrderItemRow {
  id: string;
  order_id: string;
  product: string;
  quantity: number;
  price_minor: number;
  subtotal_minor: number;
}

export interface IdempotencyRecord {
  key: string;
  requestHash: string;
  orderId: string;
  statusCode: number;
  responseBody: string;
  createdAt: string;
  expiresAt: string;
}

interface IdempotencyRow {
  key: string;
  request_hash: string;
  order_id: string;
  status_code: number;
  response_body: string;
  created_at: string;
  expires_at: string;
}

export interface CreateOrderData {
  id: string;
  customer: Customer;
  lineItems: ComputedLineItem[];
  currency: string;
  totalAmountMinor: number;
  totalItems: number;
  notes: string | null;
  now: string;
}

export interface UpdateOrderData {
  customer?: Customer;
  lineItems?: ComputedLineItem[];
  totalAmountMinor?: number;
  totalItems?: number;
  status?: OrderStatus;
  notes?: string | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  now: string;
}

export class OrderRepository {
  constructor(private readonly db: SqliteDatabase) {}

  public create(data: CreateOrderData): Order {
    const insertOrder = this.db.prepare(`
      INSERT INTO orders (
        id, customer_name, customer_email, customer_phone, customer_shipping_address,
        status, currency, total_amount_minor, total_items, notes, cancel_reason, cancelled_at,
        created_at, updated_at
      ) VALUES (
        @id, @customerName, @customerEmail, @customerPhone, @customerShippingAddress,
        'pending', @currency, @totalAmountMinor, @totalItems, @notes, NULL, NULL,
        @now, @now
      )
    `);

    const insertItem = this.db.prepare(`
      INSERT INTO order_items (id, order_id, product, quantity, price_minor, subtotal_minor)
      VALUES (@id, @orderId, @product, @quantity, @priceMinor, @subtotalMinor)
    `);

    const tx = this.db.transaction(() => {
      insertOrder.run({
        id: data.id,
        customerName: data.customer.name,
        customerEmail: data.customer.email.toLowerCase(),
        customerPhone: data.customer.phone ?? null,
        customerShippingAddress: data.customer.shippingAddress ?? null,
        currency: data.currency,
        totalAmountMinor: data.totalAmountMinor,
        totalItems: data.totalItems,
        notes: data.notes,
        now: data.now,
      });

      for (const item of data.lineItems) {
        insertItem.run({
          id: crypto.randomUUID(),
          orderId: data.id,
          product: item.product,
          quantity: item.quantity,
          priceMinor: item.priceMinor,
          subtotalMinor: item.subtotalMinor,
        });
      }

      return this.findByIdOrThrow(data.id);
    });

    return tx();
  }

  public createWithIdempotency(
    data: CreateOrderData,
    idempotency: { key: string; requestHash: string; statusCode: number; ttlHours: number },
  ): Order {
    const insertIdempotency = this.db.prepare(`
      INSERT INTO idempotency_keys (key, request_hash, order_id, status_code, response_body, created_at, expires_at)
      VALUES (@key, @requestHash, @orderId, @statusCode, @responseBody, @createdAt, @expiresAt)
    `);

    const tx = this.db.transaction(() => {
      const order = this.create(data);
      const expiresAt = new Date(Date.parse(data.now) + idempotency.ttlHours * 3_600_000).toISOString();
      insertIdempotency.run({
        key: idempotency.key,
        requestHash: idempotency.requestHash,
        orderId: order.id,
        statusCode: idempotency.statusCode,
        responseBody: JSON.stringify(order),
        createdAt: data.now,
        expiresAt,
      });
      return order;
    });

    return tx();
  }

  public findIdempotencyKey(key: string, nowIso: string): IdempotencyRecord | null {
    // Purge expired entry for this key if present so it can be reused safely after TTL
    this.db.prepare(`DELETE FROM idempotency_keys WHERE key = ? AND expires_at <= ?`).run(key, nowIso);

    const row = this.db
      .prepare(`SELECT * FROM idempotency_keys WHERE key = ?`)
      .get(key) as IdempotencyRow | undefined;

    if (!row) return null;

    return {
      key: row.key,
      requestHash: row.request_hash,
      orderId: row.order_id,
      statusCode: row.status_code,
      responseBody: row.response_body,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  public purgeExpiredIdempotencyKeys(nowIso: string): number {
    const info = this.db.prepare(`DELETE FROM idempotency_keys WHERE expires_at <= ?`).run(nowIso);
    return info.changes;
  }

  public findById(id: string): Order | null {
    const row = this.db.prepare(`SELECT * FROM orders WHERE id = ?`).get(id) as OrderRow | undefined;
    if (!row) return null;

    const itemRows = this.db
      .prepare(`SELECT * FROM order_items WHERE order_id = ? ORDER BY rowid ASC`)
      .all(id) as OrderItemRow[];

    return this.mapOrder(row, itemRows);
  }

  public list(query: ListOrdersQuery): OrderListResult {
    const conditions: string[] = [];
    const params: Record<string, string | number> = {};

    if (query.status) {
      conditions.push('status = @status');
      params.status = query.status;
    }
    if (query.email) {
      conditions.push('customer_email = @email');
      params.email = query.email.toLowerCase();
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS total FROM orders ${whereClause}`)
      .get(params) as { total: number };
    const total = countRow.total;

    const offset = (query.page - 1) * query.limit;
    const orderRows = this.db
      .prepare(`SELECT * FROM orders ${whereClause} ORDER BY created_at DESC, rowid DESC LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit: query.limit, offset }) as OrderRow[];

    const itemsByOrder = this.loadItemsForOrders(orderRows.map((r) => r.id));

    return {
      data: orderRows.map((row) => this.mapOrder(row, itemsByOrder.get(row.id) ?? [])),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  public update(id: string, data: UpdateOrderData): Order {
    const tx = this.db.transaction(() => {
      const existing = this.db.prepare(`SELECT * FROM orders WHERE id = ?`).get(id) as OrderRow | undefined;
      if (!existing) {
        throw new Error(`Order ${id} missing inside update transaction`);
      }

      this.db
        .prepare(`
          UPDATE orders SET
            customer_name = @customerName,
            customer_email = @customerEmail,
            customer_phone = @customerPhone,
            customer_shipping_address = @customerShippingAddress,
            status = @status,
            total_amount_minor = @totalAmountMinor,
            total_items = @totalItems,
            notes = @notes,
            cancel_reason = @cancelReason,
            cancelled_at = @cancelledAt,
            updated_at = @updatedAt
          WHERE id = @id
        `)
        .run({
          id,
          customerName: data.customer?.name ?? existing.customer_name,
          customerEmail: (data.customer?.email ?? existing.customer_email).toLowerCase(),
          customerPhone: data.customer ? (data.customer.phone ?? null) : existing.customer_phone,
          customerShippingAddress: data.customer
            ? (data.customer.shippingAddress ?? null)
            : existing.customer_shipping_address,
          status: data.status ?? existing.status,
          totalAmountMinor: data.totalAmountMinor ?? existing.total_amount_minor,
          totalItems: data.totalItems ?? existing.total_items,
          notes: data.notes !== undefined ? data.notes : existing.notes,
          cancelReason: data.cancelReason !== undefined ? data.cancelReason : existing.cancel_reason,
          cancelledAt: data.cancelledAt !== undefined ? data.cancelledAt : existing.cancelled_at,
          updatedAt: data.now,
        });

      if (data.lineItems) {
        this.db.prepare(`DELETE FROM order_items WHERE order_id = ?`).run(id);
        const insertItem = this.db.prepare(`
          INSERT INTO order_items (id, order_id, product, quantity, price_minor, subtotal_minor)
          VALUES (@id, @orderId, @product, @quantity, @priceMinor, @subtotalMinor)
        `);
        for (const item of data.lineItems) {
          insertItem.run({
            id: crypto.randomUUID(),
            orderId: id,
            product: item.product,
            quantity: item.quantity,
            priceMinor: item.priceMinor,
            subtotalMinor: item.subtotalMinor,
          });
        }
      }

      return this.findByIdOrThrow(id);
    });

    return tx();
  }

  public ping(): boolean {
    const row = this.db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    return row?.ok === 1;
  }

  private findByIdOrThrow(id: string): Order {
    const order = this.findById(id);
    if (!order) {
      throw new Error(`Order ${id} could not be loaded after write`);
    }
    return order;
  }

  private loadItemsForOrders(orderIds: string[]): Map<string, OrderItemRow[]> {
    const grouped = new Map<string, OrderItemRow[]>();
    if (orderIds.length === 0) return grouped;

    const placeholders = orderIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders}) ORDER BY rowid ASC`)
      .all(...orderIds) as OrderItemRow[];

    for (const row of rows) {
      const list = grouped.get(row.order_id);
      if (list) {
        list.push(row);
      } else {
        grouped.set(row.order_id, [row]);
      }
    }
    return grouped;
  }

  private mapOrder(row: OrderRow, itemRows: OrderItemRow[]): Order {
    const customer: Customer = {
      name: row.customer_name,
      email: row.customer_email,
      ...(row.customer_phone !== null ? { phone: row.customer_phone } : {}),
      ...(row.customer_shipping_address !== null ? { shippingAddress: row.customer_shipping_address } : {}),
    };

    const items: OrderItem[] = itemRows.map((item) => ({
      id: item.id,
      product: item.product,
      quantity: item.quantity,
      price: fromMinorUnits(item.price_minor),
      subtotal: fromMinorUnits(item.subtotal_minor),
    }));

    return {
      id: row.id,
      customer,
      items,
      status: row.status,
      currency: row.currency,
      totalAmount: fromMinorUnits(row.total_amount_minor),
      totalItems: row.total_items,
      notes: row.notes,
      cancelReason: row.cancel_reason,
      cancelledAt: row.cancelled_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
