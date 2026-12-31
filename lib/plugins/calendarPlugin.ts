import {
  DataSourcePlugin,
  DataSourceCapabilities,
  MetadataField,
  QueryParams,
  ToolDefinition,
  ScanResult,
} from "../dataSourceRegistry";
import { SearchResult } from "../retrieval";
import prisma from "../prisma";
import { syncCalendarEvents, indexCalendarEvents, getUpcomingEvents } from "../googleCalendar";
import {
  addDaysISO,
  formatDateOnly,
  formatLocal,
  isISODate,
  localISODate,
  parseToolDate,
  relativeRange,
} from "../timezone";

/** Tool-facing error for a date the model passed that we couldn't read. */
class BadDateError extends Error {}

/**
 * Google Calendar data source plugin
 */
export class CalendarPlugin implements DataSourcePlugin {
  name = "google-calendar";
  displayName = "Google Calendar";

  capabilities: DataSourceCapabilities = {
    supportsMetadataQuery: true,
    supportsSemanticSearch: true,
    supportsScanning: true,
    requiresAuthentication: true,
  };

  getMetadataSchema(): MetadataField[] {
    return [
      {
        name: "eventTitle",
        displayName: "Event Title",
        type: "string",
        queryable: true,
        filterable: true,
        description: "Title of the calendar event",
      },
      {
        name: "eventStartTime",
        displayName: "Start Time",
        type: "date",
        queryable: true,
        filterable: true,
        description: "Event start time",
      },
      {
        name: "eventEndTime",
        displayName: "End Time",
        type: "date",
        queryable: true,
        filterable: true,
        description: "Event end time",
      },
      {
        name: "eventLocation",
        displayName: "Location",
        type: "string",
        queryable: true,
        filterable: true,
        description: "Event location",
      },
      {
        name: "eventAttendees",
        displayName: "Attendees",
        type: "string",
        queryable: true,
        filterable: true,
        description: "Event attendees (comma-separated)",
      },
      {
        name: "calendarName",
        displayName: "Calendar Name",
        type: "string",
        queryable: true,
        filterable: true,
        description: "Name of the calendar",
      },
    ];
  }

  async queryByMetadata(params: QueryParams): Promise<SearchResult[]> {
    const limit = params.limit && params.limit > 0 ? Math.min(params.limit, 500) : 200;

    const where: any = {
      source: this.name,
    };

    // Date range filtering. Bare YYYY-MM-DD dates cover the whole local day
    // (so startDate = endDate = one day works), and phrases like "last week"
    // are understood. A date we can't read is an error the model can fix,
    // not a silent "0 events".
    if (params.startDate || params.endDate) {
      const start = parseToolDate(params.startDate, "start");
      const end = parseToolDate(params.endDate ?? params.startDate, "end");
      if (params.startDate && !start) {
        throw new BadDateError(
          `Couldn't read startDate "${params.startDate}". Use YYYY-MM-DD (today is ${localISODate()}).`,
        );
      }
      if (params.endDate && !end) {
        throw new BadDateError(
          `Couldn't read endDate "${params.endDate}". Use YYYY-MM-DD (today is ${localISODate()}).`,
        );
      }
      where.eventStartTime = {};
      if (start) where.eventStartTime.gte = start.toISOString();
      if (end) where.eventStartTime.lte = end.toISOString();
    }

    const contains = (value: string) => ({
      contains: value,
      mode: "insensitive" as const,
    });
    if (params.location) where.eventLocation = contains(params.location);
    if (params.attendee) where.eventAttendees = contains(params.attendee);
    if (params.calendarName) where.calendarName = contains(params.calendarName);
    if (params.eventTitle) where.eventTitle = contains(params.eventTitle);

    try {
      const chunks = await prisma.documentChunk.findMany({
        where,
        take: limit,
        orderBy: { eventStartTime: "desc" },
      });

      return chunks.map((chunk) => ({
        content: chunk.content,
        metadata: {
          filePath: chunk.filePath,
          fileName: chunk.fileName,
          eventTitle: chunk.eventTitle || undefined,
          eventStartTime: chunk.eventStartTime || undefined,
          eventEndTime: chunk.eventEndTime || undefined,
          eventLocation: chunk.eventLocation || undefined,
          eventAttendees: chunk.eventAttendees || undefined,
          calendarName: chunk.calendarName || undefined,
        },
        score: 1.0,
      }));
    } catch (error) {
      console.error("[CalendarPlugin] Error querying by metadata:", error);
      throw error;
    }
  }

