import mongoose, { type Types } from "mongoose";
import {
  NOTIFICATION_TYPE_VALUES,
  type NotificationType,
} from "../constants";
import { Notification } from "../models/Notification";
import { User } from "../models/User";

export interface NotifyInput {
  userId: string | Types.ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  requestId?: string | Types.ObjectId | null;
}

/**
 * Single entry point for creating in-app notifications. Later tasks call this
 * helper after successful request, payment and recycling actions so every
 * notification is stored in MongoDB against the correct user.
 */
export async function notify(input: NotifyInput) {
  const userId = String(input.userId ?? "").trim();
  if (!mongoose.isValidObjectId(userId)) {
    throw new Error("A valid recipient user id is required.");
  }

  const recipientExists = await User.exists({ _id: userId });
  if (!recipientExists) {
    throw new Error("Notification recipient was not found.");
  }

  if (
    !(NOTIFICATION_TYPE_VALUES as readonly string[]).includes(input.type)
  ) {
    throw new Error("A valid notification type is required.");
  }

  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    throw new Error("Notification title is required.");
  }

  const message = typeof input.message === "string" ? input.message.trim() : "";
  if (!message) {
    throw new Error("Notification message is required.");
  }

  let requestId: Types.ObjectId | undefined;
  if (input.requestId !== undefined && input.requestId !== null) {
    const rawRequestId = String(input.requestId).trim();
    if (!mongoose.isValidObjectId(rawRequestId)) {
      throw new Error("Notification request id is invalid.");
    }
    requestId = new mongoose.Types.ObjectId(rawRequestId);
  }

  return Notification.create({
    user: new mongoose.Types.ObjectId(userId),
    type: input.type,
    title,
    message,
    ...(requestId ? { request: requestId } : {}),
    isRead: false,
  });
}
