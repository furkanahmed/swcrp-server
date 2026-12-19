import { Router, type RequestHandler, type Response } from "express";
import mongoose, { Types, type HydratedDocument } from "mongoose";
import { REQUEST_STATUS, ROLES } from "../constants";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { CollectionRequest } from "../models/CollectionRequest";
import { User, type IUser } from "../models/User";
import { escapeRegex, getPagination, getTotalPages } from "../utils/pagination";

const NAME_MAX = 100;
const EMAIL_MAX = 254;
const PHONE_MIN = 6;
const PHONE_MAX = 30;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^[0-9+\-\s()]+$/;

// Actual weights are recorded when an operator collects a request, so these
// statuses mean a request's recorded weight counts toward collected totals.
const COLLECTED_STATUSES = [
  REQUEST_STATUS.COLLECTED,
  REQUEST_STATUS.AWAITING_PAYMENT,
  REQUEST_STATUS.PAID,
  REQUEST_STATUS.COMPLETED,
];

interface OperatorData {
  name?: string;
  email?: string;
  phone?: string;
  active?: boolean;
}

interface OperatorStats {
  assignedRequests: number;
  scheduledRequests: number;
  completedRequests: number;
  totalCollectedWeight: number;
}

interface OperatorRecord {
  _id: Types.ObjectId;
  name: string;
  email: string;
  phone?: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface RawOperatorStats {
  _id: Types.ObjectId;
  assignedRequests: number;
  scheduledRequests: number;
  completedRequests: number;
  totalCollectedWeight: number;
}

function emptyStats(): OperatorStats {
  return {
    assignedRequests: 0,
    scheduledRequests: 0,
    completedRequests: 0,
    totalCollectedWeight: 0,
  };
}

// Aggregates collection request statistics for a set of operators in one query.
async function getStatsByOperator(
  operatorIds: Types.ObjectId[]
): Promise<Map<string, OperatorStats>> {
  if (operatorIds.length === 0) return new Map();

  const rows = await CollectionRequest.aggregate<RawOperatorStats>([
    { $match: { assignedOperator: { $in: operatorIds } } },
    { $addFields: { collectedWeight: { $sum: "$categories.actualWeight" } } },
    {
      $group: {
        _id: "$assignedOperator",
        assignedRequests: { $sum: 1 },
        scheduledRequests: {
          $sum: { $cond: [{ $eq: ["$status", REQUEST_STATUS.SCHEDULED] }, 1, 0] },
        },
        completedRequests: {
          $sum: { $cond: [{ $eq: ["$status", REQUEST_STATUS.COMPLETED] }, 1, 0] },
        },
        totalCollectedWeight: {
          $sum: {
            $cond: [
              { $in: ["$status", COLLECTED_STATUSES] },
              "$collectedWeight",
              0,
            ],
          },
        },
      },
    },
  ]);

  return new Map(
    rows.map((row) => [
      String(row._id),
      {
        assignedRequests: row.assignedRequests,
        scheduledRequests: row.scheduledRequests,
        completedRequests: row.completedRequests,
        totalCollectedWeight:
          Math.round((row.totalCollectedWeight ?? 0) * 100) / 100,
      },
    ])
  );
}

function serializeOperator(user: OperatorRecord, stats: OperatorStats) {
  return {
    _id: String(user._id),
    name: user.name,
    email: user.email,
    phone: user.phone ?? "",
    active: user.active !== false,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    stats,
  };
}

function readBody(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/**
 * Validates operator profile fields on the backend. Every field is optional so
 * the same parser can handle partial updates and active/deactive requests.
 */
function parseOperatorUpdate(body: Record<string, unknown>): {
  data: OperatorData;
  errors: Record<string, string>;
} {
  const data: OperatorData = {};
  const errors: Record<string, string> = {};

  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      errors.name = "Full name is required.";
    } else if (name.length > NAME_MAX) {
      errors.name = `Full name must be ${NAME_MAX} characters or less.`;
    } else {
      data.name = name;
    }
  }

