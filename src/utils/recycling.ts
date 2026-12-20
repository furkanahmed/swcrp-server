import {
  PROCESSING_STATUS,
  PROCESSING_STATUS_VALUES,
  type ProcessingStatus,
} from "../constants";
import { ACTUAL_WEIGHT_MAX } from "./finalFee";

export const RECYCLING_NOTES_MAX = 500;
export const WEIGHT_TOLERANCE = 1e-9;

export function roundWeight(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

export function parseRecyclingWeight(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function isValidRecyclingStatus(value: unknown): value is ProcessingStatus {
  return (
    typeof value === "string" &&
    (PROCESSING_STATUS_VALUES as readonly string[]).includes(value)
  );
}

export interface RecyclingWeightResult {
  recyclableWeight: number | null;
  nonRecyclableWeight: number | null;
  error: string | null;
}

// Recyclable + non-recyclable weight must equal the actual collected weight.
export function validateRecyclingWeights(input: {
  actualWeight: unknown;
  recyclableWeight: unknown;
  nonRecyclableWeight: unknown;
}): RecyclingWeightResult {
  const actualWeight =
    typeof input.actualWeight === "number" ? roundWeight(input.actualWeight) : NaN;

  if (
    !Number.isFinite(actualWeight) ||
    actualWeight <= 0 ||
    actualWeight > ACTUAL_WEIGHT_MAX
  ) {
    return {
      recyclableWeight: null,
      nonRecyclableWeight: null,
      error: "Actual collected weight is not available for this category.",
    };
  }

  const recyclable = parseRecyclingWeight(input.recyclableWeight);
  const nonRecyclable = parseRecyclingWeight(input.nonRecyclableWeight);
  if (recyclable === null || nonRecyclable === null) {
    return {
      recyclableWeight: null,
      nonRecyclableWeight: null,
      error: "Enter valid recyclable and non-recyclable weights.",
    };
  }

  const roundedRecyclable = roundWeight(recyclable);
  const roundedNonRecyclable = roundWeight(nonRecyclable);

  if (roundedRecyclable < 0 || roundedNonRecyclable < 0) {
    return {
      recyclableWeight: roundedRecyclable,
      nonRecyclableWeight: roundedNonRecyclable,
      error: "Weights cannot be negative.",
    };
  }

  if (roundedRecyclable > actualWeight || roundedNonRecyclable > actualWeight) {
    return {
      recyclableWeight: roundedRecyclable,
      nonRecyclableWeight: roundedNonRecyclable,
      error: "Weights cannot exceed the actual collected weight.",
    };
  }

  if (
    Math.abs(roundedRecyclable + roundedNonRecyclable - actualWeight) >
    WEIGHT_TOLERANCE
  ) {
    return {
      recyclableWeight: roundedRecyclable,
      nonRecyclableWeight: roundedNonRecyclable,
      error:
        "Recyclable and non-recyclable weights must add up to the actual collected weight.",
    };
  }

  return {
    recyclableWeight: roundedRecyclable,
    nonRecyclableWeight: roundedNonRecyclable,
    error: null,
  };
}

export interface RecyclingCategoryLike {
  category: unknown;
  actualWeight?: number | null;
}

export interface RecyclingRecordLike {
  category: unknown;
  actualWeight: number;
  recyclableWeight: number;
  nonRecyclableWeight: number;
  processingStatus: string;
}

// Completion is allowed only when every request category has a valid,
// processed recycling record that still matches the collected weight.
export function areAllCategoriesProcessed(
  categories: RecyclingCategoryLike[],
  records: RecyclingRecordLike[]
): boolean {
  if (categories.length === 0) return false;

  return categories.every((category) => {
    if (typeof category.actualWeight !== "number") return false;
    const actualWeight = roundWeight(category.actualWeight);
    const record = records.find(
      (item) => String(item.category) === String(category.category)
    );

    if (!record || record.processingStatus !== PROCESSING_STATUS.PROCESSED) {
      return false;
    }

    return (
      Math.abs(roundWeight(record.actualWeight) - actualWeight) <=
        WEIGHT_TOLERANCE &&
      Math.abs(
        roundWeight(record.recyclableWeight) +
          roundWeight(record.nonRecyclableWeight) -
          actualWeight
      ) <= WEIGHT_TOLERANCE
    );
  });
}
