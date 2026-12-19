import type { RequestHandler } from "express";
import { ROLES, type Role } from "../constants";

const validRoles = new Set<string>(Object.values(ROLES));

interface RoleAuthContext {
  user?: { role?: string };
}

/**
 * Must be registered after requireAuth. Role is read from the database-backed
 * auth context, never from request data or an unverified JWT claim.
 */
export function requireRole(...allowedRoles: Role[]): RequestHandler {
  if (
    allowedRoles.length === 0 ||
    allowedRoles.some((role) => !validRoles.has(role))
  ) {
    throw new Error("requireRole needs one or more valid roles");
  }

  return (_req, res, next) => {
    const auth = res.locals.auth as RoleAuthContext | undefined;

    if (!auth) {
      res.status(401).json({ success: false, message: "Authentication is required" });
      return;
    }

    if (!auth.user?.role || !allowedRoles.includes(auth.user.role as Role)) {
      res.status(403).json({ success: false, message: "You do not have permission" });
      return;
    }

    next();
  };
}
