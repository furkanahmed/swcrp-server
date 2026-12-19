import "dotenv/config";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { connectDB } from "./config/db";
import { requireAuth, type AuthContext } from "./middleware/auth";
import { adminAreaRoutes, areaRoutes } from "./routes/areaRoutes";
import { adminCategoryRoutes, categoryRoutes } from "./routes/categoryRoutes";
import { adminOperatorRoutes } from "./routes/operatorRoutes";
import { notificationRoutes } from "./routes/notificationRoutes";
import { adminRequestRoutes, requestRoutes } from "./routes/requestRoutes";
import { uploadRoutes } from "./routes/uploadRoutes";
import { profileRoutes } from "./routes/profileRoutes";

const app = express();
const PORT = process.env.PORT || 5000;
const frontendUrl = process.env.FRONTEND_URL ?? "http://localhost:3000";

app.use(cors({ origin: frontendUrl, credentials: true }));
app.use(express.json());

void connectDB().catch((error: unknown) => {
  console.error("MongoDB connection failed:", error);
});

app.get("/", (_req, res) => {
  res.json({
    success: true,
    message: "SWCRP Backend API is running!",
  });
});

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
app.use("/api/notifications", notificationRoutes);
app.use("/api/requests", requestRoutes);
app.use("/api/admin/requests", adminRequestRoutes);
app.use("/api/uploads", uploadRoutes);
app.use("/api/profile", profileRoutes);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled API error:", error);
  res.status(500).json({ success: false, message: "Something went wrong on the server." });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

export default app;