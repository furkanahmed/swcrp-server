import "dotenv/config";
import express from "express";
import { connectDB } from "./config/db";

const app = express();
const PORT = process.env.PORT || 5000;

void connectDB().catch((error: unknown) => {
  console.error("MongoDB connection failed:", error);
});

app.get("/", (_req, res) => {
  res.json({
    success: true,
    message: "SWCRP Backend API is running!",
  });
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});