  if (body.email !== undefined) {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email) {
      errors.email = "Email is required.";
    } else if (email.length > EMAIL_MAX) {
      errors.email = `Email must be ${EMAIL_MAX} characters or less.`;
    } else if (!EMAIL_PATTERN.test(email)) {
      errors.email = "Enter a valid email address.";
    } else {
      data.email = email;
    }
  }

  if (body.phone !== undefined) {
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    if (!phone) {
      errors.phone = "Phone number is required.";
    } else if (
      phone.length < PHONE_MIN ||
      phone.length > PHONE_MAX ||
      !PHONE_PATTERN.test(phone)
    ) {
      errors.phone = `Phone number must be ${PHONE_MIN}-${PHONE_MAX} characters using digits, spaces, +, -, or parentheses.`;
    } else {
      data.phone = phone;
    }
  }

  if (body.active !== undefined) {
    if (typeof body.active === "boolean") {
      data.active = body.active;
    } else if (body.active === "true" || body.active === "false") {
      data.active = body.active === "true";
    } else {
      errors.active = "Active status must be true or false.";
    }
  }

  return { data, errors };
}

function sendValidationError(res: Response, errors: Record<string, string>): void {
  res.status(400).json({
    success: false,
    message: "Please fix the highlighted fields.",
    errors,
  });
}

function isDuplicateEmailError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

// Better Auth keeps sessions and credential accounts in the same database.
// Removing/deactivating these records keeps login state in sync with our flag.
async function deleteAuthRecords(
  userId: Types.ObjectId,
  options: { includeAccounts: boolean }
): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) return;

  const userIds = [userId, String(userId)];
  await db.collection("session").deleteMany({ userId: { $in: userIds } });
  if (options.includeAccounts) {
    await db.collection("account").deleteMany({ userId: { $in: userIds } });
  }
}

// ---------- Admin: operator management ----------
// Operator accounts are created through Better Auth's admin plugin endpoint
// (only an admin session has permission). These Express routes manage the
// operator profile, status, assigned requests and deletion.
export const adminOperatorRoutes = Router();

adminOperatorRoutes.use(requireAuth, requireRole(ROLES.ADMIN));

const loadOperator: RequestHandler = async (req, res, next) => {
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid operator id." });
    return;
  }

  const operator = await User.findOne({ _id: id, role: ROLES.OPERATOR });
  if (!operator) {
    res.status(404).json({ success: false, message: "Operator not found." });
    return;
  }

  res.locals.operator = operator;
  next();
};

adminOperatorRoutes.get("/", async (req, res) => {
  const query = req.query as Record<string, unknown>;
  const { page, limit, skip } = getPagination(query);
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const status = typeof query.status === "string" ? query.status.toLowerCase() : "all";
  const sort = typeof query.sort === "string" ? query.sort : "newest";

  const filter: Record<string, unknown> = { role: ROLES.OPERATOR };
  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ name: pattern }, { email: pattern }, { phone: pattern }];
  }
  if (status === "active") {
    filter.active = { $ne: false };
  } else if (status === "inactive") {
    filter.active = false;
  }

  const sortOptions: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    name_asc: { name: 1 },
    name_desc: { name: -1 },
  };
  const sortOption = sortOptions[sort] ?? { createdAt: -1 };

  const [operators, total] = await Promise.all([
    User.find(filter).sort(sortOption).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ]);

  const statsByOperator = await getStatsByOperator(
    operators.map((operator) => operator._id)
  );

  res.json({
    success: true,
    operators: operators.map((operator) =>
      serializeOperator(
        operator,
        statsByOperator.get(String(operator._id)) ?? emptyStats()
      )
    ),
    pagination: { page, limit, total, totalPages: getTotalPages(total, limit) },
  });
});

