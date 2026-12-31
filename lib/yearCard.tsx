import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import type { YearCover, YearInBooks } from "./yearInBooks";

/**
 * Renders the shareable "year in books" image (PNG) with next/og. Square
 * (1080×1080) suits most feeds; story (1080×1920) suits Instagram/Facebook
 * stories. Covers are fetched from Goodreads' CDN on the server and embedded,
 * so the PNG is self-contained.
 */

export type CardFormat = "square" | "story";

/** Covers that fit on each card (7×2 square, 6×3 story) */
export const MAX_COVERS: Record<CardFormat, number> = { square: 14, story: 18 };

const SIZES: Record<CardFormat, { width: number; height: number }> = {
  square: { width: 1080, height: 1080 },
  story: { width: 1080, height: 1920 },
};

const INK = "#fdf6ec";
const GOLD = "#f6c177";
const BACKGROUND =
  "linear-gradient(155deg, #141b34 0%, #2d1f55 50%, #6b2a59 100%)";
const MONTH_LETTERS = "JFMAMJJASOND".split("");

let fontsPromise: Promise<Buffer[]> | null = null;
function loadFonts() {
  fontsPromise ??= Promise.all(
    ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf"].map((file) =>
      readFile(path.join(process.cwd(), "public", "fonts", file)),
    ),
  ).catch((error) => {
    fontsPromise = null;
    throw error;
  });
  return fontsPromise;
}

/** Only Goodreads' own image hosts (the URLs come from the Goodreads sync) */
function isGoodreadsImage(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      protocol === "https:" &&
      /(^|\.)(gr-assets\.com|goodreads\.com|media-amazon\.com)$/.test(hostname)
    );
  } catch {
    return false;
  }
}

