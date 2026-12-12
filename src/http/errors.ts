import type { Context } from "hono";
import { z } from "zod";

// PRD §10: every error under /api/* has exactly this shape.
export const ApiErrorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export type ApiError = z.infer<typeof ApiErrorBody>;

export function apiError(c: Context, status: number, code: string, message: string) {
  const body: ApiError = { error: { code, message } };
  return c.json(body, status as Parameters<typeof c.json>[1]);
}
