import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { buildDocumentWhere, isEmptyFilter } from "@/lib/documents/collections";
import {
  describeFilter,
  isDocumentScope,
  scopeFilter,
} from "@/lib/documents/scope";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

/**
 * GET /api/library/scope?document=documents%3Ftype%3D…
 * Label and size of a "chat about these documents" scope, for the chat banner.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const value = req.nextUrl.searchParams.get("document") ?? "";
  if (!isDocumentScope(value)) return jsonError("Not a document scope", 400);
  const filter = scopeFilter(value);
  if (isEmptyFilter(filter)) return jsonError("Empty filter", 400);
  const [label, count] = await Promise.all([
    describeFilter(filter),
    prisma.document.count({
      where: {
        AND: [buildDocumentWhere(filter), visibleDocumentWhere(auth.user.id)],
      },
    }),
  ]);
  return NextResponse.json({ label, count });
}