adminOperatorRoutes.get("/:id/assigned-requests", loadOperator, async (req, res) => {
  const operator = res.locals.operator as HydratedDocument<IUser>;
  const query = req.query as Record<string, unknown>;
  const { page, limit, skip } = getPagination(query, 5);
  const filter = { assignedOperator: operator._id };

  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("customer", "name email")
      .lean(),
    CollectionRequest.countDocuments(filter),
  ]);

  const assignedRequests = requests.map((request) => {
    const customer = request.customer as unknown as {
      name?: string;
      email?: string;
    } | null;

    return {
      _id: String(request._id),
      requestNumber: request.requestNumber,
      status: request.status,
      paymentStatus: request.paymentStatus,
      areaName: request.areaName,
      pickupAddress: request.pickupAddress,
      preferredDate: request.preferredDate,
      scheduledDate: request.scheduledDate ?? null,
      estimatedFee: request.estimatedFee,
      finalFee: request.finalFee ?? null,
      createdAt: request.createdAt,
      customer: customer
        ? { name: customer.name ?? "", email: customer.email ?? "" }
        : null,
    };
  });

  res.json({
    success: true,
    assignedRequests,
    pagination: { page, limit, total, totalPages: getTotalPages(total, limit) },
  });
});

adminOperatorRoutes.get("/:id", loadOperator, async (_req, res) => {
  const operator = res.locals.operator as HydratedDocument<IUser>;
  const statsByOperator = await getStatsByOperator([operator._id]);

  res.json({
    success: true,
    operator: serializeOperator(
      operator,
      statsByOperator.get(String(operator._id)) ?? emptyStats()
    ),
  });
});

adminOperatorRoutes.patch("/:id", loadOperator, async (req, res) => {
  const operator = res.locals.operator as HydratedDocument<IUser>;
  const { data, errors } = parseOperatorUpdate(readBody(req.body));

  if (Object.keys(errors).length > 0) {
    sendValidationError(res, errors);
    return;
  }

  if (Object.keys(data).length === 0) {
    res.status(400).json({ success: false, message: "No changes were provided." });
    return;
  }

  if (data.email !== undefined) {
    const duplicate = await User.exists({
      email: data.email,
      _id: { $ne: operator._id },
    });
    if (duplicate) {
      sendValidationError(res, {
        email: "An account with this email already exists.",
      });
      return;
    }
  }

  if (data.name !== undefined) operator.name = data.name;
  if (data.email !== undefined) operator.email = data.email;
  if (data.phone !== undefined) operator.phone = data.phone;

  if (data.active !== undefined) {
    operator.active = data.active;
    // Better Auth checks `banned` at sign-in, so mirror the active flag there.
    operator.banned = !data.active;
  }

  try {
    await operator.save();
  } catch (error) {
    if (isDuplicateEmailError(error)) {
      sendValidationError(res, {
        email: "An account with this email already exists.",
      });
      return;
    }
    throw error;
  }

  if (data.active === false) {
    // Force existing sessions to end when the account is deactivated.
    await deleteAuthRecords(operator._id, { includeAccounts: false });
  }

  const statsByOperator = await getStatsByOperator([operator._id]);

  res.json({
    success: true,
    message: "Operator updated successfully.",
    operator: serializeOperator(
      operator,
      statsByOperator.get(String(operator._id)) ?? emptyStats()
    ),
  });
});

adminOperatorRoutes.delete("/:id", loadOperator, async (_req, res) => {
  const operator = res.locals.operator as HydratedDocument<IUser>;

  const hasRecords = await CollectionRequest.exists({
    assignedOperator: operator._id,
  });
  if (hasRecords) {
    res.status(409).json({
      success: false,
      message:
        "This operator has assigned collection requests. Deactivate the account instead of deleting.",
    });
    return;
  }

  // Unused account: remove Better Auth sessions, credential account and user.
  await deleteAuthRecords(operator._id, { includeAccounts: true });
  await operator.deleteOne();

  res.json({ success: true, message: "Operator deleted successfully." });
});
