import type { Prisma } from "@prisma/client";
import { enqueueJob } from "../jobs/queue";
import prisma from "../prisma";
import { INDEX_JOB } from "./constants";
import { VISIBILITY_HOUSEHOLD } from "./visibility";
import { normalizeName } from "./vocabulary";

/**
 * Learning from corrections.
 *
 * Two kinds of evidence, both coming from what users confirmed:
 *
 * 1. Correspondent profiles, computed from the data on demand: among a
 *    correspondent's documents that a person reviewed (needsReview=false) or
 *    whose field was confirmed, the usual document type, people and tags.
 *    Nothing is stored; confirming a document is the record.
 * 2. Correspondent corrections (CorrespondentCorrection rows), recorded when
 *    someone changes an AI-suggested sender: "the tagger said X, it was Y".
 *
 * Applied after the LLM step, deterministically, only to fields that are
 * still "suggested". Confirmed fields are never touched.
 */

/** A value needs this many confirmed documents agreeing… */
export const MIN_AGREEING_DOCS = 2;
/** …and this share of the confirmed documents for that field. */
export const MIN_SHARE = 0.6;
const MAX_TAGS = 4;
/** How many recent documents of a correspondent form its profile. */
const PROFILE_DOCS = 300;

type FieldStatus = Record<string, string>;

export interface LearnedValue {
  id: string;
  count: number;
  total: number;
}

export interface CorrespondentProfile {
  correspondentId: string;
  /** Most common confirmed type, if the evidence is good enough. */
  documentType: LearnedValue | null;
  /** All confirmed type ids seen (to keep a plausible AI choice). */
  seenTypeIds: Set<string>;
  people: LearnedValue[];
  tags: LearnedValue[];
}

export interface LearningChanges {
  correspondent: boolean;
  documentType: boolean;
  peopleAdded: number;
  tagsAdded: number;
}

const noChanges = (): LearningChanges => ({
  correspondent: false,
  documentType: false,
  peopleAdded: 0,
  tagsAdded: 0,
});

export const hasChanges = (c: LearningChanges) =>
  c.correspondent || c.documentType || c.peopleAdded > 0 || c.tagsAdded > 0;

function winners(counts: Map<string, number>, total: number): LearnedValue[] {
  return [...counts.entries()]
    .filter(([, n]) => n >= MIN_AGREEING_DOCS && n / total >= MIN_SHARE)
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => ({ id, count, total }));
}

/** Compute a correspondent's profile from its confirmed documents. */
export async function getCorrespondentProfile(
  correspondentId: string,
): Promise<CorrespondentProfile> {
  const docs = await prisma.document.findMany({
    // Private documents don't teach the tagger: a profile is applied to
    // everyone's documents and would hint at what they contain (e.g. who a
    // private letter from this sender was for).
    where: { correspondentId, visibility: VISIBILITY_HOUSEHOLD },
    orderBy: { importedAt: "desc" },
    take: PROFILE_DOCS,
    select: {
      needsReview: true,
      fieldStatus: true,
      documentTypeId: true,
      people: { select: { personId: true } },
      tags: {
        where: { tag: { status: "approved" } },
        select: { tagId: true },
      },
    },
  });

  const typeCounts = new Map<string, number>();
  const personCounts = new Map<string, number>();
  const tagCounts = new Map<string, number>();
  let typeTotal = 0;
  let peopleTotal = 0;
  let tagTotal = 0;
  for (const d of docs) {
    const fs = (d.fieldStatus as FieldStatus | null) ?? {};
    const ok = (field: string) => !d.needsReview || fs[field] === "confirmed";
    if (ok("documentType") && d.documentTypeId) {
      typeTotal++;
      typeCounts.set(
        d.documentTypeId,
        (typeCounts.get(d.documentTypeId) ?? 0) + 1,
      );
    }
    if (ok("people")) {
      peopleTotal++;
      for (const p of d.people) {
        personCounts.set(p.personId, (personCounts.get(p.personId) ?? 0) + 1);
      }
    }
    if (ok("tags")) {
      tagTotal++;
      for (const t of d.tags) {
        tagCounts.set(t.tagId, (tagCounts.get(t.tagId) ?? 0) + 1);
      }
    }
  }

  return {
    correspondentId,
    documentType: winners(typeCounts, typeTotal)[0] ?? null,
    seenTypeIds: new Set(typeCounts.keys()),
    people: winners(personCounts, peopleTotal),
    tags: winners(tagCounts, tagTotal),
  };
}

