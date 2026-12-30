import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import {
  createRelation,
  getRelations,
  getRenewalSuggestions,
  isRelationKind,
} from "@/lib/documents/relations";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

/**
 * GET /api/library/documents/[id]/relations
 * Links both ways, the newest document superseding this one (if any), and
 * renewal suggestions ("looks like a renewal of …"). Never links anything.
 */
export async function GET(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const viewer = auth.user.id;
  const exists = await prisma.document.count({
    where: { AND: [{ id }, visibleDocumentWhere(viewer)] },
  });
  if (!exists) return jsonError("Document not found", 404);

  const [{ relations, supersededBy }, suggestions] = await Promise.all([
    getRelations(id, viewer),
    req.nextUrl.searchParams.get("suggest") === "0"
      ? Promise.resolve([])
      : getRenewalSuggestions(id, viewer),
  ]);
  return NextResponse.json({ relations, supersededBy, suggestions });
}

/**
 * POST /api/library/documents/[id]/relations
 * Body: { otherId, kind: "renews" | "supersedes" | "manual" | "related",
 *         direction?: "out" | "in" }
 * "out" (default): this document renews / supersedes / is the manual for
 * the other one. "in": the other one is (e.g. the manual for this receipt).
 */
export async function POST(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const body = await req.json().catch(() => null);
  const { otherId, kind, direction = "out" } = body ?? {};
  if (typeof otherId !== "string" || !otherId) {
    return jsonError("otherId is required");
  }
  if (!isRelationKind(kind)) {
    return jsonError("kind must be renews, supersedes, manual or related");
  }
  if (direction !== "out" && direction !== "in") {
    return jsonError("direction must be 'out' or 'in'");
  }
  if (otherId === id) return jsonError("A document can't link to itself");
  const found = await prisma.document.count({
    where: {
      AND: [{ id: { in: [id, otherId] } }, visibleDocumentWhere(auth.user.id)],
    },
  });
  if (found !== 2) return jsonError("Document not found", 404);

  const [fromId, toId] = direction === "out" ? [id, otherId] : [otherId, id];
  const relation = await createRelation(
    fromId,
    toId,
    kind,
    auth.user?.id ?? null,
  );
  return NextResponse.json({ relation });
}

/** DELETE /api/library/documents/[id]/relations?relationId=… */
export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const relationId = req.nextUrl.searchParams.get("relationId");
  if (!relationId) return jsonError("relationId is required");
  const visible = await prisma.document.count({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
  });
  if (!visible) return jsonError("Document not found", 404);
  const { count } = await prisma.documentRelation.deleteMany({
    where: { id: relationId, OR: [{ fromId: id }, { toId: id }] },
  });
  if (!count) return jsonError("Link not found", 404);
  return NextResponse.json({ ok: true });
}
