import { z } from "zod";

export const personSchema = z.object({
  name: z.string().min(1).max(120),
  aliases: z.array(z.string().min(1).max(120)).max(20).optional(),
  relationship: z.string().max(60).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  userId: z.string().nullable().optional(),
});
