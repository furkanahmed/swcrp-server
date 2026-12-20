import { Router, type RequestHandler, type Response } from "express";
import mongoose, { Types, type HydratedDocument } from "mongoose";
import {
  NOTIFICATION_TYPES,
  PROCESSING_STATUS,
  REQUEST_STATUS,
  ROLES,
  TIME_SLOTS,
  type ProcessingStatus,
} from "../constants";
import { requireAuth, type AuthContext } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { CollectionRequest } from "../models/CollectionRequest";
import { RecyclingCenter } from "../models/RecyclingCenter";
import { RecyclingRecord } from "../models/RecyclingRecord";
import { User, type IUser } from "../models/User";
import { escapeRegex, getPagination, getTotalPages } from "../utils/pagination";
import { notify } from "../utils/notify";
import { ACTUAL_WEIGHT_MAX, calculateFinalFee } from "../utils/finalFee";
import {
  areAllCategoriesProcessed,
  isValidRecyclingStatus,
  RECYCLING_NOTES_MAX,
  roundWeight,
  validateRecyclingWeights,
} from "../utils/recycling";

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

interface OperatorOverviewAggregation {
  summary: Array<{
    totalAssignedRequests: number;
    newAssignedRequests: number;
    scheduledPickups: number;
    collectedRequests: number;
    completedRequests: number;
  }>;
  totalWasteWeight: Array<{ value: number }>;
  categoryDistribution: Array<{ _id: string; totalWeight: number }>;
  monthlyCollectionStats: Array<{
    _id: string;
    collectedRequests: number;
    completedRequests: number;
  }>;
  monthlyWasteWeight: Array<{ _id: string; totalWeight: number }>;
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

// ---------- Operator: assigned request workflow ----------
export const operatorRequestRoutes = Router();

operatorRequestRoutes.use(requireAuth, requireRole(ROLES.OPERATOR));

const COLLECTION_NOTES_MAX = 500;

operatorRequestRoutes.get("/overview", async (_req, res) => {
  const auth = res.locals.auth as AuthContext;
  const now = new Date();
  const startMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1)
  );
  const endMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
  );

  const [overview] = await CollectionRequest.aggregate<OperatorOverviewAggregation>([
    { $match: { assignedOperator: auth.user._id } },
    {
      $facet: {
        summary: [
          {
            $group: {
              _id: null,
              totalAssignedRequests: { $sum: 1 },
              newAssignedRequests: {
                $sum: {
                  $cond: [{ $eq: ["$status", REQUEST_STATUS.APPROVED] }, 1, 0],
                },
              },
              scheduledPickups: {
                $sum: {
                  $cond: [{ $eq: ["$status", REQUEST_STATUS.SCHEDULED] }, 1, 0],
                },
              },
              collectedRequests: {
                $sum: {
                  $cond: [{ $eq: ["$status", REQUEST_STATUS.COLLECTED] }, 1, 0],
                },
              },
              completedRequests: {
                $sum: {
                  $cond: [{ $eq: ["$status", REQUEST_STATUS.COMPLETED] }, 1, 0],
                },
              },
            },
          },
        ],
        totalWasteWeight: [
          { $match: { status: { $in: COLLECTED_STATUSES } } },
          { $unwind: "$categories" },
          { $match: { "categories.actualWeight": { $type: "number" } } },
          {
            $group: {
              _id: null,
              value: { $sum: "$categories.actualWeight" },
            },
          },
        ],
        categoryDistribution: [
          { $match: { status: { $in: COLLECTED_STATUSES } } },
          { $unwind: "$categories" },
          { $match: { "categories.actualWeight": { $type: "number" } } },
          {
            $group: {
              _id: "$categories.name",
              totalWeight: { $sum: "$categories.actualWeight" },
            },
          },
          { $sort: { totalWeight: -1, _id: 1 } },
        ],
        monthlyCollectionStats: [
          {
            $match: {
              status: { $in: COLLECTED_STATUSES },
              collectionDate: { $gte: startMonth, $lt: endMonth },
            },
          },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: "%Y-%m",
                  date: "$collectionDate",
                  timezone: "UTC",
                },
              },
              collectedRequests: { $sum: 1 },
              completedRequests: {
                $sum: {
                  $cond: [{ $eq: ["$status", REQUEST_STATUS.COMPLETED] }, 1, 0],
                },
              },
            },
          },
          { $sort: { _id: 1 } },
        ],
        monthlyWasteWeight: [
          {
            $match: {
              status: { $in: COLLECTED_STATUSES },
              collectionDate: { $gte: startMonth, $lt: endMonth },
            },
          },
          { $unwind: "$categories" },
          { $match: { "categories.actualWeight": { $type: "number" } } },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: "%Y-%m",
                  date: "$collectionDate",
                  timezone: "UTC",
                },
              },
              totalWeight: { $sum: "$categories.actualWeight" },
            },
          },
          { $sort: { _id: 1 } },
        ],
      },
    },
  ]);
  const summary = overview?.summary[0];

  res.json({
    success: true,
    overview: {
      totalAssignedRequests: summary?.totalAssignedRequests ?? 0,
      newAssignedRequests: summary?.newAssignedRequests ?? 0,
      scheduledPickups: summary?.scheduledPickups ?? 0,
      collectedRequests: summary?.collectedRequests ?? 0,
      completedRequests: summary?.completedRequests ?? 0,
      totalCollectedWasteWeight: roundWeight(
        overview?.totalWasteWeight[0]?.value ?? 0
      ),
      categoryDistribution: (overview?.categoryDistribution ?? []).map(
        (item) => ({
          category: item._id,
          totalWeight: roundWeight(item.totalWeight),
        })
      ),
      monthlyCollectionStats: (overview?.monthlyCollectionStats ?? []).map(
        (item) => ({
          month: item._id,
          collectedRequests: item.collectedRequests,
          completedRequests: item.completedRequests,
        })
      ),
      monthlyWasteWeight: (overview?.monthlyWasteWeight ?? []).map((item) => ({
        month: item._id,
        totalWeight: roundWeight(item.totalWeight),
      })),
    },
  });
});

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

