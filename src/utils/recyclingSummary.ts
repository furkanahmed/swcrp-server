import type { Types } from "mongoose";
import { PROCESSING_STATUS } from "../constants";
import { RecyclingRecord } from "../models/RecyclingRecord";
import "../models/RecyclingCenter";
import { roundWeight } from "./recycling";

export interface RecyclingSummaryRequest {
  _id: Types.ObjectId;
  categories: Array<{ category: Types.ObjectId; name: string }>;
}

// Builds the recycling records and totals for one request. Shared by the
// Operator request/recycling routes and the Customer/Admin request details.
export async function getRecyclingSummary(request: RecyclingSummaryRequest) {
  const recyclingRecords = await RecyclingRecord.find({ request: request._id })
    .populate("recyclingCenter", "name")
    .sort({ createdAt: 1 })
    .lean();

  const categoryNameById = new Map(
    request.categories.map((item) => [String(item.category), item.name])
  );
  const records = recyclingRecords.map((record) => {
    const center = record.recyclingCenter as unknown as {
      _id?: unknown;
      name?: string;
    } | null;

    return {
      _id: String(record._id),
      category: String(record.category),
      categoryName:
        categoryNameById.get(String(record.category)) ?? "Unknown category",
      actualWeight: record.actualWeight,
      recyclableWeight: record.recyclableWeight,
      nonRecyclableWeight: record.nonRecyclableWeight,
      recyclingCenter: center
        ? { _id: String(center._id), name: center.name ?? "" }
        : null,
      notes: record.notes ?? "",
      processingStatus: record.processingStatus,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  });

  return {
    records,
    totalRecyclableWeight: roundWeight(
      records.reduce((sum, record) => sum + record.recyclableWeight, 0)
    ),
    totalNonRecyclableWeight: roundWeight(
      records.reduce((sum, record) => sum + record.nonRecyclableWeight, 0)
    ),
    processedCategories: records.filter(
      (record) => record.processingStatus === PROCESSING_STATUS.PROCESSED
    ).length,
    totalCategories: request.categories.length,
  };
}
