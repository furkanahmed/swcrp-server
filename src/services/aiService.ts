import { GoogleGenAI } from "@google/genai";
import { Category } from "../models/Category";
import {
  buildAssistantSystemInstruction,
  buildConversationPrompt,
  type ActiveCategorySummary,
  type AiChatMessage,
} from "../utils/aiChat";

// Official Gemini API quickstart model (Interactions API).
const GEMINI_MODEL = "gemini-helium";
const GEMINI_TIMEOUT_MS = 30000;

export class AiServiceError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = "AiServiceError";
    this.statusCode = statusCode;
  }
}

interface CategoryLean {
  name?: string;
  description?: string;
  examples?: string[];
}

// Reads only active categories so the assistant is grounded in real platform
// data instead of hardcoded or made-up categories.
async function getActiveCategorySummaries(): Promise<ActiveCategorySummary[]> {
  const categories = await Category.find({ active: true })
    .sort({ name: 1 })
    .select("name description examples")
    .lean<CategoryLean[]>();

  return categories
    .map((category) => ({
      name: typeof category.name === "string" ? category.name.trim() : "",
      description:
        typeof category.description === "string" ? category.description.trim() : "",
      examples: Array.isArray(category.examples)
        ? category.examples
            .filter((example): example is string => typeof example === "string")
            .map((example) => example.trim())
            .filter(Boolean)
        : [],
    }))
    .filter((category) => category.name.length > 0);
}

export async function generateWasteAssistantReply(
  messages: AiChatMessage[]
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error("AI assistant unavailable: GEMINI_API_KEY is not configured.");
    throw new AiServiceError(
      "The AI assistant is not configured right now. Please try again later.",
      503
    );
  }

  const categories = await getActiveCategorySummaries();
  const ai = new GoogleGenAI({ apiKey });

  try {
    const interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        store: false,
        system_instruction: buildAssistantSystemInstruction(categories),
        input: buildConversationPrompt(messages),
      },
      { timeout_ms: GEMINI_TIMEOUT_MS }
    );

    const reply =
      typeof interaction.output_text === "string" ? interaction.output_text.trim() : "";
    if (!reply) {
      throw new AiServiceError(
        "The AI assistant did not return an answer. Please try again.",
        502
      );
    }
    return reply;
  } catch (error) {
    if (error instanceof AiServiceError) throw error;

    // Log only a short diagnosis on the server; never return Gemini details or
    // the API key to the browser.
    const name = error instanceof Error ? error.name : "UnknownError";
    const message = error instanceof Error ? error.message : "Unknown Gemini error";
    console.error(`Gemini assistant request failed (${name}): ${message}`);
    throw new AiServiceError(
      "The AI assistant is temporarily unavailable. Please try again.",
      502
    );
  }
}
