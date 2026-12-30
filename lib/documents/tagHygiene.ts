import prisma from "../prisma";
import { cosineSimilarity, embedTexts } from "./llm";
import { isRedundantTag, loadVocabulary } from "./vocabulary";

const DUPLICATE_SIMILARITY = 0.86;
const APPROVE_MIN_DOCUMENTS = 3;

export interface TagRef {
  id: string;
  name: string;
  status: string;
  libraryCount: number;
  fileCount: number;
}

export interface TagSuggestions {
  /** Tags that only repeat a type, sender or person, or are junk. */
  redundant: TagRef[];
  /** Pending tags the tagger keeps proposing. */
  approve: TagRef[];
  /** Near-duplicate pairs: merge `from` into `into`. */
  merge: Array<{ from: TagRef; into: TagRef; similarity: number }>;
  /** Tags nothing uses any more. */
  unused: TagRef[];
}

/**
 * Suggestions for keeping the tag list small: everything here is advisory and
 * applied by the user through the normal tag endpoints.
 */
export async function getTagSuggestions(): Promise<TagSuggestions> {
  const [vocab, rows] = await Promise.all([
    loadVocabulary(),
    prisma.tag.findMany({
      select: {
        id: true,
        name: true,
        status: true,
        _count: { select: { documentAssignments: true, documentTags: true } },
      },
      orderBy: { name: "asc" },
    }),
  ]);
  const tags: TagRef[] = rows.map((t) => ({
    id: t.id,
    name: t.name,
    status: t.status,
    libraryCount: t._count.documentAssignments,
    fileCount: t._count.documentTags,
  }));

  const redundant = tags.filter((t) => isRedundantTag(t.name, vocab));
  const redundantIds = new Set(redundant.map((t) => t.id));
  const usable = tags.filter((t) => !redundantIds.has(t.id));

  const approve = usable.filter(
    (t) => t.status === "pending" && t.libraryCount >= APPROVE_MIN_DOCUMENTS,
  );
  const unused = usable.filter(
    (t) => t.libraryCount === 0 && t.fileCount === 0,
  );

  const merge: TagSuggestions["merge"] = [];
  if (usable.length > 1 && usable.length <= 1500) {
    try {
      const vectors = await embedTexts(usable.map((t) => t.name));
      const merged = new Set<string>();
      for (let i = 0; i < usable.length; i++) {
        for (let j = i + 1; j < usable.length; j++) {
          const sim = cosineSimilarity(vectors[i], vectors[j]);
          if (sim < DUPLICATE_SIMILARITY) continue;
          const [a, b] = [usable[i], usable[j]];
          // Keep the approved / more used tag
          const score = (t: TagRef) =>
            (t.status === "approved" ? 1_000_000 : 0) +
            t.libraryCount * 10 +
            t.fileCount;
          const [into, from] = score(a) >= score(b) ? [a, b] : [b, a];
          if (merged.has(from.id)) continue;
          merged.add(from.id);
          merge.push({ from, into, similarity: Math.round(sim * 100) / 100 });
        }
      }
      merge.sort((x, y) => y.similarity - x.similarity);
    } catch (error) {
      console.warn("[Tags] Similarity check failed:", error);
    }
  }

  return { redundant, approve, merge, unused };
}
