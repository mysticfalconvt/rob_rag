import prisma from "../prisma";
import type { AgentUserProfile } from "./types";

const USER_SELECT = {
  id: true,
  userName: true,
  userBio: true,
  userPreferences: true,
} as const;

function toProfile(user: {
  userName: string | null;
  userBio: string | null;
  userPreferences: string | null;
}): AgentUserProfile {
  return {
    userName: user.userName || null,
    userBio: user.userBio || null,
    userPreferences: user.userPreferences
      ? JSON.parse(user.userPreferences)
      : null,
  };
}

/**
 * Resolve a Matrix sender (MXID) to a real, stable AuthUser identity.
 *
 * Resolution order:
 *  1. An AuthUser explicitly linked to this MXID (`matrixUserId`) — the way the
 *     owner links their own account for full personalization.
 *  2. If the sender is in `matrixAllowedUsers`, fall back to the admin account
 *     (preserves the previous "allowed users use the owner's profile" behaviour).
 *  3. Otherwise auto-provision a per-sender AuthUser (role "matrix", inactive) so
 *     the sender gets a stable identity and conversations can be persisted with a
 *     valid foreign key instead of collapsing to a shared "system" user.
 */
export async function resolveMatrixIdentity(
  sender: string,
  displayName: string,
): Promise<{
  userId: string;
  userProfile: AgentUserProfile;
  /** True only for an account explicitly linked to this MXID: the only case
   * where the sender is known to be that person (private documents). */
  linked?: boolean;
}> {
  // 1. Explicit link
  const linked = await prisma.authUser.findUnique({
    where: { matrixUserId: sender },
    select: USER_SELECT,
  });
  if (linked) {
    return { userId: linked.id, userProfile: toProfile(linked), linked: true };
  }

  // 2. Allowed users -> owner/admin profile
  const isAllowed = (await readMatrixAllowedUsers()).includes(sender);
  if (isAllowed) {
    const admin = await prisma.authUser.findFirst({
      where: { role: "admin", isActive: true },
      orderBy: { createdAt: "asc" },
      select: USER_SELECT,
    });
    if (admin) {
      return { userId: admin.id, userProfile: toProfile(admin) };
    }
  }

  // 3. Auto-provision a per-sender identity
  try {
    const created = await prisma.authUser.create({
      data: {
        email: `matrix:${sender}`,
        name: displayName || sender,
        role: "matrix",
        isActive: false,
        userName: displayName || sender,
        userBio: `Matrix ID: ${sender}`,
        matrixUserId: sender,
      },
      select: USER_SELECT,
    });
    return { userId: created.id, userProfile: toProfile(created) };
  } catch {
    // Lost a provisioning race (unique constraint) — re-read.
    const existing = await prisma.authUser.findUnique({
      where: { matrixUserId: sender },
      select: USER_SELECT,
    });
    if (existing) {
      return { userId: existing.id, userProfile: toProfile(existing) };
    }
    throw new Error(`Failed to resolve Matrix identity for ${sender}`);
  }
}

