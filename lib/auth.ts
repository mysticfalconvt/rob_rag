import type { OidcIdentity } from "./oidc";
import prisma from "./prisma";

/**
 * Validate email format
 */
export function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

/**
 * Create a new user. Users sign in through Authentik; a pre-created user is
 * linked to their Authentik account by email on first login.
 */
export async function createUser(data: {
  email: string;
  name: string;
  role?: "admin" | "user";
  createdBy?: string;
  authSubject?: string;
}) {
  const { email, name, role = "user", createdBy, authSubject } = data;

  // Validate email
  if (!isValidEmail(email)) {
    throw new Error("Invalid email format");
  }

  // Check if user already exists
  const existingUser = await prisma.authUser.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
  });

  if (existingUser) {
    throw new Error("User with this email already exists");
  }

  // Create user
  const user = await prisma.authUser.create({
    data: {
      email,
      name,
      role,
      createdBy,
      authSubject,
    },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  // Auto-create a tag for this user (lowercase, approved)
  try {
    const tagName = name.toLowerCase().trim();
    await prisma.tag.upsert({
      where: { name: tagName },
      update: {}, // If tag exists, don't update it
      create: {
        name: tagName,
        status: "approved", // User tags are auto-approved
        color: "#2196f3", // Blue color for user tags
      },
    });
    console.log(`Created user tag: ${tagName}`);
  } catch (error) {
    console.error("Error creating user tag:", error);
    // Don't fail user creation if tag creation fails
  }

  return user;
}

/**
 * Find or provision the local user for an Authentik identity.
 *
 * Matching order: Authentik subject (stable id), then email for a local user
 * not yet linked to any Authentik account. Returns null when the user is
 * inactive or auto-provisioning is disabled and no match exists.
 */
export async function resolveOidcUser(identity: OidcIdentity) {
  const select = {
    id: true,
    email: true,
    name: true,
    role: true,
    isActive: true,
  } as const;

  let user = await prisma.authUser.findUnique({
    where: { authSubject: identity.sub },
    select,
  });

  if (!user) {
    const byEmail = await prisma.authUser.findFirst({
      where: {
        email: { equals: identity.email, mode: "insensitive" },
        authSubject: null,
      },
      select,
    });
    if (byEmail) {
      user = await prisma.authUser.update({
        where: { id: byEmail.id },
        data: { authSubject: identity.sub },
        select,
      });
      console.log(`[Auth] Linked ${user.email} to Authentik subject`);
    }
  }

  if (!user) {
    if (process.env.AUTHENTIK_AUTO_PROVISION === "false") return null;
    const adminCount = await prisma.authUser.count({
      where: { role: "admin" },
    });
    const isBootstrapAdmin =
      adminCount === 0 ||
      (!!process.env.ADMIN_EMAIL &&
        process.env.ADMIN_EMAIL.toLowerCase() === identity.email.toLowerCase());
    user = await createUser({
      email: identity.email,
      name: identity.name,
      role: isBootstrapAdmin ? "admin" : "user",
      authSubject: identity.sub,
    });
    console.log(
      `[Auth] Provisioned ${user.email} (${user.role}) from Authentik`,
    );
  }

  if (!user.isActive) return null;

  // Keep role and email in sync with Authentik
  const updates: { role?: string; email?: string } = {};
  const adminGroup = process.env.AUTHENTIK_ADMIN_GROUP;
  if (adminGroup) {
    const role = identity.groups.includes(adminGroup) ? "admin" : "user";
    if (role !== user.role) updates.role = role;
  }
  if (identity.email.toLowerCase() !== user.email.toLowerCase()) {
    const taken = await prisma.authUser.findFirst({
      where: { email: { equals: identity.email, mode: "insensitive" } },
      select: { id: true },
    });
    if (!taken) updates.email = identity.email;
  }
  if (Object.keys(updates).length > 0) {
    user = await prisma.authUser.update({
      where: { id: user.id },
      data: updates,
      select,
    });
  }

  return user;
}

/**
 * Check if a user is an admin
 */
export function isAdmin(user: { role: string }): boolean {
  return user.role === "admin";
}

/**
 * Get user by ID
 */
export async function getUserById(userId: string) {
  const user = await prisma.authUser.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      userName: true,
      userBio: true,
      userPreferences: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  return user;
}

/**
 * Update user profile
 */
export async function updateUserProfile(
  userId: string,
  data: {
    name?: string;
    userName?: string;
    userBio?: string;
    userPreferences?: any;
  },
) {
  const updateData: any = {};

  if (data.name !== undefined) updateData.name = data.name;
  if (data.userName !== undefined) updateData.userName = data.userName;
  if (data.userBio !== undefined) updateData.userBio = data.userBio;
  if (data.userPreferences !== undefined) {
    updateData.userPreferences = JSON.stringify(data.userPreferences);
  }

  const user = await prisma.authUser.update({
    where: { id: userId },
    data: updateData,
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      userName: true,
      userBio: true,
      userPreferences: true,
      updatedAt: true,
    },
  });

  return user;
}
