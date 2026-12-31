import type { Prisma } from "@prisma/client";
import { logActivity } from "../activity";
import prisma from "../prisma";
import { ingestDocument } from "./ingest";
import { loadVocabulary, normalizeName } from "./vocabulary";

/**
 * Import documents from Paperless-ngx into the library (to migrate off it).
 *
 * - Downloads each ORIGINAL file (not Paperless' archive copy) and re-runs the
 *   full pipeline with vision OCR forced.
 * - Paperless metadata (title, created date, correspondent, document type,
 *   tags) is passed to the tagger as hints, not copied: Paperless has
 *   hundreds of mostly machine-generated tags and types, and the library keeps
 *   small curated lists. Tags chosen in the preview are created as approved
 *   library tags first, so the tagger can use them.
 * - Notes, ASN, custom fields and the "added" date are copied as-is.
 * - Idempotent: documents already imported (sourceRef "paperless:<id>") are
 *   skipped, so it can be re-run until cutover. Old index rows for each
 *   document are removed once it is processed.
 */

export const PAPERLESS_IMPORT_JOB = "paperless.import";

interface PaperlessNote {
  note: string;
  created?: string;
}
interface PaperlessDoc {
  id: number;
  title: string;
  created: string | null;
  created_date?: string | null;
  added: string | null;
  correspondent: number | null;
  document_type: number | null;
  tags: number[];
  archive_serial_number: number | null;
  original_file_name: string | null;
  notes?: PaperlessNote[];
  custom_fields?: Array<{ field: number; value: unknown }>;
  mime_type?: string;
  deleted_at?: string | null;
}
interface Named {
  id: number;
  name: string;
}

export class PaperlessClient {
  constructor(
    private baseUrl: string,
    private token: string,
  ) {}

  static async fromSettings(): Promise<PaperlessClient> {
    const s = await prisma.settings.findFirst({
      select: {
        paperlessUrl: true,
        paperlessExternalUrl: true,
        paperlessApiToken: true,
      },
    });
    if (!s?.paperlessApiToken || !(s.paperlessUrl || s.paperlessExternalUrl)) {
      throw new Error("Paperless is not configured (Config → Paperless)");
    }
    // Paperless rejects requests whose Host is not in ALLOWED_HOSTS (400),
    // which happens for the internal IP URL; fall back to the external URL.
    const candidates = [s.paperlessUrl, s.paperlessExternalUrl].filter(
      (u): u is string => Boolean(u),
    );
    let lastError = "";
    for (const url of candidates) {
      const client = new PaperlessClient(
        url.replace(/\/+$/, ""),
        s.paperlessApiToken,
      );
      try {
        await client.json("/api/documents/?page_size=1");
        return client;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    throw new Error(`Cannot reach Paperless: ${lastError}`);
  }

  private async request(path: string): Promise<Response> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      headers: { Authorization: `Token ${this.token}` },
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      throw new Error(`Paperless ${res.status} for ${path}`);
    }
    return res;
  }

  async json<T = any>(path: string): Promise<T> {
    return (await this.request(path)).json() as Promise<T>;
  }

  /** Fetch every page of a list endpoint (builds page URLs itself). */
  async all<T>(endpoint: string, params = ""): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page < 1000; page++) {
      const data = await this.json<{ results: T[]; next: string | null }>(
        `/api/${endpoint}/?page_size=100&page=${page}${params}`,
      );
      out.push(...data.results);
      if (!data.next) break;
    }
    return out;
  }

  async downloadOriginal(
    id: number,
  ): Promise<{ buffer: Buffer; filename: string | null }> {
    const res = await this.request(
      `/api/documents/${id}/download/?original=true`,
    );
    const disposition = res.headers.get("content-disposition") || "";
    const m =
      disposition.match(/filename\*=UTF-8''([^;]+)/i) ||
      disposition.match(/filename="?([^";]+)"?/i);
    return {
      buffer: Buffer.from(await res.arrayBuffer()),
      filename: m ? decodeURIComponent(m[1]) : null,
    };
  }
}

export interface PaperlessCatalog {
  documents: PaperlessDoc[];
  tags: Map<number, string>;
  correspondents: Map<number, string>;
  documentTypes: Map<number, string>;
  customFields: Map<number, string>;
}

export async function loadCatalog(
  client: PaperlessClient,
): Promise<PaperlessCatalog> {
  const [documents, tags, correspondents, documentTypes, customFields] =
    await Promise.all([
      client.all<PaperlessDoc>(
        "documents",
        "&ordering=id&fields=id,title,created,created_date,added,correspondent,document_type,tags,archive_serial_number,original_file_name,notes,custom_fields,mime_type",
      ),
      client.all<Named>("tags"),
      client.all<Named>("correspondents"),
      client.all<Named>("document_types"),
      client.all<Named>("custom_fields"),
    ]);
  const toMap = (rows: Named[]) => new Map(rows.map((r) => [r.id, r.name]));
  return {
    documents: documents.filter((d) => !d.deleted_at),
    tags: toMap(tags),
    correspondents: toMap(correspondents),
    documentTypes: toMap(documentTypes),
    customFields: toMap(customFields),
  };
}

