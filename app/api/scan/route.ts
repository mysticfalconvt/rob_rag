import { NextRequest, NextResponse } from "next/server";
import { scanAllFiles } from "@/lib/indexer";
import { adminOnlyResponse } from "@/lib/session";

export async function POST(req: NextRequest) {
  try {
    // Admin only
    const denied = await adminOnlyResponse(req);
    if (denied) return denied;
    const result = await scanAllFiles();
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error scanning files:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
