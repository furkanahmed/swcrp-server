import { Schema, Types } from "mongoose";
import { PAYMENT_STATUS, PAYMENT_STATUS_VALUES, type PaymentStatus } from "../constants";
import { registerModel } from "./register";

export interface IPayment {
  request: Types.ObjectId;
  customer: Types.ObjectId;
  // Stripe session id is unique so one session can never be processed twice.
  sessionId: string;
  transactionId?: string;
  amount: number;
  method: string;
  status: PaymentStatus;
  failureReason?: string;
  paidAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    request: { type: Schema.Types.ObjectId, ref: "CollectionRequest", required: true },
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    sessionId: { type: String, required: true, unique: true },
    transactionId: { type: String },
    amount: { type: Number, required: true, min: 0 },
    method: { type: String, default: "stripe" },
    status: { type: String, enum: PAYMENT_STATUS_VALUES, default: PAYMENT_STATUS.PENDING },
    failureReason: { type: String },
    paidAt: { type: Date },
  },
  { timestamps: true }
);

// Only one PAID payment is allowed per collection request.
paymentSchema.index(
  { request: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: PAYMENT_STATUS.PAID } }
);

export const Payment = registerModel<IPayment>("Payment", paymentSchema);