async function readMatrixAllowedUsers(): Promise<string[]> {
  const settings = await prisma.settings.findUnique({
    where: { id: "singleton" },
    select: { matrixAllowedUsers: true },
  });
  if (!settings?.matrixAllowedUsers) return [];
  try {
    const allowed = JSON.parse(settings.matrixAllowedUsers);
    return Array.isArray(allowed) ? allowed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Whether the bot should listen to this Matrix sender at all (accept their
 * invites, answer their messages). Everyone else is ignored.
 *
 * A sender is authorized when ANY of these holds:
 *  - they are listed in the `matrixAllowedUsers` setting;
 *  - their MXID is linked (`AuthUser.matrixUserId`) to an active app user
 *    (role admin or user; auto-provisioned "matrix" stubs don't count);
 *  - the admin created a capability policy for them (Config → Matrix users).
 */
export async function isMatrixSenderAuthorized(
  sender: string,
): Promise<boolean> {
  if (!sender) return false;
  if ((await readMatrixAllowedUsers()).includes(sender)) return true;

  const linked = await prisma.authUser.findUnique({
    where: { matrixUserId: sender },
    select: { role: true, isActive: true },
  });
  if (linked?.isActive && (linked.role === "admin" || linked.role === "user")) {
    return true;
  }

  const policy = await prisma.matrixUserPolicy.findUnique({
    where: { matrixUserId: sender },
    select: { id: true },
  });
  return !!policy;
}

/**
 * Resolve the tool/data-source capabilities a Matrix sender is allowed to use.
 *
 * Returns:
 *  - `null`      -> allow everything: the sender is linked to an admin, or is
 *                   an authorized sender (allow-list / linked active user)
 *                   with no policy row.
 *  - `string[]`  -> the exhaustive list of permitted capability-group keys.
 *                   Unknown senders get `[]` (deny by default), and a corrupt
 *                   policy row also fails closed.
 *
 * Admins are never restricted (prevents the owner locking themselves out).
 */
export async function resolveMatrixCapabilities(
  sender: string,
): Promise<string[] | null> {
  // Admin bypass: a sender linked to an admin AuthUser always gets full access.
  const linked = await prisma.authUser.findUnique({
    where: { matrixUserId: sender },
    select: { role: true, isActive: true },
  });
  if (linked?.role === "admin" && linked.isActive) return null;

  const policy = await prisma.matrixUserPolicy.findUnique({
    where: { matrixUserId: sender },
    select: { allowedCapabilities: true },
  });
  if (policy) {
    try {
      const parsed = JSON.parse(policy.allowedCapabilities);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return []; // corrupt policy -> fail closed
    }
  }

  // No policy: trusted senders keep full access, everyone else gets nothing.
  return (await isMatrixSenderAuthorized(sender)) ? null : [];
}

export interface TaskIdentity {
  userId: string;
  userProfile: AgentUserProfile;
  allowedCapabilities: string[] | null;
  /** How the identity was chosen, for logs and execution metadata. */
  basis: "matrix_creator" | "user_creator" | "legacy_admin";
}

/**
 * Identity a scheduled task runs as.
 *
 *  - Created via a Matrix reminder: the creating sender's identity and Matrix
 *    capability policy. Refuses to run if that sender is no longer authorized.
 *  - Created by an app user (web): that user, with the Matrix policy of their
 *    linked MXID if they are not an admin. Refuses if the user is inactive.
 *  - Older tasks with no recorded creator: the admin, as before. (The web
 *    scheduler UI has always been admin-only; Matrix-created tasks never
 *    recorded their sender, so it can't be recovered.)
 */
export async function resolveScheduledTaskIdentity(task: {
  createdByUserId: string | null;
  createdByMatrixUserId: string | null;
}): Promise<TaskIdentity> {
  if (task.createdByMatrixUserId) {
    const sender = task.createdByMatrixUserId;
    if (!(await isMatrixSenderAuthorized(sender))) {
      throw new Error(
        `Reminder creator ${sender} is no longer allowed to use the bot`,
      );
    }
    const { userId, userProfile } = await resolveMatrixIdentity(sender, sender);
    return {
      userId,
      userProfile,
      allowedCapabilities: await resolveMatrixCapabilities(sender),
      basis: "matrix_creator",
    };
  }

  if (task.createdByUserId) {
    const user = await prisma.authUser.findUnique({
      where: { id: task.createdByUserId },
      select: {
        ...USER_SELECT,
        role: true,
        isActive: true,
        matrixUserId: true,
      },
    });
    if (!user || !user.isActive) {
      throw new Error("The user who created this task is no longer active");
    }
    const allowedCapabilities =
      user.role === "admin" || !user.matrixUserId
        ? null
        : await resolveMatrixCapabilities(user.matrixUserId);
    return {
      userId: user.id,
      userProfile: toProfile(user),
      allowedCapabilities,
      basis: "user_creator",
    };
  }

  const admin = await resolveScheduledIdentity();
  return { ...admin, allowedCapabilities: null, basis: "legacy_admin" };
}

/** Resolve the admin identity (fallback for tasks with no recorded creator). */
export async function resolveScheduledIdentity(): Promise<{
  userId: string;
  userProfile: AgentUserProfile;
}> {
  const admin = await prisma.authUser.findFirst({
    where: { role: "admin", isActive: true },
    orderBy: { createdAt: "asc" },
    select: USER_SELECT,
  });
  if (admin) {
    return { userId: admin.id, userProfile: toProfile(admin) };
  }
  throw new Error("No admin user found for scheduled task execution");
}
