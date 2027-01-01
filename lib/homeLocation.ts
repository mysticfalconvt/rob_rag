import prisma from "@/lib/prisma";

/**
 * The household's home area, from Settings (the weather "Home location").
 * A bare US ZIP is turned into "Town, ST ZIP" once (the same lookup weather
 * uses), so the model and its searches know the place, not just a number.
 */
const resolved = new Map<string, string>();

async function placeForZip(zip: string): Promise<string | null> {
  try {
    const res = await fetch(`https://api.zippopotam.us/us/${zip}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const place = (await res.json())?.places?.[0];
    return place
      ? `${place["place name"]}, ${place["state abbreviation"]} ${zip}`
      : null;
  } catch {
    return null;
  }
}

export async function getHomeLocation(): Promise<string | null> {
  const settings = await prisma.settings
    .findUnique({
      where: { id: "singleton" },
      select: { weatherDefaultLocation: true },
    })
    .catch(() => null);
  const raw = settings?.weatherDefaultLocation?.trim();
  if (!raw) return null;
  const cached = resolved.get(raw);
  if (cached) return cached;
  const zip = /^(\d{5})(?:-\d{4})?$/.exec(raw);
  const place = zip ? await placeForZip(zip[1]) : null;
  // Don't cache a failed lookup: try again next time
  if (zip && !place) return raw;
  const value = place ?? raw;
  resolved.set(raw, value);
  return value;
}

/** One line for the prompt, kept short on purpose. */
export function homeLocationLine(home: string | null): string {
  return home
    ? `Home: ${home}. Local questions ("open today", "near me", events) mean near here unless a place is named.`
    : "";
}
