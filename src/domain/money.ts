/**
 * Converts a decimal currency amount (up to 2 decimal places) to integer minor
 * units (e.g. paise/cents) to avoid floating-point rounding drift.
 */
export function toMinorUnits(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new RangeError(`Invalid monetary amount: ${amount}`);
  }
  return Math.round((amount + Number.EPSILON) * 100);
}

/**
 * Converts integer minor units back to a 2-decimal JS number for JSON output.
 */
export function fromMinorUnits(minorUnits: number): number {
  return Number((minorUnits / 100).toFixed(2));
}

export interface ComputedLineItem {
  product: string;
  quantity: number;
  priceMinor: number;
  subtotalMinor: number;
}

export function calculateOrderTotals(items: Array<{ product: string; quantity: number; price: number }>): {
  lineItems: ComputedLineItem[];
  totalAmountMinor: number;
  totalItems: number;
} {
  let totalAmountMinor = 0;
  let totalItems = 0;

  const lineItems: ComputedLineItem[] = items.map((item) => {
    const priceMinor = toMinorUnits(item.price);
    const subtotalMinor = priceMinor * item.quantity;
    totalAmountMinor += subtotalMinor;
    totalItems += item.quantity;

    return {
      product: item.product,
      quantity: item.quantity,
      priceMinor,
      subtotalMinor,
    };
  });

  return { lineItems, totalAmountMinor, totalItems };
}
