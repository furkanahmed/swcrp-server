import { Router, type RequestHandler, type Response } from "express";
import mongoose, { type HydratedDocument } from "mongoose";
import {
  CANCELLABLE_STATUSES,
  NOTIFICATION_TYPES,
  PAYMENT_STATUS,
  PROCESSING_STATUS,
  REQUEST_STATUS,
  REQUEST_STATUS_VALUES,
  ROLES,
  TIME_SLOTS,
  type RequestStatus,
} from "../constants";
import { requireAuth, type AuthContext } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { Area } from "../models/Area";
import { Category } from "../models/Category";
import {
  CollectionRequest,
  type ICollectionRequest,
  type IRequestCategory,
} from "../models/CollectionRequest";
import { RecyclingRecord } from "../models/RecyclingRecord";
import "../models/RecyclingCenter";
import { User } from "../models/User";
import { generateRequestNumber } from "../utils/generateRequestNumber";
import { notify } from "../utils/notify";
import { escapeRegex, getPagination, getTotalPages } from "../utils/pagination";

const PICKUP_ADDRESS_MAX = 300;
const CATEGORY_DESCRIPTION_MAX = 500;
const INSTRUCTIONS_MAX = 500;
const MAX_CATEGORIES = 50;
const ESTIMATED_WEIGHT_MAX = 10000;
const REQUEST_NUMBER_ATTEMPTS = 3;

interface RequestCategoryInput {
  categoryId: string;
  estimatedWeight: number;
  description?: string;
  wasteImage?: string;
}

interface RequestInput {
  categories: RequestCategoryInput[];
  areaId: string;
  pickupAddress: string;
  preferredDate: string;
  preferredDateValue: Date;
  preferredTimeSlot: string;
  instructions?: string;
}

interface ParsedRequestInput {
  data: RequestInput | null;
  errors: Record<string, string>;
}

