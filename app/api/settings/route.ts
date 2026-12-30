import { type NextRequest, NextResponse } from "next/server";
import { logActivity } from "@/lib/activity";
import { config } from "@/lib/config";
import prisma from "@/lib/prisma";
import { requireAdmin, requireAuth } from "@/lib/session";

export async function GET(req: NextRequest) {
  try {
    // Require authentication to view settings
    await requireAuth(req);

    // Try to get settings from database
    const settings = await prisma.settings.findUnique({
      where: { id: "singleton" },
    });

    // If no settings exist, return defaults from env
    if (!settings) {
      return NextResponse.json({
        embeddingModel: config.EMBEDDING_MODEL_NAME,
        chatModel: config.CHAT_MODEL_NAME,
        fastChatModel: null,
        visionModel: null,
        embeddingModelDimension: 1024,
        isDefault: true,
        paperlessUrl: null,
        paperlessExternalUrl: null,
        paperlessEnabled: false,
        paperlessConfigured: false,
        portainerUrl: null,
        portainerEndpointId: 1,
        portainerEnabled: false,
        portainerConfigured: false,
        githubEnabled: false,
        githubConfigured: false,
        todoBaseUrl: null,
        todoEnabled: false,
        weatherEnabled: false,
        weatherDefaultLocation: null,
        weatherUnits: "imperial",
      });
    }

    return NextResponse.json({
      embeddingModel: settings.embeddingModel,
      chatModel: settings.chatModel,
      fastChatModel: settings.fastChatModel,
      visionModel: settings.visionModel,
      embeddingModelDimension: settings.embeddingModelDimension,
      isDefault: false,
      paperlessUrl: settings.paperlessUrl,
      paperlessExternalUrl: settings.paperlessExternalUrl,
      paperlessEnabled: settings.paperlessEnabled,
      paperlessConfigured: !!settings.paperlessApiToken,
      syncedFilesConfig: settings.syncedFilesConfig,
      dailySyncTime: settings.dailySyncTime,
      portainerUrl: settings.portainerUrl,
      portainerEndpointId: settings.portainerEndpointId || 1,
      portainerEnabled: settings.portainerEnabled,
      portainerConfigured: !!settings.portainerApiKey,
      githubEnabled: settings.githubEnabled,
      githubConfigured: !!settings.githubToken,
      todoBaseUrl: settings.todoBaseUrl,
      todoEnabled: settings.todoEnabled,
      weatherEnabled: settings.weatherEnabled,
      weatherDefaultLocation: settings.weatherDefaultLocation,
      weatherUnits: settings.weatherUnits || "imperial",
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error fetching settings:", error);
    return NextResponse.json(
      { error: "Failed to fetch settings" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    // Only admins can modify global settings
    const session = await requireAdmin(req);
    const body = await req.json();
    const {
      embeddingModel,
      chatModel,
      fastChatModel,
      visionModel,
      embeddingModelDimension,
      paperlessUrl,
      paperlessExternalUrl,
      paperlessApiToken,
      paperlessEnabled,
      syncedFilesConfig,
      dailySyncTime,
      portainerUrl,
      portainerApiKey,
      portainerEndpointId,
      portainerEnabled,
      githubToken,
      githubEnabled,
      todoBaseUrl,
      todoEnabled,
      weatherEnabled,
      weatherDefaultLocation,
      weatherUnits,
    } = body;

    // Validate Paperless URL if provided
    if (paperlessUrl) {
      try {
        new URL(paperlessUrl);
      } catch (_error) {
        return NextResponse.json(
          { error: "Invalid Paperless-ngx URL format" },
          { status: 400 },
        );
      }
    }

    // Validate Paperless External URL if provided
    if (paperlessExternalUrl) {
      try {
        new URL(paperlessExternalUrl);
      } catch (_error) {
        return NextResponse.json(
          { error: "Invalid Paperless-ngx External URL format" },
          { status: 400 },
        );
      }
    }

    // Validate Portainer URL if provided
    if (portainerUrl) {
      try {
        new URL(portainerUrl);
      } catch (_error) {
        return NextResponse.json(
          { error: "Invalid Portainer URL format" },
          { status: 400 },
        );
      }
    }

    // Validate Todo XP base URL if provided
    if (todoBaseUrl) {
      try {
        new URL(todoBaseUrl);
      } catch (_error) {
        return NextResponse.json(
          { error: "Invalid Todo XP URL format" },
          { status: 400 },
        );
      }
    }

    // Check if settings exist
    const existingSettings = await prisma.settings.findUnique({
      where: { id: "singleton" },
    });

    // Prepare update data - only include fields that are provided
    const updateData: any = {};

    if (embeddingModel !== undefined) {
      updateData.embeddingModel = embeddingModel;
    }
    if (chatModel !== undefined) {
      updateData.chatModel = chatModel;
    }
    if (fastChatModel !== undefined) {
      updateData.fastChatModel = fastChatModel || null;
    }
    if (visionModel !== undefined) {
      updateData.visionModel = visionModel || null;
    }
    if (embeddingModelDimension !== undefined) {
      updateData.embeddingModelDimension = embeddingModelDimension;
    }

    // Only update Paperless fields if they are provided
    if (paperlessUrl !== undefined) {
      updateData.paperlessUrl = paperlessUrl;
    }
    if (paperlessExternalUrl !== undefined) {
      updateData.paperlessExternalUrl = paperlessExternalUrl;
    }
    if (paperlessApiToken !== undefined) {
      updateData.paperlessApiToken = paperlessApiToken;
    }
    if (paperlessEnabled !== undefined) {
      updateData.paperlessEnabled = paperlessEnabled;
    }

    // Handle Portainer settings
    if (portainerUrl !== undefined) {
      updateData.portainerUrl = portainerUrl;
    }
    if (portainerApiKey !== undefined) {
      updateData.portainerApiKey = portainerApiKey;
    }
    if (portainerEndpointId !== undefined) {
      updateData.portainerEndpointId = portainerEndpointId;
    }
    if (portainerEnabled !== undefined) {
      updateData.portainerEnabled = portainerEnabled;
    }

    // Handle GitHub settings
    if (githubToken !== undefined) {
      updateData.githubToken = githubToken || null;
    }
    if (githubEnabled !== undefined) {
      updateData.githubEnabled = githubEnabled;
    }

    // Handle Todo XP settings
    if (todoBaseUrl !== undefined) {
      updateData.todoBaseUrl = todoBaseUrl || null;
    }
    if (todoEnabled !== undefined) {
      updateData.todoEnabled = todoEnabled;
    }

    // Handle Weather settings
    if (weatherEnabled !== undefined) {
      updateData.weatherEnabled = weatherEnabled;
    }
    if (weatherDefaultLocation !== undefined) {
      updateData.weatherDefaultLocation = weatherDefaultLocation || null;
    }
    if (weatherUnits !== undefined) {
      updateData.weatherUnits = weatherUnits;
    }

    // Handle sync settings
    if (syncedFilesConfig !== undefined) {
      updateData.syncedFilesConfig = syncedFilesConfig;
    }
    if (dailySyncTime !== undefined) {
      updateData.dailySyncTime = dailySyncTime;
    }

    let settings;
    if (existingSettings) {
      // Update existing settings
      settings = await prisma.settings.update({
        where: { id: "singleton" },
        data: updateData,
      });
    } else {
      // Create new settings - require embeddingModel and chatModel
      if (!embeddingModel || !chatModel) {
        return NextResponse.json(
          {
            error:
              "embeddingModel and chatModel are required for initial setup",
          },
          { status: 400 },
        );
      }
      settings = await prisma.settings.create({
        data: {
          id: "singleton",
          embeddingModel,
          chatModel,
          fastChatModel: fastChatModel || null,
          visionModel: visionModel || null,
          embeddingModelDimension: embeddingModelDimension || 1024,
          paperlessUrl: paperlessUrl || null,
          paperlessExternalUrl: paperlessExternalUrl || null,
          paperlessApiToken: paperlessApiToken || null,
          paperlessEnabled: paperlessEnabled || false,
        },
      });
    }

    // Keys only, never values (tokens and API keys are in here)
    await logActivity({
      userId: session.user.id,
      action: "settings.update",
      targetType: "settings",
      summary: "Changed app settings",
      metadata: {
        keys: Object.keys(body ?? {}).filter((k) => body[k] !== undefined),
      },
      req,
    });

    return NextResponse.json({
      embeddingModel: settings.embeddingModel,
      chatModel: settings.chatModel,
      fastChatModel: settings.fastChatModel,
      visionModel: settings.visionModel,
      embeddingModelDimension: settings.embeddingModelDimension,
      paperlessUrl: settings.paperlessUrl,
      paperlessExternalUrl: settings.paperlessExternalUrl,
      paperlessEnabled: settings.paperlessEnabled,
      paperlessConfigured: !!settings.paperlessApiToken,
      syncedFilesConfig: settings.syncedFilesConfig,
      dailySyncTime: settings.dailySyncTime,
      portainerUrl: settings.portainerUrl,
      portainerEndpointId: settings.portainerEndpointId || 1,
      portainerEnabled: settings.portainerEnabled,
      portainerConfigured: !!settings.portainerApiKey,
      githubEnabled: settings.githubEnabled,
      githubConfigured: !!settings.githubToken,
      todoBaseUrl: settings.todoBaseUrl,
      todoEnabled: settings.todoEnabled,
      weatherEnabled: settings.weatherEnabled,
      weatherDefaultLocation: settings.weatherDefaultLocation,
      weatherUnits: settings.weatherUnits || "imperial",
    });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "Unauthorized") {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (error.message.includes("Forbidden")) {
        return NextResponse.json(
          { error: "Forbidden: Admin access required" },
          { status: 403 },
        );
      }
    }
    console.error("Error updating settings:", error);
    return NextResponse.json(
      { error: "Failed to update settings" },
      { status: 500 },
    );
  }
}