function parseDateOnly(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const dateString = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function todayDateString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${padTwo(now.getMonth() + 1)}-${padTwo(now.getDate())}`;
}

function isValidCloudinaryImageUrl(value: string): boolean {
  if (value.length > 500) return false;
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME ?? "";
  if (!cloudName) return false;

  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "res.cloudinary.com" &&
      url.pathname.startsWith(`/${cloudName}/image/upload/`)
    );
  } catch {
    return false;
  }
}

function sendOperatorValidationError(
  res: Response,
  errors: Record<string, string>
): void {
  res.status(400).json({
    success: false,
    message: "Please fix the highlighted fields.",
    errors,
  });
}

interface RecyclingSummaryRequest {
  _id: Types.ObjectId;
  categories: Array<{ category: Types.ObjectId; name: string }>;
}

async function buildRecyclingSummary(request: RecyclingSummaryRequest) {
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

operatorRequestRoutes.get("/", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const query = req.query as Record<string, unknown>;
  const { page, limit, skip } = getPagination(query);
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const status = typeof query.status === "string" ? query.status : "all";
  const sort = typeof query.sort === "string" ? query.sort : "newest";
  const filter: Record<string, unknown> = {
    assignedOperator: auth.user._id,
  };

  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    const customers = await User.find({
      role: ROLES.CUSTOMER,
      name: pattern,
    }).select("_id").lean();
    filter.$or = [
      { requestNumber: pattern },
      { customer: { $in: customers.map((customer) => customer._id) } },
    ];
  }

  if (
    (Object.values(REQUEST_STATUS) as readonly string[]).includes(status)
  ) {
    filter.status = status;
  }

  const sortOption: Record<string, 1 | -1> =
    sort === "oldest" ? { createdAt: 1 } : { createdAt: -1 };

  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .populate("customer", "name email phone")
      .lean(),
    CollectionRequest.countDocuments(filter),
  ]);

  res.json({
    success: true,
    requests: requests.map((request) => {
      const customer = request.customer as unknown as {
        name?: string;
        email?: string;
        phone?: string;
      } | null;
      const hasActualWeight = request.categories.some(
        (item) => item.actualWeight !== undefined && item.actualWeight !== null
      );

      return {
        _id: String(request._id),
        requestNumber: request.requestNumber,
        status: request.status,
        paymentStatus: request.paymentStatus,
        areaName: request.areaName,
        pickupAddress: request.pickupAddress,
        preferredDate: request.preferredDate,
        preferredTimeSlot: request.preferredTimeSlot,
        scheduledDate: request.scheduledDate ?? null,
        scheduledTimeSlot: request.scheduledTimeSlot ?? "",
        estimatedFee: request.estimatedFee,
        finalFee: request.finalFee ?? null,
        createdAt: request.createdAt,
        customer: customer
          ? {
              name: customer.name ?? "",
              email: customer.email ?? "",
              phone: customer.phone ?? "",
            }
          : null,
        totalEstimatedWeight: roundWeight(
          request.categories.reduce((sum, item) => sum + item.estimatedWeight, 0)
        ),
        totalActualWeight: hasActualWeight
          ? roundWeight(
              request.categories.reduce(
                (sum, item) => sum + (item.actualWeight ?? 0),
                0
              )
            )
          : null,
      };
    }),
    pagination: { page, limit, total, totalPages: getTotalPages(total, limit) },
  });
});

operatorRequestRoutes.get("/:id", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid request id." });
    return;
  }

  const request = await CollectionRequest.findOne({
    _id: id,
    assignedOperator: auth.user._id,
  })
    .populate("customer", "name email phone")
    .lean();

  if (!request) {
    res.status(404).json({ success: false, message: "Assigned request not found." });
    return;
  }

  const customer = request.customer as unknown as {
    name?: string;
    email?: string;
    phone?: string;
  } | null;
  const [recycling, recyclingCenters] = await Promise.all([
    buildRecyclingSummary(request),
    RecyclingCenter.find({ active: true }).sort({ name: 1 }).select("name").lean(),
  ]);

  res.json({
    success: true,
    request: {
      _id: String(request._id),
      requestNumber: request.requestNumber,
      status: request.status,
      paymentStatus: request.paymentStatus,
      estimatedFee: request.estimatedFee,
      finalFee: request.finalFee ?? null,
      // Backend-computed preview shown to the Operator before confirming.
      calculatedFinalFee: calculateFinalFee(request.categories),
      areaName: request.areaName,
      pickupAddress: request.pickupAddress,
      preferredDate: request.preferredDate,
      preferredTimeSlot: request.preferredTimeSlot,
      instructions: request.instructions ?? "",
      categories: request.categories.map((item) => ({
        category: String(item.category),
        name: item.name,
        image: item.image ?? "",
        unitPrice: item.unitPrice,
        estimatedWeight: item.estimatedWeight,
        actualWeight: item.actualWeight ?? null,
        description: item.description ?? "",
        wasteImage: item.wasteImage ?? "",
        notes: item.notes ?? "",
      })),
      estimatedTotalWeight: roundWeight(
        request.categories.reduce((sum, item) => sum + item.estimatedWeight, 0)
      ),
      actualTotalWeight: request.categories.some(
        (item) => item.actualWeight !== undefined
      )
        ? roundWeight(
            request.categories.reduce(
              (sum, item) => sum + (item.actualWeight ?? 0),
              0
            )
          )
        : null,
      scheduledDate: request.scheduledDate ?? null,
      scheduledTimeSlot: request.scheduledTimeSlot ?? "",
      collectionDate: request.collectionDate ?? null,
      collectionProofImage: request.collectionProofImage ?? "",
      collectionNotes: request.collectionNotes ?? "",
      statusHistory: request.statusHistory.map((item) => ({
        status: item.status,
        changedAt: item.changedAt,
        note: item.note ?? "",
      })),
      recycling,
      recyclingCenters: recyclingCenters.map((center) => ({
        _id: String(center._id),
        name: center.name,
      })),
      customer: customer
        ? {
            name: customer.name ?? "",
            email: customer.email ?? "",
            phone: customer.phone ?? "",
          }
        : null,
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    },
  });
});

operatorRequestRoutes.patch("/:id/schedule", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid request id." });
    return;
  }

  const body = req.body && typeof req.body === "object"
    ? (req.body as Record<string, unknown>)
    : {};
  const scheduledDate = parseDateOnly(body.scheduledDate);
  const scheduledTimeSlot =
    typeof body.scheduledTimeSlot === "string"
      ? body.scheduledTimeSlot.trim()
      : "";
  const errors: Record<string, string> = {};

  if (!scheduledDate) {
    errors.scheduledDate = "Select a valid confirmed pickup date.";
  } else if (body.scheduledDate !== todayDateString() &&
    scheduledDate.getTime() < Date.parse(`${todayDateString()}T00:00:00.000Z`)) {
    errors.scheduledDate = "Confirmed pickup date cannot be in the past.";
  }
  if (!(TIME_SLOTS as readonly string[]).includes(scheduledTimeSlot)) {
    errors.scheduledTimeSlot = "Select an approved pickup time slot.";
  }
  if (Object.keys(errors).length > 0) {
    sendOperatorValidationError(res, errors);
    return;
  }

  const request = await CollectionRequest.findOneAndUpdate(
    {
      _id: id,
      assignedOperator: auth.user._id,
      status: REQUEST_STATUS.APPROVED,
    },
    {
      $set: {
        status: REQUEST_STATUS.SCHEDULED,
        scheduledDate,
        scheduledTimeSlot,
      },
      $push: {
        statusHistory: {
          status: REQUEST_STATUS.SCHEDULED,
          changedAt: new Date(),
          note: `Pickup scheduled for ${String(body.scheduledDate).trim()} (${scheduledTimeSlot}).`,
        },
      },
    },
    { new: true }
  );

  if (!request) {
    res.status(409).json({
      success: false,
      message: "This request could not be scheduled. It must be APPROVED and assigned to you.",
    });
    return;
  }

  await notify({
    userId: request.customer,
    type: NOTIFICATION_TYPES.SCHEDULED,
    title: "Pickup scheduled",
    message: `Your request ${request.requestNumber} is scheduled for ${String(body.scheduledDate).trim()} at ${scheduledTimeSlot}.`,
    requestId: request._id,
  });

  res.json({
    success: true,
    message: "Pickup scheduled successfully.",
    request: {
      _id: String(request._id),
      requestNumber: request.requestNumber,
      status: request.status,
      scheduledDate: request.scheduledDate,
      scheduledTimeSlot: request.scheduledTimeSlot,
    },
  });
});

operatorRequestRoutes.patch("/:id/collect", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid request id." });
    return;
  }

  const request = await CollectionRequest.findOne({
    _id: id,
    assignedOperator: auth.user._id,
  });
  if (!request) {
    res.status(404).json({ success: false, message: "Assigned request not found." });
    return;
  }
  if (request.status !== REQUEST_STATUS.SCHEDULED) {
    res.status(409).json({
      success: false,
      message: "This request must be SCHEDULED before waste collection is recorded.",
    });
    return;
  }

  const body = req.body && typeof req.body === "object"
    ? (req.body as Record<string, unknown>)
    : {};
  const collectionDate = parseDateOnly(body.collectionDate);
  const errors: Record<string, string> = {};
  if (!collectionDate) {
    errors.collectionDate = "Select a valid collection date.";
  }

  const rawCategories = Array.isArray(body.categories) ? body.categories : null;
  if (!rawCategories) {
    errors.categories = "Actual weights are required for every selected category.";
  }

  const updatedCategories = [...request.categories];
  const seenCategoryIds = new Set<string>();

  if (rawCategories) {
    for (const rawItem of rawCategories) {
      if (!rawItem || typeof rawItem !== "object") {
        errors.categories = "Actual weights are required for every selected category.";
        break;
      }
      const item = rawItem as Record<string, unknown>;
      const categoryId = typeof item.categoryId === "string"
        ? item.categoryId.trim()
        : "";
      if (!mongoose.isValidObjectId(categoryId) || seenCategoryIds.has(categoryId)) {
        errors.categories = "Each selected category must be included once.";
        break;
      }
      seenCategoryIds.add(categoryId);

      const weight = typeof item.actualWeight === "number"
        ? item.actualWeight
        : typeof item.actualWeight === "string" && item.actualWeight.trim()
          ? Number(item.actualWeight)
          : NaN;
      if (!Number.isFinite(weight) || weight <= 0 || weight > ACTUAL_WEIGHT_MAX) {
        errors.categories = `Actual weight must be greater than 0 and ${ACTUAL_WEIGHT_MAX} kg or less for every category.`;
        break;
      }

      const categoryIndex = updatedCategories.findIndex(
        (category) => String(category.category) === categoryId
      );
      if (categoryIndex === -1) {
        errors.categories = "One or more categories do not belong to this request.";
        break;
      }
      const categoryToUpdate = updatedCategories[categoryIndex];
      if (!categoryToUpdate) {
        errors.categories = "One or more categories do not belong to this request.";
        break;
      }
      categoryToUpdate.actualWeight = roundWeight(weight);
    }
  }

  if (
    rawCategories &&
    seenCategoryIds.size !== request.categories.length
  ) {
    errors.categories = "Actual weights are required for every selected category.";
  }

  let collectionNotes: string | undefined;
  if (body.collectionNotes !== undefined && body.collectionNotes !== null) {
    if (typeof body.collectionNotes !== "string") {
      errors.collectionNotes = "Collection notes must be text.";
    } else {
      const trimmedNotes = body.collectionNotes.trim();
      if (trimmedNotes.length > COLLECTION_NOTES_MAX) {
        errors.collectionNotes =
          `Collection notes must be ${COLLECTION_NOTES_MAX} characters or less.`;
      } else if (trimmedNotes) {
        collectionNotes = trimmedNotes;
      }
    }
  }

  let collectionProofImage: string | undefined;
  if (
    body.collectionProofImage !== undefined &&
    body.collectionProofImage !== null &&
    body.collectionProofImage !== ""
  ) {
    if (
      typeof body.collectionProofImage !== "string" ||
      !isValidCloudinaryImageUrl(body.collectionProofImage.trim())
    ) {
      errors.collectionProofImage =
        "Collection proof image must be uploaded through the platform.";
    } else {
      collectionProofImage = body.collectionProofImage.trim();
    }
  }

  if (Object.keys(errors).length > 0) {
    sendOperatorValidationError(res, errors);
    return;
  }

  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: id,
      assignedOperator: auth.user._id,
      status: REQUEST_STATUS.SCHEDULED,
    },
    {
      $set: {
        categories: updatedCategories,
        status: REQUEST_STATUS.COLLECTED,
        collectionDate,
        ...(collectionProofImage ? { collectionProofImage } : {}),
        ...(collectionNotes ? { collectionNotes } : {}),
      },
      $push: {
        statusHistory: {
          status: REQUEST_STATUS.COLLECTED,
          changedAt: new Date(),
          note: "Actual waste weights and collection details were recorded.",
        },
      },
    },
    { new: true }
  );

  if (!updated) {
    res.status(409).json({
      success: false,
      message: "The collection record could not be saved because the request state changed.",
    });
    return;
  }

  // Notify the Customer after the collection record is saved. A notification
  // failure must not roll back an already-recorded collection.
  try {
    await notify({
      userId: updated.customer,
      type: NOTIFICATION_TYPES.COLLECTED,
      title: "Waste collected",
      message: `Waste for request ${updated.requestNumber} was collected. The final collection fee is being prepared.`,
      requestId: updated._id,
    });
  } catch (error) {
    console.error("Collection notification failed:", error);
  }

  res.json({
    success: true,
    message: "Waste collection recorded successfully.",
    request: {
      _id: String(updated._id),
      requestNumber: updated.requestNumber,
      status: updated.status,
      collectionDate: updated.collectionDate,
      actualTotalWeight: roundWeight(
        updated.categories.reduce(
          (sum, item) => sum + (item.actualWeight ?? 0),
          0
        )
      ),
    },
  });
});

operatorRequestRoutes.patch("/:id/confirm-fee", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid request id." });
    return;
  }

  const request = await CollectionRequest.findOne({
    _id: id,
    assignedOperator: auth.user._id,
  });
  if (!request) {
    res.status(404).json({ success: false, message: "Assigned request not found." });
    return;
  }
  if (request.status !== REQUEST_STATUS.COLLECTED) {
    res.status(409).json({
      success: false,
      message:
        "The final fee can only be confirmed after waste collection is recorded.",
    });
    return;
  }

  // The request body is intentionally ignored: the fee is calculated only from
  // the saved actual weights and the unit prices stored on the request.
  const finalFee = calculateFinalFee(request.categories);
  if (finalFee === null) {
    res.status(409).json({
      success: false,
      message:
        "Actual collected quantities are incomplete. Record valid actual weights for every category first.",
    });
    return;
  }

  const changedAt = new Date();
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: id,
      assignedOperator: auth.user._id,
      status: REQUEST_STATUS.COLLECTED,
    },
    {
      $set: {
        status: REQUEST_STATUS.AWAITING_PAYMENT,
        finalFee,
      },
      $push: {
        statusHistory: {
          status: REQUEST_STATUS.AWAITING_PAYMENT,
          changedAt,
          note: `Final collection fee of ${finalFee.toFixed(2)} calculated from the actual collected weights.`,
        },
      },
    },
    { new: true }
  );

  if (!updated) {
    res.status(409).json({
      success: false,
      message: "The final fee could not be confirmed because the request state changed.",
    });
    return;
  }

  await notify({
    userId: updated.customer,
    type: NOTIFICATION_TYPES.AWAITING_PAYMENT,
    title: "Final fee ready",
    message: `The final collection fee for request ${updated.requestNumber} is ${finalFee.toFixed(2)}. You can now complete the payment.`,
    requestId: updated._id,
  });

  res.json({
    success: true,
    message: "Final fee confirmed successfully.",
    request: {
      _id: String(updated._id),
      requestNumber: updated.requestNumber,
      status: updated.status,
      finalFee: updated.finalFee,
    },
  });
});

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

operatorRequestRoutes.patch("/:id/recycling", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid request id." });
    return;
  }

  const request = await CollectionRequest.findOne({
    _id: id,
    assignedOperator: auth.user._id,
  });
  if (!request) {
    res.status(404).json({ success: false, message: "Assigned request not found." });
    return;
  }
  if (request.status !== REQUEST_STATUS.PAID) {
    res.status(409).json({
      success: false,
      message:
        request.status === REQUEST_STATUS.COMPLETED
          ? "This request is already completed."
          : "Recycling can only be recorded after payment is completed.",
    });
    return;
  }

  const body =
    req.body && typeof req.body === "object"
      ? (req.body as Record<string, unknown>)
      : {};
  const errors: Record<string, string> = {};

  const categoryId =
    typeof body.categoryId === "string" ? body.categoryId.trim() : "";
  const category = mongoose.isValidObjectId(categoryId)
    ? request.categories.find((item) => String(item.category) === categoryId)
    : undefined;
  if (!mongoose.isValidObjectId(categoryId)) {
    errors.categoryId = "Select a valid waste category.";
  } else if (!category) {
    errors.categoryId = "Selected category does not belong to this request.";
  }

  let recyclableWeight: number | null = null;
  let nonRecyclableWeight: number | null = null;
  if (category) {
    const weightResult = validateRecyclingWeights({
      actualWeight: category.actualWeight,
      recyclableWeight: body.recyclableWeight,
      nonRecyclableWeight: body.nonRecyclableWeight,
    });
    if (weightResult.error) {
      errors.weights = weightResult.error;
    } else {
      recyclableWeight = weightResult.recyclableWeight;
      nonRecyclableWeight = weightResult.nonRecyclableWeight;
    }
  }

  let recyclingCenter: Types.ObjectId | undefined;
  const rawCenterId = body.recyclingCenterId;
  if (rawCenterId !== undefined && rawCenterId !== null) {
    if (typeof rawCenterId !== "string") {
      errors.recyclingCenterId = "Select a valid recycling center.";
    } else if (rawCenterId.trim()) {
      const centerId = rawCenterId.trim();
      if (!mongoose.isValidObjectId(centerId)) {
        errors.recyclingCenterId = "Select a valid recycling center.";
      } else {
        const center = await RecyclingCenter.findOne({
          _id: centerId,
          active: true,
        })
          .select("_id")
          .lean();
        if (!center) {
          errors.recyclingCenterId = "Select an active recycling center.";
        } else {
          recyclingCenter = center._id;
        }
      }
    }
  }

  let notes: string | undefined;
  if (body.notes !== undefined && body.notes !== null) {
    if (typeof body.notes !== "string") {
      errors.notes = "Processing notes must be text.";
    } else {
      const trimmedNotes = body.notes.trim();
      if (trimmedNotes.length > RECYCLING_NOTES_MAX) {
        errors.notes = `Processing notes must be ${RECYCLING_NOTES_MAX} characters or less.`;
      } else if (trimmedNotes) {
        notes = trimmedNotes;
      }
    }
  }

  let processingStatus: ProcessingStatus = PROCESSING_STATUS.PENDING;
  if (body.processingStatus !== undefined && body.processingStatus !== null) {
    if (!isValidRecyclingStatus(body.processingStatus)) {
      errors.processingStatus = "Processing status must be PENDING or PROCESSED.";
    } else {
      processingStatus = body.processingStatus;
    }
  }

  if (Object.keys(errors).length > 0) {
    sendOperatorValidationError(res, errors);
    return;
  }

  // Actual collected weight always comes from the saved request, never the client.
  const actualWeight = roundWeight(category!.actualWeight as number);
  const recyclable = recyclableWeight as number;
  const nonRecyclable = nonRecyclableWeight as number;
  const categoryObjectId = category!.category;

  let record = await RecyclingRecord.findOne({
    request: request._id,
    category: categoryObjectId,
  });
  if (!record) {
    record = new RecyclingRecord({
      request: request._id,
      operator: auth.user._id,
      category: categoryObjectId,
      actualWeight,
      recyclableWeight: recyclable,
      nonRecyclableWeight: nonRecyclable,
      processingStatus,
    });
  } else {
    record.operator = auth.user._id;
    record.actualWeight = actualWeight;
    record.recyclableWeight = recyclable;
    record.nonRecyclableWeight = nonRecyclable;
    record.processingStatus = processingStatus;
  }
  if (recyclingCenter) record.recyclingCenter = recyclingCenter;
  else record.set("recyclingCenter", undefined);
  if (notes !== undefined) record.notes = notes;
  else record.set("notes", undefined);

  try {
    await record.save();
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      res.status(409).json({
        success: false,
        message: "This recycling record could not be saved. Please try again.",
      });
      return;
    }
    throw error;
  }

  const summary = await buildRecyclingSummary(request);
  const savedRecord =
    summary.records.find((item) => item.category === String(categoryObjectId)) ??
    null;

  res.json({
    success: true,
    message: "Recycling information saved.",
    record: savedRecord,
    recycling: summary,
  });
});

operatorRequestRoutes.patch("/:id/complete", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid request id." });
    return;
  }

  const request = await CollectionRequest.findOne({
    _id: id,
    assignedOperator: auth.user._id,
  });
  if (!request) {
    res.status(404).json({ success: false, message: "Assigned request not found." });
    return;
  }
  if (request.status !== REQUEST_STATUS.PAID) {
    res.status(409).json({
      success: false,
      message:
        request.status === REQUEST_STATUS.COMPLETED
          ? "This request is already completed."
          : "The request must be PAID before recycling can be completed.",
    });
    return;
  }

  const records = await RecyclingRecord.find({ request: request._id })
    .select("category actualWeight recyclableWeight nonRecyclableWeight processingStatus")
    .lean();
  if (!areAllCategoriesProcessed(request.categories, records)) {
    res.status(409).json({
      success: false,
      message:
        "Mark every waste category as PROCESSED before completing the request.",
    });
    return;
  }

  const changedAt = new Date();
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: id,
      assignedOperator: auth.user._id,
      status: REQUEST_STATUS.PAID,
    },
    {
      $set: { status: REQUEST_STATUS.COMPLETED },
      $push: {
        statusHistory: {
          status: REQUEST_STATUS.COMPLETED,
          changedAt,
          note: "Waste sorting and recycling completed.",
        },
      },
    },
    { new: true }
  );

  if (!updated) {
    res.status(409).json({
      success: false,
      message: "The request could not be completed because its state changed.",
    });
    return;
  }

  // Notification failure must not roll back a completed request.
  try {
    await notify({
      userId: updated.customer,
      type: NOTIFICATION_TYPES.RECYCLING_COMPLETED,
      title: "Recycling completed",
      message: `Request ${updated.requestNumber} is completed. The recycling information is now available.`,
      requestId: updated._id,
    });
  } catch (error) {
    console.error("Recycling completion notification failed:", error);
  }

  res.json({
    success: true,
    message: "Request completed successfully.",
    request: {
      _id: String(updated._id),
      requestNumber: updated.requestNumber,
      status: updated.status,
    },
  });
});

// ---------- Operator: recycling queue ----------
export const operatorRecyclingRoutes = Router();

operatorRecyclingRoutes.use(requireAuth, requireRole(ROLES.OPERATOR));

operatorRecyclingRoutes.get("/", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const query = req.query as Record<string, unknown>;
  const { page, limit, skip } = getPagination(query);
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const status = typeof query.status === "string" ? query.status.trim() : "all";
  const sort = typeof query.sort === "string" ? query.sort : "newest";

  if (
    status !== "all" &&
    status !== REQUEST_STATUS.PAID &&
    status !== REQUEST_STATUS.COMPLETED
  ) {
    res.status(400).json({
      success: false,
      message: "Select a valid recycling request status.",
    });
    return;
  }

  const filter: Record<string, unknown> = {
    assignedOperator: auth.user._id,
    status: {
      $in:
        status === "all"
          ? [REQUEST_STATUS.PAID, REQUEST_STATUS.COMPLETED]
          : [status],
    },
  };

  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    const customers = await User.find({
      role: ROLES.CUSTOMER,
      name: pattern,
    })
      .select("_id")
      .lean();
    filter.$or = [
      { requestNumber: pattern },
      { customer: { $in: customers.map((customer) => customer._id) } },
    ];
  }

  const sortOption: Record<string, 1 | -1> =
    sort === "oldest" ? { createdAt: 1 } : { createdAt: -1 };

  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .populate("customer", "name email phone")
      .lean(),
    CollectionRequest.countDocuments(filter),
  ]);

  const requestIds = requests.map((request) => request._id);
  const records =
    requestIds.length > 0
      ? await RecyclingRecord.find({ request: { $in: requestIds } })
          .select("request category processingStatus")
          .lean()
      : [];
  const processedByRequest = new Map<string, number>();
  for (const record of records) {
    if (record.processingStatus !== PROCESSING_STATUS.PROCESSED) continue;
    const key = String(record.request);
    processedByRequest.set(key, (processedByRequest.get(key) ?? 0) + 1);
  }

  res.json({
    success: true,
    requests: requests.map((request) => {
      const customer = request.customer as unknown as {
        name?: string;
        email?: string;
        phone?: string;
      } | null;
      const hasActualWeight = request.categories.some(
        (item) => item.actualWeight !== undefined && item.actualWeight !== null
      );

      return {
        _id: String(request._id),
        requestNumber: request.requestNumber,
        status: request.status,
        paymentStatus: request.paymentStatus,
        areaName: request.areaName,
        pickupAddress: request.pickupAddress,
        preferredDate: request.preferredDate,
        scheduledDate: request.scheduledDate ?? null,
        collectionDate: request.collectionDate ?? null,
        finalFee: request.finalFee ?? null,
        createdAt: request.createdAt,
        customer: customer
          ? {
              name: customer.name ?? "",
              email: customer.email ?? "",
              phone: customer.phone ?? "",
            }
          : null,
        totalActualWeight: hasActualWeight
          ? roundWeight(
              request.categories.reduce(
                (sum, item) => sum + (item.actualWeight ?? 0),
                0
              )
            )
          : null,
        processedCategories: processedByRequest.get(String(request._id)) ?? 0,
        totalCategories: request.categories.length,
      };
    }),
    pagination: { page, limit, total, totalPages: getTotalPages(total, limit) },
  });
});