function sendValidationError(res: Response, errors: Record<string, string>): void {
  res.status(400).json({
    success: false,
    message: "Please fix the highlighted fields.",
    errors,
  });
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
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

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

function roundWeight(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

function todayDateString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${padTwo(now.getMonth() + 1)}-${padTwo(now.getDate())}`;
}

// Date-only pickup dates are stored at UTC midnight and compared as YYYY-MM-DD
// strings, so the calendar date does not shift because of a timezone offset.
function parsePickupDate(value: unknown): { dateString: string; date: Date } | null {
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

  return { dateString, date };
}

function parseRequestInput(body: Record<string, unknown>): ParsedRequestInput {
  const errors: Record<string, string> = {};
  const categories: RequestCategoryInput[] = [];

  if (!Array.isArray(body.categories) || body.categories.length === 0) {
    errors.categories = "Select at least one waste category.";
  } else if (body.categories.length > MAX_CATEGORIES) {
    errors.categories = `A request can include at most ${MAX_CATEGORIES} waste categories.`;
  } else {
    const seenCategoryIds = new Set<string>();

    for (const rawItem of body.categories) {
      if (!rawItem || typeof rawItem !== "object") {
        errors.categories = "One or more selected categories are invalid.";
        break;
      }

      const item = rawItem as Record<string, unknown>;
      const categoryId = typeof item.categoryId === "string" ? item.categoryId.trim() : "";
      if (!mongoose.isValidObjectId(categoryId)) {
        errors.categories = "One or more selected categories are invalid.";
        break;
      }

      if (seenCategoryIds.has(categoryId)) {
        errors.categories = "Each waste category can only be selected once.";
        break;
      }
      seenCategoryIds.add(categoryId);

      const estimatedWeight = parseFiniteNumber(item.estimatedWeight);
      if (estimatedWeight === null || estimatedWeight <= 0) {
        errors.categories = "Estimated weight must be greater than 0 kg for every selected category.";
        break;
      }
      if (estimatedWeight > ESTIMATED_WEIGHT_MAX) {
        errors.categories = `Estimated weight must be ${ESTIMATED_WEIGHT_MAX} kg or less for every selected category.`;
        break;
      }

      let description: string | undefined;
      if (item.description !== undefined && item.description !== null) {
        if (typeof item.description !== "string") {
          errors.categories = "Category description must be text.";
          break;
        }
        const trimmedDescription = item.description.trim();
        if (trimmedDescription.length > CATEGORY_DESCRIPTION_MAX) {
          errors.categories = `Category description must be ${CATEGORY_DESCRIPTION_MAX} characters or less.`;
          break;
        }
        if (trimmedDescription) description = trimmedDescription;
      }

      let wasteImage: string | undefined;
      if (item.wasteImage !== undefined && item.wasteImage !== null && item.wasteImage !== "") {
        if (typeof item.wasteImage !== "string") {
          errors.categories = "Waste image must be uploaded through the platform.";
          break;
        }
        const trimmedImage = item.wasteImage.trim();
        if (!trimmedImage) {
          wasteImage = undefined;
        } else if (!isValidCloudinaryImageUrl(trimmedImage)) {
          errors.categories = "Waste image must be uploaded through the platform.";
          break;
        } else {
          wasteImage = trimmedImage;
        }
      }

      categories.push({
        categoryId,
        estimatedWeight,
        ...(description ? { description } : {}),
        ...(wasteImage ? { wasteImage } : {}),
      });
    }
  }

  const rawAreaId = typeof body.areaId === "string" ? body.areaId.trim() : "";
  const areaId = mongoose.isValidObjectId(rawAreaId) ? rawAreaId : "";
  if (!areaId) {
    errors.areaId = "Select an active service area.";
  }

  const pickupAddress =
    typeof body.pickupAddress === "string" ? body.pickupAddress.trim() : "";
  if (!pickupAddress) {
    errors.pickupAddress = "Pickup address is required.";
  } else if (pickupAddress.length > PICKUP_ADDRESS_MAX) {
    errors.pickupAddress = `Pickup address must be ${PICKUP_ADDRESS_MAX} characters or less.`;
  }

  const parsedDate = parsePickupDate(body.preferredDate);
  if (!parsedDate) {
    errors.preferredDate = "Choose a valid preferred pickup date.";
  } else if (parsedDate.dateString < todayDateString()) {
    errors.preferredDate = "Preferred pickup date cannot be in the past.";
  }

  const preferredTimeSlot =
    typeof body.preferredTimeSlot === "string" ? body.preferredTimeSlot.trim() : "";
  if (!(TIME_SLOTS as readonly string[]).includes(preferredTimeSlot)) {
    errors.preferredTimeSlot = "Select a valid preferred time slot.";
  }

  let instructions: string | undefined;
  if (body.instructions !== undefined && body.instructions !== null) {
    if (typeof body.instructions !== "string") {
      errors.instructions = "Additional instructions must be text.";
    } else {
      const trimmedInstructions = body.instructions.trim();
      if (trimmedInstructions.length > INSTRUCTIONS_MAX) {
        errors.instructions = `Additional instructions must be ${INSTRUCTIONS_MAX} characters or less.`;
      } else if (trimmedInstructions) {
        instructions = trimmedInstructions;
      }
    }
  }

  if (Object.keys(errors).length > 0 || !parsedDate) {
    return { data: null, errors };
  }

  return {
    data: {
      categories,
      areaId,
      pickupAddress,
      preferredDate: parsedDate.dateString,
      preferredDateValue: parsedDate.date,
      preferredTimeSlot,
      ...(instructions ? { instructions } : {}),
    },
    errors,
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function serializeRequest(request: HydratedDocument<ICollectionRequest>) {
  return {
    _id: String(request._id),
    requestNumber: request.requestNumber,
    status: request.status,
    paymentStatus: request.paymentStatus,
    estimatedFee: request.estimatedFee,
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
      description: item.description ?? "",
      wasteImage: item.wasteImage ?? "",
    })),
    createdAt: request.createdAt,
  };
}

export const requestRoutes = Router();

// Every customer request endpoint needs an authenticated, active customer.
requestRoutes.use(requireAuth, requireRole(ROLES.CUSTOMER));

const loadOwnedRequest: RequestHandler = async (req, res, next) => {
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid request id." });
    return;
  }

  const auth = res.locals.auth as AuthContext;
  // Filtering by customer makes another customer's request indistinguishable
  // from a missing request (404) and enforces ownership on every detail/cancel.
  const request = await CollectionRequest.findOne({
    _id: id,
    customer: auth.user._id,
  });
  if (!request) {
    res.status(404).json({ success: false, message: "Request not found." });
    return;
  }

  res.locals.request = request;
  next();
};

requestRoutes.get("/", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const query = req.query as Record<string, unknown>;
  const { page, limit, skip } = getPagination(query);
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const rawStatus = typeof query.status === "string" ? query.status.trim() : "all";
  const status = rawStatus || "all";
  const sort = typeof query.sort === "string" ? query.sort : "newest";

  if (status !== "all" && !REQUEST_STATUS_VALUES.includes(status as RequestStatus)) {
    res.status(400).json({ success: false, message: "Select a valid request status." });
    return;
  }

  const filter: Record<string, unknown> = { customer: auth.user._id };
  if (search) filter.requestNumber = new RegExp(escapeRegex(search), "i");
  if (status !== "all") filter.status = status;

  const sortOptions: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
  };
  const sortOption = sortOptions[sort] ?? { createdAt: -1 };

  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter).sort(sortOption).skip(skip).limit(limit).lean(),
    CollectionRequest.countDocuments(filter),
  ]);

  res.json({
    success: true,
    requests: requests.map((request) => {
      const hasActualWeight = request.categories.some(
        (item) => item.actualWeight !== undefined && item.actualWeight !== null
      );

      return {
        _id: String(request._id),
        requestNumber: request.requestNumber,
        status: request.status,
        paymentStatus: request.paymentStatus,
        areaName: request.areaName,
        preferredDate: request.preferredDate,
        preferredTimeSlot: request.preferredTimeSlot,
        scheduledDate: request.scheduledDate ?? null,
        scheduledTimeSlot: request.scheduledTimeSlot ?? "",
        estimatedFee: request.estimatedFee,
        finalFee: request.finalFee ?? null,
        categories: request.categories.map((item) => ({
          category: String(item.category),
          name: item.name,
        })),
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
        createdAt: request.createdAt,
      };
    }),
    pagination: { page, limit, total, totalPages: getTotalPages(total, limit) },
  });
});

requestRoutes.get("/:id", loadOwnedRequest, async (_req, res) => {
  const request = res.locals.request as HydratedDocument<ICollectionRequest>;

  const [operator, recyclingRecords] = await Promise.all([
    request.assignedOperator
      ? User.findById(request.assignedOperator).select("name email phone").lean()
      : Promise.resolve(null),
    RecyclingRecord.find({ request: request._id })
      .populate("recyclingCenter", "name")
      .sort({ createdAt: 1 })
      .lean(),
  ]);

  const categoryNameById = new Map(
    request.categories.map((item) => [String(item.category), item.name])
  );
  const records = recyclingRecords.map((record) => {
    const center = record.recyclingCenter as unknown as { name?: string } | null;
    return {
      _id: String(record._id),
      category: String(record.category),
      categoryName: categoryNameById.get(String(record.category)) ?? "Unknown category",
      actualWeight: record.actualWeight,
      recyclableWeight: record.recyclableWeight,
      nonRecyclableWeight: record.nonRecyclableWeight,
      recyclingCenter: center?.name ?? "",
      notes: record.notes ?? "",
      processingStatus: record.processingStatus,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  });

  const hasActualWeight = request.categories.some(
    (item) => item.actualWeight !== undefined && item.actualWeight !== null
  );

  res.json({
    success: true,
    request: {
      _id: String(request._id),
      requestNumber: request.requestNumber,
      status: request.status,
      paymentStatus: request.paymentStatus,
      estimatedFee: request.estimatedFee,
      finalFee: request.finalFee ?? null,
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
      actualTotalWeight: hasActualWeight
        ? roundWeight(
            request.categories.reduce(
              (sum, item) => sum + (item.actualWeight ?? 0),
              0
            )
          )
        : null,
      assignedOperator: operator
        ? {
            _id: String(operator._id),
            name: operator.name,
            email: operator.email,
            phone: operator.phone ?? "",
          }
        : null,
      scheduledDate: request.scheduledDate ?? null,
      scheduledTimeSlot: request.scheduledTimeSlot ?? "",
      collectionDate: request.collectionDate ?? null,
      collectionProofImage: request.collectionProofImage ?? "",
      collectionNotes: request.collectionNotes ?? "",
      rejectionReason: request.rejectionReason ?? "",
      cancelledAt: request.cancelledAt ?? null,
      statusHistory: request.statusHistory.map((entry) => ({
        status: entry.status,
        changedAt: entry.changedAt,
        note: entry.note ?? "",
      })),
      recycling: {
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
      },
      createdAt: request.createdAt,
      updatedAt: request.updatedAt,
    },
  });
});

requestRoutes.patch("/:id/cancel", loadOwnedRequest, async (_req, res) => {
  const request = res.locals.request as HydratedDocument<ICollectionRequest>;
  const cancelledAt = new Date();

  // The status condition is part of the update so two concurrent requests (or
  // a cancellation racing with the operator) can never bypass the rules.
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: request._id,
      customer: request.customer,
      status: { $in: CANCELLABLE_STATUSES },
    },
    {
      $set: { status: REQUEST_STATUS.CANCELLED, cancelledAt },
      $push: {
        statusHistory: {
          status: REQUEST_STATUS.CANCELLED,
          changedAt: cancelledAt,
          note: "Cancelled by customer",
        },
      },
    },
    { new: true, runValidators: true }
  );

  if (!updated) {
    const message =
      request.status === REQUEST_STATUS.CANCELLED
        ? "This request is already cancelled."
        : request.status === REQUEST_STATUS.REJECTED
          ? "A rejected request cannot be cancelled."
          : "This request can no longer be cancelled because collection has already started.";
    res.status(409).json({ success: false, message });
    return;
  }

  res.json({
    success: true,
    message: `Request ${updated.requestNumber} cancelled successfully.`,
    request: {
      _id: String(updated._id),
      requestNumber: updated.requestNumber,
      status: updated.status,
      paymentStatus: updated.paymentStatus,
      cancelledAt: updated.cancelledAt ?? cancelledAt,
    },
  });
});

requestRoutes.post("/", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const body =
    req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const { data, errors } = parseRequestInput(body);

  if (!data) {
    sendValidationError(res, errors);
    return;
  }

  const categoryIds = data.categories.map((item) => item.categoryId);
  const [categoryDocs, area] = await Promise.all([
    Category.find({ _id: { $in: categoryIds }, active: true }).lean(),
    Area.findOne({ _id: data.areaId, active: true }).lean(),
  ]);

  const categoriesById = new Map(categoryDocs.map((category) => [String(category._id), category]));
  if (data.categories.some((item) => !categoriesById.has(item.categoryId))) {
    errors.categories = "One or more selected categories are unavailable or inactive.";
  }
  if (!area) {
    errors.areaId = "Select an active service area.";
  }

  if (Object.keys(errors).length > 0 || !area) {
    sendValidationError(res, errors);
    return;
  }

  const requestCategories: IRequestCategory[] = [];
  let estimatedFee = 0;

  for (const item of data.categories) {
    const category = categoriesById.get(item.categoryId);
    if (!category) continue;

    requestCategories.push({
      category: category._id,
      name: category.name,
      image: category.image,
      unitPrice: category.pricePerKg,
      estimatedWeight: item.estimatedWeight,
      ...(item.description ? { description: item.description } : {}),
      ...(item.wasteImage ? { wasteImage: item.wasteImage } : {}),
    });
    estimatedFee += item.estimatedWeight * category.pricePerKg;
  }

  // The backend always calculates the estimate from current admin pricing.
  const roundedEstimatedFee = Math.round((estimatedFee + Number.EPSILON) * 100) / 100;
  if (!Number.isFinite(roundedEstimatedFee)) {
    sendValidationError(res, {
      categories: "Estimated fee could not be calculated from the current category pricing.",
    });
    return;
  }

  let request: HydratedDocument<ICollectionRequest> | null = null;
  for (let attempt = 0; attempt < REQUEST_NUMBER_ATTEMPTS && !request; attempt++) {
    try {
      request = await CollectionRequest.create({
        requestNumber: generateRequestNumber(),
        customer: auth.user._id,
        categories: requestCategories,
        area: area._id,
        areaName: area.name,
        pickupAddress: data.pickupAddress,
        preferredDate: data.preferredDateValue,
        preferredTimeSlot: data.preferredTimeSlot,
        ...(data.instructions ? { instructions: data.instructions } : {}),
        // Customer-controlled input above can never set workflow fields.
        status: REQUEST_STATUS.REQUESTED,
        paymentStatus: PAYMENT_STATUS.UNPAID,
        estimatedFee: roundedEstimatedFee,
        statusHistory: [{ status: REQUEST_STATUS.REQUESTED, changedAt: new Date() }],
      });
    } catch (error) {
      if (isDuplicateKeyError(error) && attempt < REQUEST_NUMBER_ATTEMPTS - 1) {
        continue;
      }
      throw error;
    }
  }

  if (!request) {
    res.status(500).json({
      success: false,
      message: "Could not generate a unique request number. Please try again.",
    });
    return;
  }

  // Wire the "new collection request" event now that requests exist. A
  // notification failure must not hide an already-created customer request.
  try {
    const admins = await User.find({ role: ROLES.ADMIN, active: true })
      .select("_id")
      .lean();
    const results = await Promise.allSettled(
      admins.map((admin) =>
        notify({
          userId: admin._id,
          type: NOTIFICATION_TYPES.NEW_REQUEST,
          title: "New collection request",
          message: `Request ${request.requestNumber} was submitted by ${auth.user.name} and is waiting for review.`,
          requestId: request._id,
        })
      )
    );
    for (const result of results) {
      if (result.status === "rejected") {
        console.error("New request notification failed:", result.reason);
      }
    }
  } catch (error) {
    console.error("New request notification lookup failed:", error);
  }

  res.status(201).json({
    success: true,
    message: `Collection request ${request.requestNumber} submitted successfully.`,
    request: serializeRequest(request),
  });
});
