const { ROLES } = require("../constants");

const validRoles = new Set(Object.values(ROLES));

/**
 * Must be registered after requireAuth. Role is read from the database-backed
 * auth context, never from request data or an unverified JWT claim.
 *
 * @param {...string} allowedRoles
 */
function requireRole(...allowedRoles) {
  if (
    allowedRoles.length === 0 ||
    allowedRoles.some((role) => !validRoles.has(role))
  ) {
    throw new Error("requireRole needs one or more valid roles");
  }

  return (_req, res, next) => {
    const auth = res.locals.auth;

    if (!auth) {
      res.status(401).json({ success: false, message: "Authentication is required" });
      return;
    }

    if (!allowedRoles.includes(auth.user.role)) {
      res.status(403).json({ success: false, message: "You do not have permission" });
      return;
    }

    next();
  };
}

module.exports = { requireRole };