/**
 * Record that a document the tagger filed under `proposedName` was refiled
 * under `correspondentId` by a person.
 */
export async function recordCorrespondentCorrection(
  proposedName: string,
  correspondentId: string,
): Promise<void> {
  const key = normalizeName(proposedName);
  if (!key) return;
  const target = await prisma.correspondent.findUnique({
    where: { id: correspondentId },
    select: { name: true, aliases: true },
  });
  if (!target) return;
  if ([target.name, ...target.aliases].map(normalizeName).includes(key)) return;
  await prisma.correspondentCorrection.upsert({
    where: {
      proposedName_correspondentId: { proposedName: key, correspondentId },
    },
    update: { count: { increment: 1 } },
    create: { proposedName: key, correspondentId },
  });
}

/**
 * The correspondent people chose for documents proposed under one of these
 * names, if the corrections agree. A name that is itself an established
 * correspondent (it has reviewed documents) needs two corrections.
 */
export async function learnedCorrespondentFor(
  names: Array<string | null | undefined>,
): Promise<string | null> {
  const keys = [
    ...new Set(names.map((n) => (n ? normalizeName(n) : "")).filter(Boolean)),
  ];
  if (keys.length === 0) return null;
  const rows = await prisma.correspondentCorrection.findMany({
    where: { proposedName: { in: keys } },
  });
  if (rows.length === 0) return null;

  for (const key of keys) {
    const forKey = rows.filter((r) => r.proposedName === key);
    if (forKey.length === 0) continue;
    const total = forKey.reduce((s, r) => s + r.count, 0);
    const best = forKey.reduce((a, b) => (b.count > a.count ? b : a));
    if (best.count / total < 2 / 3) continue;
    if (best.count < MIN_AGREEING_DOCS) {
      // Is the proposed name a real, established correspondent?
      const all = await prisma.correspondent.findMany({
        select: { id: true, name: true, aliases: true },
      });
      const sameName = all
        .filter((c) => [c.name, ...c.aliases].map(normalizeName).includes(key))
        .map((c) => c.id);
      const established = sameName.length
        ? await prisma.document.count({
            where: { needsReview: false, correspondentId: { in: sameName } },
          })
        : 0;
      if (established > 0) continue;
    }
    return best.correspondentId;
  }
  return null;
}

/**
 * Apply learned evidence to one document's suggested fields.
 * - correspondent: remapped when the AI's proposal was corrected before
 * - document type: replaced by the correspondent's usual type, unless the
 *   AI's choice also appears among that correspondent's confirmed documents
 * - people: filled from the profile when the AI found nobody
 * - tags: the profile's usual tags are added (up to 4 in total)
 */
