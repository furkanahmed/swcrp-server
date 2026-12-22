import type { Response } from "express";

// Small helpers shared by the Express route files so request parsing and
// validation stay consistent everywhere.

// Fields are validated one by one, so a missing or non-object body becomes {}.
export function readBody(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function sendValidationError(
  res: Response,
  errors: Record<string, string>
): void {
  res.status(400).json({
    success: false,
    message: "Please fix the highlighted fields.",
    errors,
  });
}

// Accepts real booleans and the "true"/"false" strings sent by HTML forms.
export function parseBooleanField(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

// Accepts numbers and numeric strings, rejecting empty or invalid input.
export function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

// MongoDB duplicate key error (code 11000), for example a unique email or index.
export function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

export function todayDateString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${padTwo(now.getMonth() + 1)}-${padTwo(now.getDate())}`;
}

// Date-only pickup dates are stored at UTC midnight and compared as YYYY-MM-DD
// strings, so the calendar date does not shift because of a timezone offset.
export function parseDateOnly(
  value: unknown
): { dateString: string; date: Date } | null {
  if (typeof value !== "string") return null;
  const dateString = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return { dateString, date };
}