export interface ImportPlan {
  total: number;
  alreadyImported: number;
  toImport: number;
  documents: Array<{
    id: number;
    title: string;
    created: string | null;
    imported: boolean;
  }>;
  /** Paperless tags with usage, and a suggestion for each. */
  tags: Array<{
    name: string;
    variants?: string[];
    documentCount: number;
    suggestion: "keep" | "skip";
    reason: string;
  }>;
}

export async function planPaperlessImport(): Promise<ImportPlan> {
  const client = await PaperlessClient.fromSettings();
  const catalog = await loadCatalog(client);
  const imported = await importedIds();
  const vocab = await loadVocabulary();

  const usage = new Map<number, number>();
  for (const d of catalog.documents) {
    for (const t of d.tags) usage.set(t, (usage.get(t) ?? 0) + 1);
  }
  const typeNames = vocab.types.map((t) => normalizeName(t.name));
  const peopleNames = new Set(
    vocab.people.flatMap((p) => [p.name, ...p.aliases]).map(normalizeName),
  );
  const corrNames = new Set(
    [...catalog.correspondents.values()].map(normalizeName),
  );
  const existingTags = new Set(vocab.tags.map((t) => t.name.toLowerCase()));
  const SYSTEM_TAGS =
    /^(ai[- ]?processed|inbox|new|todo|to do|unprocessed|processed)$/i;
  // Spelling variants ("Tax Form", "TaxForm", "W-2", "W‑2") count as one tag
  const variantKey = (name: string) =>
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "");
  const groups = new Map<string, { names: string[]; count: number }>();
  for (const [id, name] of catalog.tags.entries()) {
    const key = variantKey(name);
    const g = groups.get(key) ?? { names: [], count: 0 };
    g.names.push(name);
    g.count += usage.get(id) ?? 0;
    groups.set(key, g);
  }
  const MAX_SUGGESTED = 15;
  const isTypeLike = (n: string) =>
    typeNames.some(
      (t) =>
        n === t ||
        new RegExp(`\\b${t}\\b`).test(n) ||
        new RegExp(`\\b${n}\\b`).test(t),
    );

  const tags = [...groups.values()]
    .map((g) => {
      // Prefer the most readable spelling (with spaces, ASCII)
      const name = [...g.names].sort(
        (a, b) =>
          Number(/[^\x20-\x7e]/.test(a)) - Number(/[^\x20-\x7e]/.test(b)) ||
          (b.match(/ /g)?.length ?? 0) - (a.match(/ /g)?.length ?? 0),
      )[0];
      const count = g.count;
      const n = normalizeName(name);
      let suggestion: "keep" | "skip" = "skip";
      let reason = "";
      if (count === 0) reason = "unused";
      else if (SYSTEM_TAGS.test(name.trim())) reason = "system tag";
      else if (/^\d{4}$/.test(name.trim()))
        reason = "is a year (dates are fields)";
      else if (peopleNames.has(n)) reason = "is a person";
      else if (corrNames.has(n)) reason = "is a correspondent";
      else if (isTypeLike(n)) reason = "overlaps a document type";
      else if (existingTags.has(name.toLowerCase())) {
        suggestion = "keep";
        reason = "already a library tag";
      } else if (count >= 4) {
        suggestion = "keep";
        reason = `used on ${count} documents`;
      } else reason = `only ${count} document${count === 1 ? "" : "s"}`;
      return {
        name,
        variants: g.names.length > 1 ? g.names : undefined,
        documentCount: count,
        suggestion,
        reason,
      };
    })
    .sort((a, b) => b.documentCount - a.documentCount);
  let kept = 0;
  for (const t of tags) {
    if (t.suggestion === "keep" && t.reason !== "already a library tag") {
      if (++kept > MAX_SUGGESTED) {
        t.suggestion = "skip";
        t.reason = `used on ${t.documentCount} documents (outside the top ${MAX_SUGGESTED})`;
      }
    }
  }

  const documents = catalog.documents.map((d) => ({
    id: d.id,
    title: d.title,
    created: d.created_date ?? d.created?.slice(0, 10) ?? null,
    imported: imported.has(d.id),
  }));
  const alreadyImported = documents.filter((d) => d.imported).length;
  return {
    total: documents.length,
    alreadyImported,
    toImport: documents.length - alreadyImported,
    documents,
    tags,
  };
}

/**
 * Paperless ids not to import again: already in the library, or imported
 * once and then deleted here (DeletedImport), e.g. a duplicate removed on
 * the Duplicates tab.
 */
