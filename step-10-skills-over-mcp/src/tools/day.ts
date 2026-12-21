import { z } from "zod";

// A calendar date, checked to be a real one (no 2026-02-30). Shared by every sales tool
// that takes a period, so they all accept and refuse the same dates.
export const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the YYYY-MM-DD format, for example 2026-06-01.")
  .refine((value) => new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "That isn't a real date.");