async function fetchImage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const type = res.headers.get("content-type")?.split(";")[0] ?? "";
    if (type !== "image/jpeg" && type !== "image/png") return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > 2_000_000) return null;
    return `data:${type};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}

/** A cover as a data URL: a mid-size rendition first, then the original */
async function coverData(url: string | null): Promise<string | null> {
  if (!url || !isGoodreadsImage(url)) return null;
  const sized = /\._S[XY]\d+_\./.test(url)
    ? url
    : url.replace(/(\.(?:jpe?g|png))$/i, "._SY400_$1");
  return (
    (sized !== url ? await fetchImage(sized) : null) ?? (await fetchImage(url))
  );
}

function Star({ size, color = GOLD }: { size: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"
        fill={color}
      />
    </svg>
  );
}

function hue(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

function Cover({
  cover,
  data,
  width,
}: {
  cover: YearCover;
  data: string | null;
  width: number;
}) {
  const height = Math.round(width * 1.5);
  const frame = {
    width,
    height,
    borderRadius: 10,
    boxShadow: "0 8px 20px rgba(0,0,0,0.35)",
  };
  if (data) {
    return (
      // biome-ignore lint/performance/noImgElement: rendered to PNG by next/og
      <img
        src={data}
        width={width}
        height={height}
        alt=""
        style={{ ...frame, objectFit: "cover" }}
      />
    );
  }
  const h = hue(cover.title);
  return (
    <div
      style={{
        ...frame,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: Math.round(width / 11),
        background: `linear-gradient(160deg, hsl(${h}, 45%, 42%), hsl(${(h + 40) % 360}, 50%, 24%))`,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          fontSize: Math.round(width / 7.5),
          fontWeight: 700,
          lineHeight: 1.15,
          display: "block",
          lineClamp: 5,
          overflow: "hidden",
        }}
      >
        {cover.title}
      </div>
      <div
        style={{
          fontSize: Math.round(width / 10),
          opacity: 0.8,
          display: "block",
          lineClamp: 2,
          overflow: "hidden",
        }}
      >
        {cover.author}
      </div>
    </div>
  );
}

function StatTile({
  value,
  label,
  big,
  star,
}: {
  value: string;
  label: string;
  big: number;
  star?: boolean;
}) {
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        padding: "20px 26px",
        borderRadius: 22,
        background: "rgba(255,255,255,0.09)",
        border: "1px solid rgba(255,255,255,0.12)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          fontSize: big,
          fontWeight: 700,
          lineHeight: 1.05,
        }}
      >
        {value}
        {star && (
          <div style={{ display: "flex", marginLeft: 10 }}>
            <Star size={Math.round(big * 0.75)} />
          </div>
        )}
      </div>
      <div style={{ fontSize: Math.round(big / 2.6), opacity: 0.75 }}>
        {label}
      </div>
    </div>
  );
}

function Fact({
  label,
  value,
  size,
}: {
  label: string;
  value: string;
  size: number;
}) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          fontSize: Math.round(size * 0.68),
          letterSpacing: 3,
          color: GOLD,
          textTransform: "uppercase",
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontSize: size,
          fontWeight: 700,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {value}
      </div>
    </div>
  );
}

function MonthChart({ months }: { months: number[] }) {
  const max = Math.max(1, ...months);
  const busiest = months.indexOf(max);
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div
        style={{
          fontSize: 24,
          letterSpacing: 3,
          color: GOLD,
          marginBottom: 14,
        }}
      >
        BOOKS BY MONTH
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          height: 190,
        }}
      >
        {months.map((n, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed 12 months
            key={i}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              width: 60,
            }}
          >
            <div style={{ fontSize: 22, opacity: n ? 0.9 : 0.4 }}>
              {String(n)}
            </div>
            <div
              style={{
                width: 44,
                height: Math.max(4, Math.round((n / max) * 140)),
                borderRadius: 8,
                marginTop: 6,
                background:
                  i === busiest && n ? GOLD : "rgba(255,255,255,0.32)",
              }}
            />
            <div style={{ fontSize: 22, marginTop: 8, opacity: 0.75 }}>
              {MONTH_LETTERS[i]}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Page totals only mean something when most books have a page count */
const showPages = (stats: YearInBooks) =>
  stats.pages > 0 && stats.pagesKnown >= stats.books * 0.6;

function facts(stats: YearInBooks) {
  const list: Array<{ label: string; value: string; long?: boolean }> = [];
  if (stats.topAuthor) {
    list.push({
      label: "Top author",
      value: stats.topAuthor.name,
    });
  }
  if (stats.busiestMonth) {
    list.push({
      label: "Busiest month",
      value: stats.busiestMonth.name,
    });
  }
  if (stats.longest && showPages(stats)) {
    list.push({
      label: "Longest book",
      value: `${stats.longest.title} · ${stats.longest.pages.toLocaleString("en-US")} pages`,
      long: true,
    });
  }
  if (showPages(stats)) {
    list.push({ label: "Five-star reads", value: String(stats.fiveStars) });
  }
  if (stats.rereads)
    list.push({ label: "Re-reads", value: String(stats.rereads) });
  list.push({ label: "Authors", value: String(stats.authors) });
  return list;
}

export async function renderYearCard(
  stats: YearInBooks,
  format: CardFormat,
): Promise<ImageResponse> {
  const story = format === "story";
  const { width, height } = SIZES[format];
  const pad = story ? 80 : 64;
  const columns = story ? 6 : 7;
  const gap = story ? 16 : 14;
  const maxCovers = MAX_COVERS[format];
  const coverWidth = Math.floor(
    (width - pad * 2 - gap * (columns - 1)) / columns,
  );
  const covers = stats.covers.slice(0, maxCovers);
  const [fonts, images] = await Promise.all([
    loadFonts(),
    Promise.all(covers.map((c) => coverData(c.imageUrl))),
  ]);

  const factList = facts(stats);
  const shownFacts = story
    ? factList.slice(0, 4)
    : factList.filter((f) => !f.long).slice(0, 3);
  const factRows = story
    ? [shownFacts.slice(0, 2), shownFacts.slice(2, 4)]
    : [shownFacts];
  const big = story ? 76 : 62;

  return new ImageResponse(
    <div
      style={{
        width,
        height,
        display: "flex",
        flexDirection: "column",
        padding: pad,
        background: BACKGROUND,
        color: INK,
        fontFamily: "Liberation Sans",
      }}
    >
      <div
        style={{
          fontSize: story ? 36 : 30,
          letterSpacing: 6,
          color: GOLD,
          textTransform: "uppercase",
        }}
      >
        {`${stats.readerName}'s year in books`}
      </div>
      <div
        style={{
          fontSize: story ? 250 : 176,
          fontWeight: 700,
          lineHeight: 1,
          letterSpacing: -4,
          marginTop: story ? 6 : 2,
        }}
      >
        {String(stats.year)}
      </div>

      <div
        style={{
          display: "flex",
          gap: story ? 22 : 18,
          marginTop: story ? 40 : 26,
        }}
      >
        <StatTile
          value={String(stats.books)}
          label={stats.books === 1 ? "book" : "books"}
          big={big}
        />
        {showPages(stats) ? (
          <StatTile
            value={stats.pages.toLocaleString("en-US")}
            label="pages"
            big={big}
          />
        ) : (
          <StatTile
            value={String(stats.fiveStars)}
            label="five-star reads"
            big={big}
          />
        )}
        <StatTile
          value={stats.avgRating !== null ? stats.avgRating.toFixed(2) : "—"}
          label="average rating"
          big={big}
          star={stats.avgRating !== null}
        />
      </div>

      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          padding: story ? "40px 0" : "28px 0",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", gap }}>
          {covers.map((cover, i) => (
            <Cover
              key={`${cover.title}|${cover.author}`}
              cover={cover}
              data={images[i]}
              width={coverWidth}
            />
          ))}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: story ? 56 : 0,
        }}
      >
        {story && <MonthChart months={stats.months} />}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 28,
          }}
        >
          {factRows.map((row) => (
            <div
              key={row.map((f) => f.label).join("|")}
              style={{ display: "flex", gap: 32 }}
            >
              {row.map((f) => (
                <Fact
                  key={f.label}
                  label={f.label}
                  value={f.value}
                  size={story ? 36 : 28}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>,
    {
      width,
      height,
      fonts: [
        {
          name: "Liberation Sans",
          data: fonts[0],
          weight: 400,
          style: "normal",
        },
        {
          name: "Liberation Sans",
          data: fonts[1],
          weight: 700,
          style: "normal",
        },
      ],
      // Never reuse an old image: the numbers change with each sync and edit
      headers: { "Cache-Control": "no-store" },
    },
  );
}
