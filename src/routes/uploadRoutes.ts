import { Router } from "express";
import { ROLES } from "../constants";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import {
  parseImage,
  uploadImage,
  type ParsedImageFile,
} from "../utils/uploadImage";

// All image upload endpoints do the same work: check the role, parse one image
// (JPG/PNG/WebP max 5 MB) and store it in its own Cloudinary folder.
const UPLOAD_ROUTES = [
  {
    path: "/waste-image",
    role: ROLES.CUSTOMER,
    folder: "swcrp/waste",
    successMessage: "Waste image uploaded successfully.",
    logLabel: "Waste image upload failed:",
  },
  {
    path: "/profile-image",
    role: ROLES.CUSTOMER,
    folder: "swcrp/profiles",
    successMessage: "Profile image uploaded successfully.",
    logLabel: "Profile image upload failed:",
  },
  {
    path: "/collection-proof",
    role: ROLES.OPERATOR,
    folder: "swcrp/collection-proof",
    successMessage: "Collection proof uploaded successfully.",
    logLabel: "Collection proof upload failed:",
  },
];

export const uploadRoutes = Router();

for (const route of UPLOAD_ROUTES) {
  uploadRoutes.post(
    route.path,
    requireAuth,
    requireRole(route.role),
    parseImage("image", { required: true }),
    async (_req, res) => {
      const imageFile = res.locals.imageFile as ParsedImageFile;

      try {
        const uploaded = await uploadImage(imageFile, route.folder);
        res.status(201).json({
          success: true,
          message: route.successMessage,
          url: uploaded.url,
        });
      } catch (error) {
        console.error(route.logLabel, error);
        res.status(502).json({
          success: false,
          message: "Image upload failed. Please try again.",
        });
      }
    }
  );
}
