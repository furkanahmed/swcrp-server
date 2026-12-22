import { Router } from "express";
import { ROLES } from "../constants";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";
import {
  AiServiceError,
  generateWasteAssistantReply,
} from "../services/aiService";
import { validateChatMessages } from "../utils/aiChat";
import { readBody } from "../utils/routeHelpers";

// AI Waste Management Assistant is only for logged-in Customers (OQ-06).
export const aiRoutes = Router();

aiRoutes.use(requireAuth, requireRole(ROLES.CUSTOMER));

aiRoutes.post("/chat", async (req, res) => {
  const body = readBody(req.body);
  const validation = validateChatMessages(body.messages);

  if (validation.error) {
    res.status(400).json({ success: false, message: validation.error });
    return;
  }

  try {
    const reply = await generateWasteAssistantReply(validation.messages);
    res.json({ success: true, reply });
  } catch (error) {
    if (error instanceof AiServiceError) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    console.error("AI chat route failed unexpectedly.");
    res.status(500).json({
      success: false,
      message: "The AI assistant is temporarily unavailable. Please try again.",
    });
  }
});
