import { Router } from "express";
import { ROLES } from "../constants";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import {
  parseImage,
  uploadImage,
  type ParsedImageFile,
} from "../utils/uploadImage";

const WASTE_IMAGE_FOLDER = "swcrp/waste";

export const uploadRoutes = Router();

// Customers upload optional waste images here; request creation then accepts
// only image URLs that belong to this platform's Cloudinary account.
uploadRoutes.post(
  "/waste-image",
  requireAuth,
  requireRole(ROLES.CUSTOMER),
  parseImage("image", { required: true }),
  async (_req, res) => {
    const imageFile = res.locals.imageFile as ParsedImageFile;

    try {
      const uploaded = await uploadImage(imageFile, WASTE_IMAGE_FOLDER);
      res.status(201).json({
        success: true,
        message: "Waste image uploaded successfully.",
        url: uploaded.url,
      });
    } catch (error) {
      console.error("Waste image upload failed:", error);
      res.status(502).json({
        success: false,
        message: "Image upload failed. Please try again.",
      });
    }
  }
);