  getAvailableTools(): ToolDefinition[] {
    return [
      {
        name: "search_calendar_events",
        description:
          "Search past (and indexed future) calendar events by date range, person, place and/or title; filters combine. Returns an accurate count and the events with times.",
        parameters: [
          {
            name: "startDate",
            type: "string",
            required: false,
            description: "First day, YYYY-MM-DD (or 'last week', 'last month', 'this year'...)",
          },
          {
            name: "endDate",
            type: "string",
            required: false,
            description: "Last day, inclusive. Omit for a single day.",
          },
          {
            name: "attendee",
            type: "string",
            required: false,
            description: "Attendee name or email (partial match)",
          },
          {
            name: "location",
            type: "string",
            required: false,
            description: "Place (partial match)",
          },
          {
            name: "eventTitle",
            type: "string",
            required: false,
            description: "Words in the event title",
          },
          {
            name: "limit",
            type: "number",
            required: false,
            description: "Max results (default 200)",
          },
        ],
      },
      {
        name: "get_upcoming_events",
        description:
          "Live events from Google Calendar for a date range (default: the next 7 days). Use for today, tomorrow, this week, or any upcoming dates. For past events, or searching by person or place, use search_calendar_events.",
        parameters: [
          {
            name: "startDate",
            type: "string",
            required: false,
            description: "First day, YYYY-MM-DD (or 'today', 'tomorrow', 'this week', 'next week'). Defaults to today.",
          },
          {
            name: "endDate",
            type: "string",
            required: false,
            description: "Last day, inclusive, YYYY-MM-DD. Omit for a single day when startDate is set.",
          },
          {
            name: "days",
            type: "number",
            required: false,
            description: "Days to look ahead when no dates are given (default 7).",
          },
        ],
        hasCustomExecution: true,
      },
    ];
  }

  async scan(options?: any): Promise<ScanResult> {
    try {
      console.log("[CalendarPlugin] Starting calendar scan...");

      // Sync events from Google
      let syncError: string | null = null;
      const syncResult = await syncCalendarEvents().catch((error: unknown) => {
        syncError = error instanceof Error ? error.message : String(error);
        return { created: 0, updated: 0, removed: 0, total: 0 };
      });

      // Index events - ONLY new/changed events for efficiency
      const indexed = await indexCalendarEvents(true);

      return {
        indexed,
        updated: syncResult.updated,
        deleted: syncResult.removed,
        ...(syncError ? { errors: [syncError] } : {}),
      };
    } catch (error) {
      console.error("[CalendarPlugin] Error during scan:", error);
      return {
        indexed: 0,
        deleted: 0,
        errors: [error instanceof Error ? error.message : "Unknown error"],
      };
    }
  }

  async isConfigured(): Promise<boolean> {
    try {
      const settings = await prisma.settings.findUnique({
        where: { id: "singleton" },
      });

      return !!(
        settings?.googleClientId &&
        settings?.googleClientSecret &&
        settings?.googleAccessToken &&
        settings?.googleSyncEnabled
      );
    } catch (error) {
      console.error("[CalendarPlugin] Error checking configuration:", error);
      return false;
    }
  }

  /**
   * Custom tool execution for tools with special handling
   */
  async executeTool(toolName: string, params: QueryParams, originalQuery?: string): Promise<string> {
    if (toolName === "get_upcoming_events") {
      try {
        const events = await this.getUpcomingEventsRealtime({ ...params, query: originalQuery });

        if (events.length === 0) {
          return `No events found (${events.range}).`;
        }

        // Format events for LLM consumption
        const formattedEvents = events
          .map((event, index) => {
            let entry = `${index + 1}. **${event.title}**`;
            entry += `\n   📅 ${formatEventWhen(event.start, event.end)}`;

            if (event.location) {
              entry += `\n   📍 ${event.location}`;
            }

            if (event.attendees) {
              entry += `\n   👥 ${event.attendees}`;
            }

            if (event.calendarName) {
              entry += `\n   📆 ${event.calendarName}`;
            }

            return entry;
          })
          .join("\n\n");

        return `Found ${events.length} event${events.length > 1 ? "s" : ""} (${events.range}):\n\n${formattedEvents}`;
      } catch (error) {
        if (error instanceof BadDateError) return error.message;
        console.error("[CalendarPlugin] Error executing get_upcoming_events:", error);
        return `Error fetching upcoming events: ${error instanceof Error ? error.message : "Unknown error"}`;
      }
    }

    throw new Error(`Unknown tool: ${toolName}`);
  }

