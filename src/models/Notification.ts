import { Schema, Types } from "mongoose";
import {
  NOTIFICATION_TYPE_VALUES,
  NOTIFICATION_TYPES,
  type NotificationType,
} from "../constants";
import { registerModel } from "./register";

export interface INotification {
  user: Types.ObjectId;
  title: string;
  message: string;
  type: NotificationType;
  request?: Types.ObjectId;
  isRead: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    type: { type: String, enum: NOTIFICATION_TYPE_VALUES, default: NOTIFICATION_TYPES.NEW_REQUEST },
    request: { type: Schema.Types.ObjectId, ref: "CollectionRequest" },
    isRead: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const Notification = registerModel<INotification>("Notification", notificationSchema);
