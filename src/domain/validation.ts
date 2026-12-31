import { z } from 'zod';
import { ORDER_STATUSES } from './types.js';

const hasAtMostTwoDecimals = (value: number): boolean => {
  return Math.abs(Math.round(value * 100) - value * 100) < 1e-6;
};

export const customerSchema = z.object({
  name: z.string().trim().min(1, 'Customer name is required').max(120),
  email: z.string().trim().email('Customer email must be a valid email address').max(254),
  phone: z.string().trim().min(5).max(30).optional(),
  shippingAddress: z.string().trim().min(5).max(500).optional(),
});

export const lineItemSchema = z.object({
  product: z.string().trim().min(1, 'Product name is required').max(200),
  quantity: z
    .number({ invalid_type_error: 'Quantity must be a number' })
    .int('Quantity must be a whole integer')
    .min(1, 'Quantity must be at least 1')
    .max(10_000, 'Quantity cannot exceed 10,000'),
  price: z
    .number({ invalid_type_error: 'Price must be a number' })
    .finite('Price must be a finite number')
    .positive('Price must be greater than 0')
    .max(10_000_000, 'Price exceeds maximum allowed value')
    .refine(hasAtMostTwoDecimals, 'Price must have at most 2 decimal places'),
});

export const createOrderSchema = z.object({
  customer: customerSchema,
  items: z.array(lineItemSchema).min(1, 'Order must contain at least one line item').max(100),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO 4217 code (e.g. INR, USD)')
    .default('INR'),
  notes: z.string().trim().max(1000).optional(),
});

export const updateOrderSchema = z
  .object({
    customer: customerSchema.optional(),
    items: z.array(lineItemSchema).min(1, 'Order must contain at least one line item').max(100).optional(),
    status: z.enum(ORDER_STATUSES).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .refine(
    (payload) =>
      payload.customer !== undefined ||
      payload.items !== undefined ||
      payload.status !== undefined ||
      payload.notes !== undefined,
    { message: 'At least one field (customer, items, status, or notes) must be provided to update an order' },
  );

export const cancelOrderSchema = z
  .object({
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .optional();

export const orderIdParamSchema = z.object({
  id: z.string().uuid('Order ID must be a valid UUID'),
});

export const listOrdersQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  email: z.string().trim().email('email query filter must be a valid email').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1, 'Idempotency-Key header cannot be empty')
  .max(128, 'Idempotency-Key header cannot exceed 128 characters')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency-Key may only contain letters, numbers, ., _, :, and -');

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderInput = z.infer<typeof updateOrderSchema>;
export type CancelOrderInput = z.infer<typeof cancelOrderSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