  /**
   * Special method to handle real-time upcoming events query
   * This bypasses the indexed database and queries Google API directly
   */
  async getUpcomingEventsRealtime(
    params: { startDate?: string; endDate?: string; days?: number; query?: string } = {},
  ) {
    const days = params.days && params.days > 0 ? Math.min(params.days, 90) : 7;

    // Explicit dates win. Only fall back to the words in the user's message
    // ("today", "tomorrow", "this week") when the model passed no dates.
    let startDate = params.startDate?.trim() || undefined;
    let endDate = params.endDate?.trim() || undefined;
    if (!startDate && !endDate && params.query) {
      const q = params.query.toLowerCase();
      const phrase = ["today", "tomorrow", "this week", "next week"].find((p) =>
        new RegExp(`\\b${p}\\b`).test(q),
      );
      const range = phrase ? relativeRange(phrase) : null;
      if (range) {
        startDate = range.start;
        endDate = range.end;
      }
    }

    // Normalise words ("tomorrow") into YYYY-MM-DD bounds.
    const toDay = (value: string | undefined, edge: "start" | "end") => {
      if (!value) return undefined;
      if (isISODate(value)) return value;
      const range = relativeRange(value.toLowerCase());
      if (range) return edge === "start" ? range.start : range.end;
      const parsed = parseToolDate(value, edge);
      if (!parsed) {
        throw new BadDateError(
          `Couldn't read ${edge === "start" ? "startDate" : "endDate"} "${value}". Use YYYY-MM-DD (today is ${localISODate()}).`,
        );
      }
      return localISODate(parsed);
    };
    const start = toDay(startDate, "start");
    let end = toDay(endDate, "end");
    if (start && !end) end = start;

    const events = start
      ? await getUpcomingEvents(days, start, end)
      : await getUpcomingEvents(days);
    const range = start
      ? start === end
        ? formatDateOnly(start)
        : `${formatDateOnly(start)} – ${formatDateOnly(end ?? start)}`
      : `next ${days} days`;

    // Format for LLM consumption
    const mapped = events
      .map((event) => {
        const startTime = event.start?.dateTime || event.start?.date;
        const endTime = event.end?.dateTime || event.end?.date;
        const attendees = event.attendees
          ? event.attendees.map((a: any) => a.displayName || a.email).join(", ")
          : "";

        return {
          title: event.summary || "(No title)",
          start: startTime as string,
          end: endTime as string | undefined,
          location: event.location || "",
          attendees,
          calendarName: event.calendarName,
          htmlLink: event.htmlLink,
        };
      })
      .sort((a, b) => eventSortKey(a.start) - eventSortKey(b.start));
    return Object.assign(mapped, { range });
  }
}

function eventSortKey(value: string): number {
  return isISODate(value)
    ? new Date(`${value}T00:00:00Z`).getTime()
    : new Date(value).getTime();
}

/**
 * Human "when" for a Google event, in household time. All-day events come as
 * bare dates (end is exclusive), which must not be shifted into the evening
 * before.
 */
export function formatEventWhen(start: string, end?: string): string {
  if (isISODate(start)) {
    const lastDay = end && isISODate(end) ? addDaysISO(end, -1) : start;
    return lastDay > start
      ? `${formatDateOnly(start)} – ${formatDateOnly(lastDay)} (all day)`
      : `${formatDateOnly(start)} (all day)`;
  }
  let text = formatLocal(start);
  if (end && end !== start) {
    const sameDay = localISODate(new Date(end)) === localISODate(new Date(start));
    text += ` – ${formatLocal(
      end,
      sameDay
        ? { hour: "numeric", minute: "2-digit" }
        : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
    )}`;
  }
  return text;
}

// Export singleton instance
export const calendarPlugin = new CalendarPlugin();
