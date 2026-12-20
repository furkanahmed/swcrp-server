import "dotenv/config";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { connectDB } from "./config/db";
import { requireAuth, type AuthContext } from "./middleware/auth";
import { adminAreaRoutes, areaRoutes } from "./routes/areaRoutes";
import { adminCategoryRoutes, categoryRoutes } from "./routes/categoryRoutes";
import {
  adminOperatorRoutes,
  operatorRecyclingRoutes,
  operatorRequestRoutes,
} from "./routes/operatorRoutes";
import { notificationRoutes } from "./routes/notificationRoutes";
import {
  paymentRoutes,
  paymentWebhookHandler,
} from "./routes/paymentRoutes";
import { adminRequestRoutes, requestRoutes } from "./routes/requestRoutes";
import { aiRoutes } from "./routes/aiRoutes";
import { uploadRoutes } from "./routes/uploadRoutes";
import { profileRoutes } from "./routes/profileRoutes";

const app = express();
const PORT = process.env.PORT || 5000;
const frontendUrl = process.env.FRONTEND_URL ?? "http://localhost:3000";

function redactMongoUri(message: string): string {
  return message.replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[REDACTED_MONGODB_URI]");
}

function getMongoNodeErrors(error: unknown): string[] {
  if (!error || typeof error !== "object" || !("reason" in error)) return [];
  const reason = error.reason;
  if (!reason || typeof reason !== "object" || !("servers" in reason)) return [];

  const servers = reason.servers;
  if (!(servers instanceof Map)) return [];

  return Array.from(servers.entries(), ([address, description]) => {
    if (
      !description ||
      typeof description !== "object" ||
      !("error" in description) ||
      !(description.error instanceof Error)
    ) {
      return `${String(address)}: no node error details`;
    }

    const nodeError = description.error;
    const code =
      "code" in nodeError && (typeof nodeError.code === "string" || typeof nodeError.code === "number")
        ? ` [${nodeError.code}]`
        : "";
    return `${String(address)}: ${nodeError.name}${code}: ${redactMongoUri(nodeError.message)}`;
  });
}

const connectDatabase = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    await connectDB();
    next();
  } catch (error) {
    const message =
      error instanceof Error ? redactMongoUri(error.message) : "Unknown MongoDB connection error";
    console.error("MongoDB connection failed:", message);
    const nodeErrors = getMongoNodeErrors(error);
    if (nodeErrors.length > 0) {
      console.error("MongoDB node connection errors:", nodeErrors);
    }
    res.status(503).json({
      success: false,
      message: "Database connection is unavailable. Please try again later.",
    });
  }
};

app.use(cors({ origin: frontendUrl, credentials: true }));

// Stripe signs the exact raw body, so this route must stay before express.json().
app.post(
  "/api/payments/webhook",
  express.raw({ type: "application/json", limit: "1mb" }),
  connectDatabase,
  paymentWebhookHandler
);
app.use(express.json());

app.get("/", (_req, res) => {
  res.json({
    success: true,
    message: "SWCRP Backend API is running!",
  });
});

app.use("/api", connectDatabase);

app.get("/api/me", requireAuth, (_req, res) => {
  const auth = res.locals.auth as AuthContext;
  res.json({
    success: true,
    user: {
      id: auth.user._id,
      name: auth.user.name,
      email: auth.user.email,
      phone: auth.user.phone ?? null,
      image: auth.user.image ?? null,
      role: auth.user.role,
    },
  });
});

app.use("/api/categories", categoryRoutes);
app.use("/api/admin/categories", adminCategoryRoutes);
app.use("/api/areas", areaRoutes);
app.use("/api/admin/areas", adminAreaRoutes);
app.use("/api/admin/operators", adminOperatorRoutes);
app.use("/api/operator/requests", operatorRequestRoutes);
app.use("/api/operator/recycling", operatorRecyclingRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/requests", requestRoutes);
app.use("/api/admin/requests", adminRequestRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/uploads", uploadRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/ai", aiRoutes);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled API error:", error);
  res.status(500).json({ success: false, message: "Something went wrong on the server." });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

export = app;