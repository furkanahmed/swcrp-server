import type { NextFunction, Request, RequestHandler, Response } from "express";
import multer from "multer";
import { getCloudinary } from "../config/cloudinary";

export const MAX_IMAGE_SIZE_MB = 5;
export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const MAX_IMAGE_SIZE_BYTES = MAX_IMAGE_SIZE_MB * 1024 * 1024;

export interface ParsedImageFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

export interface UploadedImage {
  url: string;
  publicId: string;
}

/**
 * Step 1 of the shared upload flow: parse one multipart image field into
 * memory and validate type (JPG/PNG/WebP) and size (max 5 MB).
 * If a file is present, it is stored in `res.locals.imageFile`.
 */
export function parseImage(
  fieldName: string,
  options: { required?: boolean } = {}
): RequestHandler {
  const required = options.required ?? false;

  const parser = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_SIZE_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
      const isAllowed = ALLOWED_IMAGE_TYPES.includes(
        file.mimetype as (typeof ALLOWED_IMAGE_TYPES)[number]
      );
      if (!isAllowed) {
        callback(new Error("Only JPG, PNG, or WebP images are allowed."));
        return;
      }
      callback(null, true);
    },
  }).single(fieldName);

  return (req: Request, res: Response, next: NextFunction): void => {
    parser(req, res, (error: unknown) => {
      if (error) {
        if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
          res.status(400).json({
            success: false,
            message: `Image must be ${MAX_IMAGE_SIZE_MB} MB or smaller.`,
          });
          return;
        }
        res.status(400).json({
          success: false,
          message: error instanceof Error ? error.message : "Invalid image upload.",
        });
        return;
      }

      const file = req.file;
      if (!file) {
        if (required) {
          res.status(400).json({ success: false, message: "Image is required." });
          return;
        }
        next();
        return;
      }

      res.locals.imageFile = {
        buffer: file.buffer,
        mimetype: file.mimetype,
        originalname: file.originalname,
        size: file.size,
      } satisfies ParsedImageFile;
      next();
    });
  };
}

// Image URLs saved by routes must point to this platform's Cloudinary account
// (the same check is used for waste images and collection proof images).
export function isValidCloudinaryImageUrl(value: string): boolean {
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

/**
 * Step 2 of the shared upload flow: upload a validated image file to
 * Cloudinary. Every feature (categories, profiles, waste images, proof images)
 * uses this one helper.
 */
export async function uploadImage(
  file: ParsedImageFile,
  folder = "swcrp"
): Promise<UploadedImage> {
  const cloudinary = getCloudinary();

  return new Promise<UploadedImage>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: "image" },
      (error, result) => {
        if (error || !result) {
          reject(error ?? new Error("Cloudinary returned an empty response."));
          return;
        }
        resolve({ url: result.secure_url, publicId: result.public_id });
      }
    );
    stream.end(file.buffer);
  });
}