export async function applyLearnedProfile(
  documentId: string,
  options: {
    proposedCorrespondent?: string | null;
    profiles?: Map<string, CorrespondentProfile>;
  } = {},
): Promise<LearningChanges> {
  const changes = noChanges();
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    select: {
      correspondentId: true,
      documentTypeId: true,
      fieldStatus: true,
      correspondent: { select: { name: true } },
      people: { select: { personId: true } },
      tags: { select: { tagId: true } },
    },
  });
  if (!doc) return changes;
  const status: FieldStatus = {
    ...((doc.fieldStatus as FieldStatus | null) ?? {}),
  };
  const confirmed = (f: string) => status[f] === "confirmed";
  const data: Prisma.DocumentUncheckedUpdateInput = {};
  let correspondentId = doc.correspondentId;
  let orphanCandidate: string | null = null;

  if (!confirmed("correspondent")) {
    const learned = await learnedCorrespondentFor([
      options.proposedCorrespondent,
      doc.correspondent?.name,
    ]);
    if (learned && learned !== correspondentId) {
      orphanCandidate = correspondentId;
      correspondentId = learned;
      data.correspondentId = learned;
      status.correspondent = "suggested";
      changes.correspondent = true;
    }
  }
  if (!correspondentId) return changes;

  let profile = options.profiles?.get(correspondentId);
  if (!profile) {
    profile = await getCorrespondentProfile(correspondentId);
    options.profiles?.set(correspondentId, profile);
  }

  if (
    !confirmed("documentType") &&
    profile.documentType &&
    profile.documentType.id !== doc.documentTypeId &&
    !(doc.documentTypeId && profile.seenTypeIds.has(doc.documentTypeId))
  ) {
    data.documentTypeId = profile.documentType.id;
    status.documentType = "suggested";
    changes.documentType = true;
  }

  const newPeople: string[] = [];
  if (!confirmed("people") && doc.people.length === 0) {
    for (const p of profile.people) newPeople.push(p.id);
    if (newPeople.length) status.people = "suggested";
  }
  changes.peopleAdded = newPeople.length;

  const newTags: string[] = [];
  if (!confirmed("tags")) {
    const have = new Set(doc.tags.map((t) => t.tagId));
    for (const t of profile.tags) {
      if (have.size + newTags.length >= MAX_TAGS) break;
      if (!have.has(t.id)) newTags.push(t.id);
    }
    if (newTags.length) status.tags = "suggested";
  }
  changes.tagsAdded = newTags.length;

  if (!hasChanges(changes)) return changes;
  data.fieldStatus = status as Prisma.InputJsonValue;
  await prisma.$transaction([
    prisma.document.update({ where: { id: documentId }, data }),
    prisma.documentPerson.createMany({
      data: newPeople.map((personId) => ({
        documentId,
        personId,
        status: "suggested",
      })),
      skipDuplicates: true,
    }),
    prisma.documentTagAssignment.createMany({
      data: newTags.map((tagId) => ({
        documentId,
        tagId,
        status: "suggested",
      })),
      skipDuplicates: true,
    }),
  ]);

  // The tagger may have just created the wrong correspondent; drop it if
  // nothing uses it so it does not reappear in the tagger's known list.
  if (orphanCandidate) {
    await prisma.correspondent
      .deleteMany({
        where: {
          id: orphanCandidate,
          createdAt: { gte: new Date(Date.now() - 30 * 60_000) },
          documents: { none: {} },
          corrections: { none: {} },
          aliases: { isEmpty: true },
        },
      })
      .catch(() => {});
  }
  return changes;
}

export interface ReviewQueueLearningResult {
  examined: number;
  changed: number;
  correspondents: number;
  documentTypes: number;
  peopleAdded: number;
  tagsAdded: number;
}

/**
 * Apply learned profiles to every document still waiting for review.
 * Changed documents are re-indexed (their chunks embed the metadata).
 */
export async function applyLearningToReviewQueue(): Promise<ReviewQueueLearningResult> {
  const docs = await prisma.document.findMany({
    where: { needsReview: true, status: "ready" },
    select: { id: true },
    orderBy: { importedAt: "asc" },
  });
  const profiles = new Map<string, CorrespondentProfile>();
  const result: ReviewQueueLearningResult = {
    examined: docs.length,
    changed: 0,
    correspondents: 0,
    documentTypes: 0,
    peopleAdded: 0,
    tagsAdded: 0,
  };
  for (const { id } of docs) {
    const c = await applyLearnedProfile(id, { profiles });
    if (!hasChanges(c)) continue;
    result.changed++;
    if (c.correspondent) result.correspondents++;
    if (c.documentType) result.documentTypes++;
    result.peopleAdded += c.peopleAdded;
    result.tagsAdded += c.tagsAdded;
    await enqueueJob(
      INDEX_JOB,
      { documentId: id },
      { dedupeKey: `${INDEX_JOB}:${id}` },
    );
  }
  return result;
}
