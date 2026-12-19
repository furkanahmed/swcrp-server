import { Router, type RequestHandler, type Response } from "express";
import mongoose, { type HydratedDocument } from "mongoose";
import { ROLES } from "../constants";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { Area, type IArea } from "../models/Area";
import { CollectionRequest } from "../models/CollectionRequest";
import { escapeRegex, getPagination, getTotalPages } from "../utils/pagination";

interface AreaData {
  name?: string;
  city?: string;
  description?: string;
  active?: boolean;
}

interface ParsedAreaInput {
  data: AreaData;
  errors: Record<string, string>;
}

const NAME_MAX = 80;
const CITY_MAX = 80;
const DESCRIPTION_MAX = 500;

/**
 * Validates service area fields on the backend. `partial` is used for update:
 * only fields that were actually sent are validated and changed.
 */
function parseAreaInput(
  body: Record<string, unknown>,
  options: { partial: boolean }
): ParsedAreaInput {
  const { partial } = options;
  const data: AreaData = {};
  const errors: Record<string, string> = {};

  if (!partial || body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      errors.name = "Area name is required.";
    } else if (name.length > NAME_MAX) {
      errors.name = `Area name must be ${NAME_MAX} characters or less.`;
    } else {
      data.name = name;
    }
  }

  if (!partial || body.city !== undefined) {
    const city = typeof body.city === "string" ? body.city.trim() : "";
    if (!city) {
      errors.city = "City or district is required.";
    } else if (city.length > CITY_MAX) {
      errors.city = `City or district must be ${CITY_MAX} characters or less.`;
    } else {
      data.city = city;
    }
  }

  if (!partial || body.description !== undefined) {
    const description =
      typeof body.description === "string" ? body.description.trim() : "";
    if (!description) {
      errors.description = "Short description is required.";
    } else if (description.length > DESCRIPTION_MAX) {
      errors.description = `Short description must be ${DESCRIPTION_MAX} characters or less.`;
    } else {
      data.description = description;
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

function readBody(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function sendValidationError(res: Response, errors: Record<string, string>): void {
  res.status(400).json({
    success: false,
    message: "Please fix the highlighted fields.",
    errors,
  });
}

// ---------- Public: active service areas only (used by new customer requests) ----------
export const areaRoutes = Router();

areaRoutes.get("/", async (_req, res) => {
  const areas = await Area.find({ active: true }).sort({ name: 1 }).lean();
  res.json({ success: true, areas });
});

// ---------- Admin: full service area management ----------
export const adminAreaRoutes = Router();

adminAreaRoutes.use(requireAuth, requireRole(ROLES.ADMIN));

const loadArea: RequestHandler = async (req, res, next) => {
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid area id." });
    return;
  }

  const area = await Area.findById(id);
  if (!area) {
    res.status(404).json({ success: false, message: "Area not found." });
    return;
  }

  res.locals.area = area;
  next();
};

adminAreaRoutes.get("/", async (req, res) => {
  const query = req.query as Record<string, unknown>;
  const { page, limit, skip } = getPagination(query);
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const status = typeof query.status === "string" ? query.status.toLowerCase() : "all";
  const sort = typeof query.sort === "string" ? query.sort : "newest";

  const filter: Record<string, unknown> = {};
  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ name: pattern }, { city: pattern }, { description: pattern }];
  }
  if (status === "active") {
    filter.active = true;
  } else if (status === "inactive") {
    filter.active = false;
  }

  const sortOptions: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    name_asc: { name: 1 },
    name_desc: { name: -1 },
    city_asc: { city: 1 },
  };
  const sortOption = sortOptions[sort] ?? { createdAt: -1 };

  const [areas, total] = await Promise.all([
    Area.find(filter).sort(sortOption).skip(skip).limit(limit).lean(),
    Area.countDocuments(filter),
  ]);

  res.json({
    success: true,
    areas,
    pagination: { page, limit, total, totalPages: getTotalPages(total, limit) },
  });
});

adminAreaRoutes.get("/:id", loadArea, (_req, res) => {
  res.json({ success: true, area: res.locals.area });
});

adminAreaRoutes.post("/", async (req, res) => {
  const { data, errors } = parseAreaInput(readBody(req.body), { partial: false });
  if (Object.keys(errors).length > 0) {
    sendValidationError(res, errors);
    return;
  }

  const area = await Area.create({
    // Validation above guarantees these required fields for a new area.
    name: data.name as string,
    city: data.city as string,
    description: data.description as string,
    active: data.active ?? true,
  });

  res.status(201).json({
    success: true,
    message: "Area created successfully.",
    area,
  });
});

adminAreaRoutes.patch("/:id", loadArea, async (req, res) => {
  const area = res.locals.area as HydratedDocument<IArea>;
  const { data, errors } = parseAreaInput(readBody(req.body), { partial: true });

  if (Object.keys(errors).length > 0) {
    sendValidationError(res, errors);
    return;
  }

  if (Object.keys(data).length === 0) {
    res.status(400).json({ success: false, message: "No changes were provided." });
    return;
  }

  if (data.name !== undefined) area.name = data.name;
  if (data.city !== undefined) area.city = data.city;
  if (data.description !== undefined) area.description = data.description;
  if (data.active !== undefined) area.active = data.active;

  await area.save();

  res.json({
    success: true,
    message: "Area updated successfully.",
    area,
  });
});

adminAreaRoutes.delete("/:id", loadArea, async (_req, res) => {
  const area = res.locals.area as HydratedDocument<IArea>;

  // Saved requests keep their own areaName snapshot, but a used area must be
  // deactivated instead of deleted.
  const used = await CollectionRequest.exists({ area: area._id });
  if (used) {
    res.status(409).json({
      success: false,
      message:
        "This area is used in collection requests. Deactivate it instead of deleting.",
    });
    return;
  }

  await area.deleteOne();
  res.json({ success: true, message: "Area deleted successfully." });
});
