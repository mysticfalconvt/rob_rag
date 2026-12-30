import prisma from "../prisma";
import { matrixClient } from "./client";

/**
 * The account a Matrix room's messages go to, when the room is a direct
 * chat between the bot and exactly one person whose Matrix ID is explicitly
 * linked to an account. Anything else (group rooms, unknown or unlinked
 * members, the client being offline) returns null: treat it as shared, so
 * private documents are left out.
 */
export async function directRoomUserId(roomId: string): Promise<string | null> {
  try {
    const client = matrixClient.getClient();
    const room = client?.getRoom(roomId);
    if (!client || !room) return null;
    const botId = client.getUserId();
    const others = room
      .getJoinedMembers()
      .filter((m) => m.userId !== botId)
      .map((m) => m.userId);
    if (others.length !== 1) return null;
    const user = await prisma.authUser.findUnique({
      where: { matrixUserId: others[0] },
      select: { id: true, isActive: true },
    });
    return user?.isActive ? user.id : null;
  } catch {
    return null;
  }
}
