import { Schema, Types } from "mongoose";
import {
  PROCESSING_STATUS,
  PROCESSING_STATUS_VALUES,
  type ProcessingStatus,
} from "../constants";
import { registerModel } from "./register";

export interface IRecyclingRecord {
  request: Types.ObjectId;
  operator: Types.ObjectId;
  category: Types.ObjectId;
  actualWeight: number;
  recyclableWeight: number;
  nonRecyclableWeight: number;
  recyclingCenter?: Types.ObjectId;
  notes?: string;
  processingStatus: ProcessingStatus;
  createdAt: Date;
  updatedAt: Date;
}

const recyclingRecordSchema = new Schema<IRecyclingRecord>(
  {
    request: { type: Schema.Types.ObjectId, ref: "CollectionRequest", required: true },
    operator: { type: Schema.Types.ObjectId, ref: "User", required: true },
    category: { type: Schema.Types.ObjectId, ref: "Category", required: true },
    actualWeight: { type: Number, required: true, min: 0 },
    recyclableWeight: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: function (value: number): boolean {
          const record = this as unknown as IRecyclingRecord;
          return Math.abs(value + record.nonRecyclableWeight - record.actualWeight) < 1e-9;
        },
        message: "Recyclable + non-recyclable weight must equal actual collected weight",
      },
    },
    nonRecyclableWeight: { type: Number, required: true, min: 0 },
    recyclingCenter: { type: Schema.Types.ObjectId, ref: "RecyclingCenter" },
    notes: { type: String },
    processingStatus: {
      type: String,
      enum: PROCESSING_STATUS_VALUES,
      default: PROCESSING_STATUS.PENDING,
    },
  },
  { timestamps: true }
);

// One recycling record per request category, updated as processing progresses.
recyclingRecordSchema.index({ request: 1, category: 1 }, { unique: true });

export const RecyclingRecord = registerModel<IRecyclingRecord>(
  "RecyclingRecord",
  recyclingRecordSchema
);
