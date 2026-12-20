// All shared status/role values live here so every later task uses the same names.

export const ROLES = {
  CUSTOMER: "customer",
  OPERATOR: "operator",
  ADMIN: "admin",
} as const;

export const ROLE_VALUES = Object.values(ROLES);

export const REQUEST_STATUS = {
  REQUESTED: "REQUESTED",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
  SCHEDULED: "SCHEDULED",
  COLLECTED: "COLLECTED",
  AWAITING_PAYMENT: "AWAITING_PAYMENT",
  PAID: "PAID",
  COMPLETED: "COMPLETED",
  CANCELLED: "CANCELLED",
} as const;

export const REQUEST_STATUS_VALUES = Object.values(REQUEST_STATUS);

export const PAYMENT_STATUS = {
  UNPAID: "UNPAID",
  PENDING: "PENDING",
  PAID: "PAID",
  FAILED: "FAILED",
} as const;

export const PAYMENT_STATUS_VALUES = Object.values(PAYMENT_STATUS);

export const PROCESSING_STATUS = {
  PENDING: "PENDING",
  PROCESSED: "PROCESSED",
} as const;

export const PROCESSING_STATUS_VALUES = Object.values(PROCESSING_STATUS);

export const NORMAL_WORKFLOW = [
  REQUEST_STATUS.REQUESTED,
  REQUEST_STATUS.APPROVED,
  REQUEST_STATUS.SCHEDULED,
  REQUEST_STATUS.COLLECTED,
  REQUEST_STATUS.AWAITING_PAYMENT,
  REQUEST_STATUS.PAID,
  REQUEST_STATUS.COMPLETED,
] as const;

export const CANCELLABLE_STATUSES = [
  REQUEST_STATUS.REQUESTED,
  REQUEST_STATUS.APPROVED,
  REQUEST_STATUS.SCHEDULED,
] as const;

export const TIME_SLOTS = ["08-10", "10-12", "12-14", "14-16", "16-18"] as const;

export const NOTIFICATION_TYPES = {
  NEW_REQUEST: "NEW_REQUEST",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
  SCHEDULED: "SCHEDULED",
  COLLECTED: "COLLECTED",
  AWAITING_PAYMENT: "AWAITING_PAYMENT",
  PAYMENT_COMPLETED: "PAYMENT_COMPLETED",
  RECYCLING_COMPLETED: "RECYCLING_COMPLETED",
  CANCELLED: "CANCELLED",
} as const;

export const NOTIFICATION_TYPE_VALUES = Object.values(NOTIFICATION_TYPES);

export type Role = (typeof ROLE_VALUES)[number];
export type RequestStatus = (typeof REQUEST_STATUS_VALUES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUS_VALUES)[number];
export type ProcessingStatus = (typeof PROCESSING_STATUS_VALUES)[number];
export type NotificationType = (typeof NOTIFICATION_TYPE_VALUES)[number];
