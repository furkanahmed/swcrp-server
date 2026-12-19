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
const PROFILE_IMAGE_FOLDER = "swcrp/profiles";
const COLLECTION_PROOF_FOLDER = "swcrp/collection-proof";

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

uploadRoutes.post(
  "/profile-image",
  requireAuth,
  requireRole(ROLES.CUSTOMER),
  parseImage("image", { required: true }),
  async (_req, res) => {
    const imageFile = res.locals.imageFile as ParsedImageFile;

    try {
      const uploaded = await uploadImage(imageFile, PROFILE_IMAGE_FOLDER);
      res.status(201).json({
        success: true,
        message: "Profile image uploaded successfully.",
        url: uploaded.url,
      });
    } catch (error) {
      console.error("Profile image upload failed:", error);
      res.status(502).json({
        success: false,
        message: "Image upload failed. Please try again.",
      });
    }
  }
);

uploadRoutes.post(
  "/collection-proof",
  requireAuth,
  requireRole(ROLES.OPERATOR),
  parseImage("image", { required: true }),
  async (_req, res) => {
    const imageFile = res.locals.imageFile as ParsedImageFile;

    try {
      const uploaded = await uploadImage(imageFile, COLLECTION_PROOF_FOLDER);
      res.status(201).json({
        success: true,
        message: "Collection proof uploaded successfully.",
        url: uploaded.url,
      });
    } catch (error) {
      console.error("Collection proof upload failed:", error);
      res.status(502).json({
        success: false,
        message: "Image upload failed. Please try again.",
      });
    }
  }
);
