import { NextResponse } from "next/server";

// The service worker (public/sw.js) normally intercepts share-target POSTs.
// This only runs if it isn't installed yet, e.g. the very first share right
// after installing the app. Send the user to the documents page with a hint.
export async function POST(req: Request) {
  return NextResponse.redirect(
    new URL("/documents?shared=retry", req.url),
    303,
  );
}
