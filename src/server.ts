import "dotenv/config";
import cors from "cors";
import express from "express";
import { connectDB } from "./config/db";
import { requireAuth, type AuthContext } from "./middleware/auth";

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
      role: auth.user.role,
    },
  });
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});