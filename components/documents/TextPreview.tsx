import styles from "@/app/documents/documents.module.css";

/** Strip common Markdown so the preview reads like a page of text. */
function plain(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/, "")
        .replace(/[*_`~]+/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, 14);
}

function badge(mimeType: string, filename: string | null): string {
  const ext = filename?.split(".").pop()?.toUpperCase();
  if (ext && ext.length <= 4 && filename?.includes(".")) return ext;
  if (mimeType.includes("markdown")) return "MD";
  if (mimeType.includes("wordprocessing")) return "DOCX";
  if (mimeType.startsWith("text/")) return "TXT";
  return "DOC";
}

/** Page-style preview for documents without a page image (notes, text, Word). */
export default function TextPreview({
  title,
  excerpt,
  mimeType,
  filename,
}: {
  title: string;
  excerpt: string | null | undefined;
  mimeType: string;
  filename: string | null;
}) {
  const lines = plain(excerpt ?? "");
  const [first, ...rest] = lines;
  const heading = first ?? title;
  return (
    <div className={styles.textPreview} aria-hidden="true">
      <div className={styles.textPreviewHeading}>{heading}</div>
      {rest.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static, never reordered
        <p key={i}>{line}</p>
      ))}
      <span className={styles.textPreviewBadge}>
        {badge(mimeType, filename)}
      </span>
    </div>
  );
}
