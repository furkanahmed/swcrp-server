import { Router } from "express";
import { ROLES } from "../constants";
import { requireAuth, type AuthContext } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import { User, type IUser } from "../models/User";
import { readBody } from "../utils/routeHelpers";

const NAME_MIN = 2;
const NAME_MAX = 100;
const PHONE_MIN = 6;
const PHONE_MAX = 30;
const PHONE_PATTERN = /^[0-9+\-\s()]+$/;

function serializeProfile(user: IUser) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    phone: user.phone ?? "",
    image: user.image ?? null,
    role: user.role,
  };
}

export const profileRoutes = Router();

// All three dashboard roles share one profile endpoint.
profileRoutes.use(
  requireAuth,
  requireRole(ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN)
);

profileRoutes.get("/", (_req, res) => {
  const auth = res.locals.auth as AuthContext;
  res.json({
    success: true,
    profile: serializeProfile(auth.user),
  });
});

profileRoutes.patch("/", async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const isAdmin = auth.user.role === ROLES.ADMIN;
  const body = readBody(req.body);
  const errors: Record<string, string> = {};

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    errors.name = `Name must be ${NAME_MIN}-${NAME_MAX} characters.`;
  }

  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  if (phone.length < PHONE_MIN || phone.length > PHONE_MAX || !PHONE_PATTERN.test(phone)) {
    errors.phone = `Phone must be ${PHONE_MIN}-${PHONE_MAX} characters using numbers, spaces, +, -, or parentheses.`;
  }

  let image: string | null | undefined;
  if (isAdmin) {
    // Admin profiles only allow name and phone updates. Reject attempts to
    // submit an image, email, or role instead of silently accepting them.
    if (body.image !== undefined || body.email !== undefined || body.role !== undefined) {
      errors.account = "Admin profiles can only update name and phone number.";
    }
  } else {
    if (body.email !== undefined || body.role !== undefined) {
      errors.account = "Profiles can only update name, phone number, and profile image.";
    }
  }

  if (!isAdmin && body.image !== undefined) {
    if (body.image === null || body.image === "") {
      image = null;
    } else if (
      typeof body.image === "string" &&
      /^https:\/\/res\.cloudinary\.com\/[^\s]+$/.test(body.image)
    ) {
      image = body.image;
    } else {
      errors.image = "Profile image must be an uploaded Cloudinary image.";
    }
  }

  if (Object.keys(errors).length > 0) {
    res.status(400).json({
      success: false,
      message: "Please correct the profile fields.",
      errors,
    });
    return;
  }

  const update: Record<string, unknown> = { name, phone };
  if (image !== undefined) update.image = image;

  const updatedUser = await User.findByIdAndUpdate(
    auth.user._id,
    { $set: update },
    { new: true, runValidators: true }
  );

  if (!updatedUser) {
    res.status(404).json({ success: false, message: "Profile not found." });
    return;
  }

  res.json({
    success: true,
    message: "Profile updated successfully.",
    profile: serializeProfile(updatedUser),
  });
});
