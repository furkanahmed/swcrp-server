import type { NextFunction, Request, Response } from "express";
import { User, type IUser } from "../models/User";
import { verifyBearerToken } from "../utils/verifyToken";

export interface AuthContext {
  userId: string;
  email: string;
  user: IUser;
}

// Authentication only: prove who the caller is and re-read the user from DB so
// role/active changes take effect immediately. Role checks come in T-10.
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.header("Authorization");
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ success: false, message: "Bearer token is required" });
    return;
  }

  try {
    const payload = await verifyBearerToken(header.slice(7).trim());
    const user = await User.findById(payload.userId);

    if (!user || user.active === false) {
      res.status(401).json({ success: false, message: "Account is inactive or not found" });
      return;
    }

    res.locals.auth = {
      userId: payload.userId,
      email: payload.email,
      user,
    } satisfies AuthContext;
    next();
  } catch {
    res.status(401).json({ success: false, message: "Invalid or expired token" });
  }
}