async function importedIds(): Promise<Set<number>> {
  const [rows, deleted] = await Promise.all([
    prisma.document.findMany({
      where: { sourceRef: { startsWith: "paperless:" } },
      select: { sourceRef: true },
    }),
    prisma.deletedImport.findMany({
      where: { sourceRef: { startsWith: "paperless:" } },
      select: { sourceRef: true },
    }),
  ]);
  return new Set(
    [...rows, ...deleted].map((r) =>
      Number(r.sourceRef?.slice("paperless:".length)),
    ),
  );
}

export interface ImportOptions {
  /** Paperless tag names to create as approved library tags before importing. */
  keepTags?: string[];
  /** Import at most this many documents in this run. */
  limit?: number;
  /** Import only these Paperless ids. */
  ids?: number[];
}

export async function runPaperlessImport(
  options: ImportOptions,
  onProgress?: (fraction: number) => Promise<void>,
) {
  const client = await PaperlessClient.fromSettings();
  const catalog = await loadCatalog(client);
  const imported = await importedIds();

  for (const name of options.keepTags ?? []) {
    const clean = name.trim().toLowerCase();
    if (!clean) continue;
    await prisma.tag.upsert({
      where: { name: clean },
      update: { status: "approved" },
      create: { name: clean, status: "approved" },
    });
  }

  let queue = catalog.documents.filter((d) => !imported.has(d.id));
  if (options.ids?.length) {
    // Asked for by id: import even if it was deleted here before, unless
    // it's in the library right now
    const wanted = new Set(options.ids);
    const present = new Set(
      (
        await prisma.document.findMany({
          where: {
            sourceRef: { in: options.ids.map((id) => `paperless:${id}`) },
          },
          select: { sourceRef: true },
        })
      ).map((r) => Number(r.sourceRef?.slice("paperless:".length))),
    );
    queue = catalog.documents.filter(
      (d) => wanted.has(d.id) && !present.has(d.id),
    );
    await prisma.deletedImport.deleteMany({
      where: { sourceRef: { in: queue.map((d) => `paperless:${d.id}`) } },
    });
  }
  if (options.limit) queue = queue.slice(0, options.limit);

  const summary = {
    candidates: queue.length,
    queued: 0,
    duplicates: 0,
    errors: [] as string[],
  };

  for (let i = 0; i < queue.length; i++) {
    const d = queue[i];
    try {
      const { buffer, filename } = await client.downloadOriginal(d.id);
      const notes = (d.notes ?? [])
        .map((n) => n.note?.trim())
        .filter(Boolean)
        .join("\n\n");
      const custom: Record<string, unknown> = {};
      for (const cf of d.custom_fields ?? []) {
        if (cf.value === null || cf.value === undefined || cf.value === "")
          continue;
        custom[catalog.customFields.get(cf.field) ?? `field_${cf.field}`] =
          cf.value;
      }
      const tagNames = d.tags
        .map((t) => catalog.tags.get(t))
        .filter((t): t is string => Boolean(t));
      const { duplicate } = await ingestDocument({
        buffer,
        background: true,
        filename: d.original_file_name || filename || `paperless-${d.id}`,
        declaredMime: d.mime_type,
        source: "paperless",
        sourceRef: `paperless:${d.id}`,
        title: d.title,
        importedAt: d.added ? new Date(d.added) : undefined,
        forceOcr: true,
        legacyFilePath: `paperless://${d.id}`,
        extra: {
          notes: notes || null,
          asn: d.archive_serial_number,
          customFields: Object.keys(custom).length
            ? ({ paperless: custom } as Prisma.InputJsonValue)
            : undefined,
        },
        hints: {
          title: d.title,
          documentDate: d.created_date ?? d.created?.slice(0, 10),
          correspondent:
            d.correspondent !== null
              ? catalog.correspondents.get(d.correspondent)
              : null,
          documentType:
            d.document_type !== null
              ? catalog.documentTypes.get(d.document_type)
              : null,
          tags: tagNames.length ? tagNames.join(", ") : null,
          // e.g. a "Family Member" field naming who the document is for
          ...Object.fromEntries(
            Object.entries(custom)
              .filter(([, v]) => typeof v !== "object" || Array.isArray(v))
              .map(([k, v]) => [
                `custom field "${k}"`,
                Array.isArray(v) ? v.join(", ") : String(v),
              ]),
          ),
        },
      });
      if (duplicate) summary.duplicates++;
      else summary.queued++;
    } catch (error) {
      summary.errors.push(
        `paperless:${d.id} (${d.title}): ${error instanceof Error ? error.message : error}`,
      );
    }
    await onProgress?.((i + 1) / queue.length);
  }
  await logActivity({
    action: "import.paperless",
    targetType: "import",
    summary: `Paperless import finished: ${summary.queued} new, ${summary.duplicates} already present, ${summary.errors.length} error(s)`,
    metadata: {
      queued: summary.queued,
      duplicates: summary.duplicates,
      errors: summary.errors.length,
    },
  });
  return summary;
}
