import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { serializeCollection } from "@/lib/documents/collectionStore";
import {
  buildDocumentWhere,
  collectionFilterSchema,
  defaultTaxYear,
  normalizeFilter,
  taxCollectionName,
} from "@/lib/documents/collections";
import prisma from "@/lib/prisma";

/** GET /api/library/collections: every collection with its document count. */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const collections = await prisma.documentCollection.findMany({
    orderBy: [{ name: "asc" }],
  });
  const counts = await Promise.all(
    collections.map((c) =>
      prisma.document
        .count({
          where: buildDocumentWhere(serializeCollection(c).filter),
        })
        .catch(() => null),
    ),
  );
  return NextResponse.json({
    collections: collections.map((c, i) =>
      serializeCollection(c, counts[i] ?? undefined),
    ),
    defaultTaxYear: defaultTaxYear(),
  });
}

const createSchema = z.union([
  z.object({
    template: z.literal("tax"),
    year: z.number().int().min(1900).max(2200).optional(),
    name: z.string().trim().min(1).max(100).optional(),
  }),
  z.object({
    name: z.string().trim().min(1).max(100),
    filter: collectionFilterSchema,
  }),
]);

/**
 * POST /api/library/collections
 * Body: { name, filter } or { template: "tax", year?, name? }
 */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);

  let name: string;
  let filter: ReturnType<typeof normalizeFilter>;
  if ("template" in parsed.data) {
    const year = parsed.data.year ?? defaultTaxYear();
    name = parsed.data.name ?? taxCollectionName(year);
    filter = { preset: "tax", year };
  } else {
    name = parsed.data.name;
    filter = normalizeFilter(parsed.data.filter);
  }

  const collection = await prisma.documentCollection.create({
    data: { name, filter, createdById: auth.user.id },
  });
  const count = await prisma.document.count({
    where: buildDocumentWhere(filter),
  });
  return NextResponse.json(serializeCollection(collection, count), {
    status: 201,
  });
}
