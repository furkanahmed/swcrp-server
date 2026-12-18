import { Schema, Types } from "mongoose";
import {
  PAYMENT_STATUS,
  PAYMENT_STATUS_VALUES,
  REQUEST_STATUS,
  REQUEST_STATUS_VALUES,
  TIME_SLOTS,
  type PaymentStatus,
  type RequestStatus,
} from "../constants";
import { registerModel } from "./register";

export interface IRequestCategory {
  category: Types.ObjectId;
  // Snapshot fields stay correct even if Admin later edits or deactivates a category.
  name: string;
  image?: string;
  unitPrice: number;
  estimatedWeight: number;
  description?: string;
  wasteImage?: string;
  actualWeight?: number;
  notes?: string;
}

export interface IStatusChange {
  status: RequestStatus;
  changedAt: Date;
  note?: string;
}

export interface ICollectionRequest {
  requestNumber: string;
  customer: Types.ObjectId;
  categories: IRequestCategory[];
  area: Types.ObjectId;
  areaName: string;
  pickupAddress: string;
  preferredDate: Date;
  preferredTimeSlot: string;
  instructions?: string;
  status: RequestStatus;
  paymentStatus: PaymentStatus;
  estimatedFee: number;
  finalFee?: number;
  assignedOperator?: Types.ObjectId;
  scheduledDate?: Date;
  scheduledTimeSlot?: string;
  collectionDate?: Date;
  collectionProofImage?: string;
  collectionNotes?: string;
  rejectionReason?: string;
  cancelledAt?: Date;
  statusHistory: IStatusChange[];
  createdAt: Date;
  updatedAt: Date;
}

const requestCategorySchema = new Schema<IRequestCategory>(
  {
    category: { type: Schema.Types.ObjectId, ref: "Category", required: true },
    name: { type: String, required: true },
    image: { type: String },
    unitPrice: { type: Number, required: true, min: 0 },
    estimatedWeight: { type: Number, required: true, min: 0 },
    description: { type: String },
    wasteImage: { type: String },
    actualWeight: { type: Number, min: 0 },
    notes: { type: String },
  },
  { _id: true }
);

const statusChangeSchema = new Schema<IStatusChange>(
  {
    status: { type: String, enum: REQUEST_STATUS_VALUES, required: true },
    changedAt: { type: Date, default: () => new Date() },
    note: { type: String },
  },
  { _id: false }
);

const collectionRequestSchema = new Schema<ICollectionRequest>(
  {
    requestNumber: { type: String, required: true, unique: true },
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    categories: {
      type: [requestCategorySchema],
      required: true,
      validate: {
        validator: (value: IRequestCategory[]) => value.length > 0,
        message: "A collection request must include at least one category",
      },
    },
    area: { type: Schema.Types.ObjectId, ref: "Area", required: true },
    areaName: { type: String, required: true },
    pickupAddress: { type: String, required: true },
    preferredDate: { type: Date, required: true },
    preferredTimeSlot: { type: String, enum: TIME_SLOTS, required: true },
    instructions: { type: String },
    status: { type: String, enum: REQUEST_STATUS_VALUES, default: REQUEST_STATUS.REQUESTED },
    paymentStatus: { type: String, enum: PAYMENT_STATUS_VALUES, default: PAYMENT_STATUS.UNPAID },
    estimatedFee: { type: Number, default: 0, min: 0 },
    finalFee: { type: Number, min: 0 },
    assignedOperator: { type: Schema.Types.ObjectId, ref: "User" },
    scheduledDate: { type: Date },
    scheduledTimeSlot: { type: String, enum: TIME_SLOTS },
    collectionDate: { type: Date },
    collectionProofImage: { type: String },
    collectionNotes: { type: String },
    rejectionReason: { type: String },
    cancelledAt: { type: Date },
    statusHistory: {
      type: [statusChangeSchema],
      default: () => [{ status: REQUEST_STATUS.REQUESTED, changedAt: new Date() }],
    },
  },
  { timestamps: true }
);

export const CollectionRequest = registerModel<ICollectionRequest>(
  "CollectionRequest",
  collectionRequestSchema
);
