import { Router, type Response } from "express";
import mongoose, { type HydratedDocument } from "mongoose";
import {
  NOTIFICATION_TYPES,
  PAYMENT_STATUS,
  REQUEST_STATUS,
  ROLES,
  TIME_SLOTS,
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
import { User } from "../models/User";
import { generateRequestNumber } from "../utils/generateRequestNumber";
import { notify } from "../utils/notify";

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

requestRoutes.post("/", requireAuth, requireRole(ROLES.CUSTOMER), async (req, res) => {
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
