export const ORDER_STATUSES = ['pending', 'paid', 'shipped', 'cancelled'] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface Customer {
  name: string;
  email: string;
  phone?: string;
  shippingAddress?: string;
}

export interface OrderItemInput {
  product: string;
  quantity: number;
  price: number;
}

export interface OrderItem {
  id: string;
  product: string;
  quantity: number;
  /** Unit price formatted as a 2-decimal number (derived from priceMinor). */
  price: number;
  /** Line subtotal (quantity * price) derived from minor units. */
  subtotal: number;
}

export interface Order {
  id: string;
  customer: Customer;
  items: OrderItem[];
  status: OrderStatus;
  currency: string;
  totalAmount: number;
  totalItems: number;
  notes: string | null;
  cancelReason: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderListResult {
  data: Order[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
