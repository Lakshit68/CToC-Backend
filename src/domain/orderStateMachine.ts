import { OrderStatus } from './types.js';
import { ConflictError } from './errors.js';

/**
 * Allowed order lifecycle transitions:
 *   pending   -> paid | cancelled
 *   paid      -> shipped | cancelled
 *   shipped   -> (terminal)
 *   cancelled -> (terminal)
 */
const ALLOWED_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ['paid', 'cancelled'],
  paid: ['shipped', 'cancelled'],
  shipped: [],
  cancelled: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransition(from, to)) {
    const allowed = ALLOWED_TRANSITIONS[from];
    const hint = allowed.length > 0 ? `Allowed next statuses: ${allowed.join(', ')}.` : `'${from}' is a terminal status.`;
    throw new ConflictError(
      'INVALID_STATUS_TRANSITION',
      `Cannot transition order from '${from}' to '${to}'. ${hint}`,
    );
  }
}

export function assertCanCancel(status: OrderStatus): void {
  if (status === 'cancelled') {
    throw new ConflictError('ORDER_ALREADY_CANCELLED', 'Order is already cancelled.');
  }
  if (status === 'shipped') {
    throw new ConflictError('ORDER_ALREADY_SHIPPED', 'Shipped orders cannot be cancelled.');
  }
}

export function assertCanEditDetails(status: OrderStatus): void {
  if (status !== 'pending') {
    throw new ConflictError(
      'ORDER_NOT_EDITABLE',
      `Customer details and line items can only be modified while order status is 'pending' (current status: '${status}').`,
    );
  }
}

export function getAllowedNextStatuses(status: OrderStatus): readonly OrderStatus[] {
  return ALLOWED_TRANSITIONS[status];
}
