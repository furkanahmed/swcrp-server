import { Router } from "express";
import mongoose, { type Types } from "mongoose";
import { requireAuth, type AuthContext } from "../middleware/auth";
import { Notification } from "../models/Notification";
import { getPagination, getTotalPages } from "../utils/pagination";

interface NotificationRecord {
  _id: Types.ObjectId;
  type: string;
  title: string;
  message: string;
  request?: Types.ObjectId | null;
  isRead?: boolean;
  createdAt: Date;
}

function serializeNotification(notification: NotificationRecord) {
  return {
    _id: String(notification._id),
    type: notification.type,
    title: notification.title,
    message: notification.message,
    request: notification.request ? String(notification.request) : null,
    isRead: notification.isRead === true,
    createdAt: notification.createdAt,
  };
}

// Every logged-in role can fetch only their own notifications (normal API
// fetch; no WebSocket). Bell UI and mark-as-read actions arrive in T-23.
export const notificationRoutes = Router();

notificationRoutes.use(requireAuth);

notificationRoutes.get("/", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const { page, limit, skip } = getPagination(
    req.query as Record<string, unknown>,
    10
  );
  const filter = { user: auth.user._id };

  const [notifications, total, unreadCount] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ user: auth.user._id, isRead: false }),
  ]);

  res.json({
    success: true,
    notifications: notifications.map(serializeNotification),
    unreadCount,
    pagination: {
      page,
      limit,
      total,
      totalPages: getTotalPages(total, limit),
    },
  });
});

notificationRoutes.patch("/:id/read", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid notification id." });
    return;
  }

  // Ownership is part of the filter, so another user's notification is never
  // returned or marked as read.
  const notification = await Notification.findOneAndUpdate(
    { _id: id, user: auth.user._id },
    { $set: { isRead: true } },
    { new: true }
  );

  if (!notification) {
    res.status(404).json({ success: false, message: "Notification not found." });
    return;
  }

  res.json({
    success: true,
    message: "Notification marked as read.",
    notification: serializeNotification(notification),
  });
});
