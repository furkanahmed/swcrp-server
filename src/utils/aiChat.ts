// Shared pure helpers for the Customer AI Waste Management Assistant (Gemini).

export const AI_MAX_MESSAGES = 20;
export const AI_MESSAGE_MAX_LENGTH = 2000;

export type AiChatRole = "user" | "assistant";

export interface AiChatMessage {
  role: AiChatRole;
  content: string;
}

export interface ActiveCategorySummary {
  name: string;
  description: string;
  examples: string[];
}

export interface ChatValidationResult {
  messages: AiChatMessage[];
  error: string | null;
}

function isChatRole(value: unknown): value is AiChatRole {
  return value === "user" || value === "assistant";
}

// Validates the conversation sent by the Customer chat panel. Only real
// user/assistant messages are accepted, and the conversation must end with a
// Customer message so the assistant always has something to answer.
export function validateChatMessages(input: unknown): ChatValidationResult {
  if (!Array.isArray(input)) {
    return { messages: [], error: "Messages must be provided as a list." };
  }
  if (input.length === 0) {
    return { messages: [], error: "Please enter a message." };
  }
  if (input.length > AI_MAX_MESSAGES) {
    return {
      messages: [],
      error: `A conversation can include at most ${AI_MAX_MESSAGES} messages.`,
    };
  }

  const messages: AiChatMessage[] = [];

  for (const item of input) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { messages: [], error: "Each message must include a role and content." };
    }

    const record = item as Record<string, unknown>;
    if (!isChatRole(record.role)) {
      return {
        messages: [],
        error: "Each message role must be either user or assistant.",
      };
    }

    const content = typeof record.content === "string" ? record.content.trim() : "";
    if (!content) {
      return { messages: [], error: "Messages cannot be empty." };
    }
    if (content.length > AI_MESSAGE_MAX_LENGTH) {
      return {
        messages: [],
        error: `Each message must be ${AI_MESSAGE_MAX_LENGTH} characters or fewer.`,
      };
    }

    messages.push({ role: record.role, content });
  }

  if (messages[0]?.role !== "user") {
    return { messages: [], error: "The conversation must start with a customer message." };
  }
  if (messages[messages.length - 1]?.role !== "user") {
    return { messages: [], error: "The last message must be from the customer." };
  }

  return { messages, error: null };
}

function speakerName(role: AiChatRole): string {
  return role === "user" ? "Customer" : "Assistant";
}

// Turns the validated conversation into one plain-text transcript. This keeps
// the Gemini call stateless (nothing extra is stored on the AI provider).
export function buildConversationPrompt(messages: AiChatMessage[]): string {
  const transcript = messages
    .map((message) => `${speakerName(message.role)}: ${message.content}`)
    .join("\n");
  return `${transcript}\nAssistant:`;
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

// Builds the system instruction. Active categories come from MongoDB so the
// assistant answers using real platform categories instead of inventing them.
export function buildAssistantSystemInstruction(
  categories: ActiveCategorySummary[]
): string {
  const categoryLines =
    categories.length > 0
      ? categories
          .map((category) => {
            const examples =
              category.examples.length > 0
                ? category.examples.join(", ")
                : "none listed";
            return `- ${cleanText(category.name)}: ${cleanText(category.description)} Accepted examples: ${examples}.`;
          })
          .join("\n")
      : "No active waste categories are currently available.";

  return [
    "You are the EcoCollect Waste Management Assistant for customers of the EcoCollect Smart Waste Collection & Recycling Platform.",
    "",
    "Your job is to help customers with:",
    "- Explaining different waste categories and which items belong in them.",
    "- Suggesting suitable waste categories based on the customer's description of their waste.",
    "- Explaining how plastic, paper, glass, and metal are recycled.",
    "- Explaining which waste types the platform accepts.",
    "- Guiding customers through the collection request process and explaining how the platform's collection process works.",
    "- Providing practical waste reduction tips.",
    "- Answering general recycling-related questions.",
    "",
    "How the EcoCollect collection process works: the Customer submits a collection request with waste categories and estimated weights; the Admin reviews it, approves it, and assigns an Operator; the Operator confirms the pickup schedule and collects the waste, recording actual weights; the backend calculates the final fee from actual weights and saved unit prices; the Customer pays online; the Operator records recycling information for each category and marks the request completed.",
    "",
    "Active waste categories currently offered by EcoCollect (from the platform database):",
    categoryLines,
    "",
    "Strict rules:",
    "- Never invent, guess, or make up collection requests, request numbers, payment amounts, payment statuses, account details, notifications, or platform statistics. You cannot access customer or platform records. If asked about those, say you cannot access them and tell the Customer to check the relevant page in their EcoCollect dashboard.",
    "- For platform categories, rely only on the active category list above. If a waste type is not listed there, say it is not currently shown as an active category and suggest checking the Waste Categories page.",
    "- If you are unsure, say so and give general guidance instead of guessing.",
    "- Do not claim the platform or its services are certified or licensed.",
    "- Keep answers concise, clear, friendly, and practical. Use short bullet points when helpful.",
  ].join("\n");
}
