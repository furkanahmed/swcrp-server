import { randomBytes } from "node:crypto";

// Example: EC-20261218-3A7F9C. The DB unique index is the final guard.
export function generateRequestNumber(date: Date = new Date()): string {
  const day = date.toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `EC-${day}-${suffix}`;
}
