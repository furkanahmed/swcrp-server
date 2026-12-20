// The final fee is always calculated on the backend from the actual weights
// recorded by the Operator and the unit price saved when the Customer
// submitted the request. Operators never send a price or amount.
export const ACTUAL_WEIGHT_MAX = 10000;

export interface FinalFeeCategory {
  actualWeight?: number | null;
  unitPrice: number;
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

// Every category must have a valid recorded actual weight and a saved price
// before the final fee can be confirmed.
export function hasCompleteActualWeights(
  categories: FinalFeeCategory[]
): boolean {
  if (categories.length === 0) return false;

  return categories.every(
    (item) =>
      typeof item.actualWeight === "number" &&
      Number.isFinite(item.actualWeight) &&
      item.actualWeight > 0 &&
      item.actualWeight <= ACTUAL_WEIGHT_MAX &&
      typeof item.unitPrice === "number" &&
      Number.isFinite(item.unitPrice) &&
      item.unitPrice >= 0
  );
}

// Final Fee = Sum of (Actual Weight × Saved Price per KG)
export function calculateFinalFee(
  categories: FinalFeeCategory[]
): number | null {
  if (!hasCompleteActualWeights(categories)) return null;

  const total = categories.reduce(
    (sum, item) => sum + (item.actualWeight as number) * item.unitPrice,
    0
  );
  return roundMoney(total);
}
