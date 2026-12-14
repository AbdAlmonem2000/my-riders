import type { z } from "zod";

// A server function's input validator that still parses at runtime exactly
// like `(d: unknown) => Schema.parse(d)`, but also tells TypeScript what the
// input looks like — so a page calling the function with the wrong shape
// (e.g. an old field name) fails the build instead of failing in production.
export function zodInput<S extends z.ZodTypeAny>(schema: S) {
  return (d: z.input<S>): z.output<S> => schema.parse(d);
}
