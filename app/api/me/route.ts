import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import {
  autoLinkGoodreadsUsers,
  autoLinkUserToPerson,
  getMe,
} from "@/lib/people";
import { getSession } from "@/lib/session";

/**
 * GET /api/me — the signed-in user's household person and Goodreads profile,
 * for "Mine" filters and pages that open on the current person.
 *
 * Auto-linking (by first name, aliases and nicknames) runs once per session,
 * so a link an admin removes on purpose is not re-made on every request.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;

  try {
    const session = await getSession();
    if (session.isLoggedIn && !session.peopleLinkChecked) {
      await autoLinkUserToPerson(auth.user.id);
      await autoLinkGoodreadsUsers();
      session.peopleLinkChecked = true;
      await session.save();
    }
  } catch (error) {
    console.error("[Me] Auto-linking failed:", error);
  }

  const me = await getMe(auth.user.id);
  return NextResponse.json({
    user: {
      id: auth.user.id,
      name: auth.user.name,
      role: auth.user.role,
    },
    ...me,
  });
}
