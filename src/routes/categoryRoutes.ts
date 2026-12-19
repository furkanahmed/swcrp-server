import { Router, type RequestHandler, type Response } from "express";
import mongoose, { type HydratedDocument } from "mongoose";
import { ROLES } from "../constants";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { Category, type ICategory } from "../models/Category";
import { CollectionRequest } from "../models/CollectionRequest";
import { escapeRegex, getPagination, getTotalPages } from "../utils/pagination";
import {
  parseImage,
  uploadImage,
  type ParsedImageFile,
  type UploadedImage,
} from "../utils/uploadImage";

const CATEGORY_IMAGE_FOLDER = "swcrp/categories";

interface CategoryData {
  name?: string;
  description?: string;
  examples?: string[];
  pricePerKg?: number;
  active?: boolean;
}

interface ParsedCategoryInput {
  data: CategoryData;
  errors: Record<string, string>;
}

function parseExamples(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Validates category form fields on the backend. `partial` is used for update:
 * only fields that were actually sent are validated and changed.
 */
function parseCategoryInput(
  body: Record<string, unknown>,
  options: { partial: boolean }
): ParsedCategoryInput {
  const { partial } = options;
  const data: CategoryData = {};
  const errors: Record<string, string> = {};

  if (!partial || body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      errors.name = "Category name is required.";
    } else if (name.length > 80) {
      errors.name = "Category name must be 80 characters or less.";
    } else {
      data.name = name;
    }
  }

  if (!partial || body.description !== undefined) {
    const description =
      typeof body.description === "string" ? body.description.trim() : "";
    if (!description) {
      errors.description = "Description is required.";
    } else if (description.length > 1000) {
      errors.description = "Description must be 1000 characters or less.";
    } else {
      data.description = description;
    }
  }

  if (!partial || body.examples !== undefined) {
    const examples = parseExamples(body.examples);
    if (examples.length === 0) {
      errors.examples = "Add at least one example of accepted waste.";
    } else {
      data.examples = examples;
    }
  }

  if (!partial || body.pricePerKg !== undefined) {
    const raw = body.pricePerKg;
    const rawNumber =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : Number.NaN;

    if (!Number.isFinite(rawNumber)) {
      errors.pricePerKg = "Price per kg must be a valid number.";
    } else if (rawNumber < 0) {
      errors.pricePerKg = "Price per kg cannot be negative.";
    } else {
      data.pricePerKg = rawNumber;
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

async function saveImage(
  res: Response,
  file: ParsedImageFile
): Promise<UploadedImage | null> {
  try {
    return await uploadImage(file, CATEGORY_IMAGE_FOLDER);
  } catch (error) {
    console.error("Category image upload failed:", error);
    res.status(502).json({
      success: false,
      message: "Image upload failed. Please try again.",
    });
    return null;
  }
}

// ---------- Public: active categories only (used by public pages & new requests) ----------
export const categoryRoutes = Router();

categoryRoutes.get("/", async (_req, res) => {
  const categories = await Category.find({ active: true }).sort({ name: 1 }).lean();
  res.json({ success: true, categories });
});

// ---------- Admin: full category management ----------
export const adminCategoryRoutes = Router();

adminCategoryRoutes.use(requireAuth, requireRole(ROLES.ADMIN));

const loadCategory: RequestHandler = async (req, res, next) => {
  const id = req.params.id;
  if (!id || !mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: "Invalid category id." });
    return;
  }

  const category = await Category.findById(id);
  if (!category) {
    res.status(404).json({ success: false, message: "Category not found." });
    return;
  }

  res.locals.category = category;
  next();
};

adminCategoryRoutes.get("/", async (req, res) => {
  const query = req.query as Record<string, unknown>;
  const { page, limit, skip } = getPagination(query);
  const search = typeof query.search === "string" ? query.search.trim() : "";
  const status = typeof query.status === "string" ? query.status.toLowerCase() : "all";
  const sort = typeof query.sort === "string" ? query.sort : "newest";

  const filter: Record<string, unknown> = {};
  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ name: pattern }, { description: pattern }];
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
    price_asc: { pricePerKg: 1 },
    price_desc: { pricePerKg: -1 },
  };
  const sortOption = sortOptions[sort] ?? { createdAt: -1 };

  const [categories, total] = await Promise.all([
    Category.find(filter).sort(sortOption).skip(skip).limit(limit).lean(),
    Category.countDocuments(filter),
  ]);

  res.json({
    success: true,
    categories,
    pagination: { page, limit, total, totalPages: getTotalPages(total, limit) },
  });
});

adminCategoryRoutes.get("/:id", loadCategory, (_req, res) => {
  res.json({ success: true, category: res.locals.category });
});

adminCategoryRoutes.post(
  "/",
  parseImage("image", { required: true }),
  async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const { data, errors } = parseCategoryInput(body, { partial: false });

    if (Object.keys(errors).length > 0) {
      res.status(400).json({
        success: false,
        message: "Please fix the highlighted fields.",
        errors,
      });
      return;
    }

    const imageFile = res.locals.imageFile as ParsedImageFile | undefined;
    if (!imageFile) {
      res.status(400).json({ success: false, message: "Image is required." });
      return;
    }

    const uploaded = await saveImage(res, imageFile);
    if (!uploaded) {
      return;
    }

    const category = await Category.create({
      // Validation above guarantees these required fields for a new category.
      name: data.name as string,
      description: data.description as string,
      examples: data.examples as string[],
      pricePerKg: data.pricePerKg as number,
      active: data.active ?? true,
      image: uploaded.url,
    });

    res.status(201).json({
      success: true,
      message: "Category created successfully.",
      category,
    });
  }
);

adminCategoryRoutes.patch(
  "/:id",
  loadCategory,
  parseImage("image", { required: false }),
  async (req, res) => {
    const category = res.locals.category as HydratedDocument<ICategory>;
    const body = req.body as Record<string, unknown>;
    const { data, errors } = parseCategoryInput(body, { partial: true });

    if (Object.keys(errors).length > 0) {
      res.status(400).json({
        success: false,
        message: "Please fix the highlighted fields.",
        errors,
      });
      return;
    }

    if (data.name !== undefined) category.name = data.name;
    if (data.description !== undefined) category.description = data.description;
    if (data.examples !== undefined) category.examples = data.examples;
    if (data.pricePerKg !== undefined) category.pricePerKg = data.pricePerKg;
    if (data.active !== undefined) category.active = data.active;

    const imageFile = res.locals.imageFile as ParsedImageFile | undefined;
    if (imageFile) {
      const uploaded = await saveImage(res, imageFile);
      if (!uploaded) {
        return;
      }
      category.image = uploaded.url;
    }

    await category.save();

    res.json({
      success: true,
      message: "Category updated successfully.",
      category,
    });
  }
);

adminCategoryRoutes.delete("/:id", loadCategory, async (_req, res) => {
  const category = res.locals.category as HydratedDocument<ICategory>;

  // Saved requests keep their own category snapshot, but a used category must
  // be deactivated instead of deleted (REQ-ADM-07).
  const used = await CollectionRequest.exists({ "categories.category": category._id });
  if (used) {
    res.status(409).json({
      success: false,
      message:
        "This category is used in collection requests. Deactivate it instead of deleting.",
    });
    return;
  }

  await category.deleteOne();
  res.json({ success: true, message: "Category deleted successfully." });
});
