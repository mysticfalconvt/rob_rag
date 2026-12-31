import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { createReminderTool, listRemindersTool, cancelReminderTool } from "./tools/reminderTool";
import { saveAssistantResponseTool } from "./tools/noteTool";
import { webSearchTool, deepResearchTool, isWebSearchToolAvailable, isDeepResearchToolAvailable } from "./tools/webSearchTool";
import { readWebpageTool } from "./tools/webReaderTool";
import { pastConversationsTool } from "./tools/pastConversationsTool";
import { localISODate, userTimeZone } from "./timezone";

/**
 * Generate utility tools for common operations like date/time calculations
 */
export function generateUtilityTools(): DynamicStructuredTool[] {
  const tools: DynamicStructuredTool[] = [
    createDateMathTool(),
    createReminderTool,
    listRemindersTool,
    cancelReminderTool,
    saveAssistantResponseTool,
  ];

  if (isWebSearchToolAvailable()) {
    tools.push(webSearchTool);
  }
  if (isDeepResearchToolAvailable()) {
    tools.push(deepResearchTool);
  }
  // Reading a page works without a search backend (links the user sends)
  tools.push(readWebpageTool, pastConversationsTool);

  return tools;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function readableDate(d: Date): string {
  return d.toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/** A YYYY-MM-DD (or "today") as a UTC-midnight Date, or null. */
function parseDay(value: string | undefined): Date | null {
  const raw = (value || "").trim().toLowerCase();
  const iso = !raw || raw === "today" ? localISODate() : raw;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00Z` : iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * One tool for date arithmetic (it replaced get_current_datetime,
 * calculate_date and calculate_date_difference: three schemas re-sent on
 * every model step for what is one small job). Today's date is already in the
 * system prompt, so the model rarely needs this at all.
 */
function createDateMathTool(): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: "date_math",
    description:
      "Date arithmetic: 'shift' a date by days/weeks/months/years (\"90 days from now\"), 'between' two dates (\"how many days until Christmas\"), or 'now' for the exact time in another time zone. Today's date is already in your instructions.",
    schema: z.object({
      operation: z.enum(["shift", "between", "now"]),
      date: z
        .string()
        .optional()
        .describe("YYYY-MM-DD; default today. For 'between', the first date."),
      amount: z
        .number()
        .int()
        .optional()
        .describe("For 'shift': how much; negative goes back in time"),
      unit: z.enum(["days", "weeks", "months", "years"]).optional(),
      otherDate: z
        .string()
        .optional()
        .describe("For 'between': the second date (default today)"),
      timezone: z
        .string()
        .optional()
        .describe("For 'now': IANA zone, e.g. Europe/London"),
    }),
    func: async ({ operation, date, amount, unit, otherDate, timezone }) => {
      try {
        if (operation === "now") {
          const tz = timezone || userTimeZone();
          const now = new Date();
          return `${now.toLocaleString("en-US", {
            timeZone: tz,
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
            second: "2-digit",
            timeZoneName: "short",
          })} (${tz})`;
        }

        const start = parseDay(date);
        if (!start) return `Couldn't read date "${date}". Use YYYY-MM-DD.`;

        if (operation === "shift") {
          if (amount === undefined || !unit) {
            return "For 'shift', give amount and unit.";
          }
          const result = new Date(start);
          if (unit === "days") result.setUTCDate(result.getUTCDate() + amount);
          if (unit === "weeks") result.setUTCDate(result.getUTCDate() + amount * 7);
          if (unit === "months" || unit === "years") {
            // Jan 31 + 1 month = Feb 28/29, not Mar 3
            const months = unit === "months" ? amount : amount * 12;
            const day = result.getUTCDate();
            result.setUTCDate(1);
            result.setUTCMonth(result.getUTCMonth() + months);
            const lastDay = new Date(
              Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
            ).getUTCDate();
            result.setUTCDate(Math.min(day, lastDay));
          }
          return `${start.toISOString().slice(0, 10)} ${amount >= 0 ? "+" : "−"} ${Math.abs(amount)} ${unit} = ${result.toISOString().slice(0, 10)} (${readableDate(result)})`;
        }

        const end = parseDay(otherDate);
        if (!end) return `Couldn't read date "${otherDate}". Use YYYY-MM-DD.`;
        const days = Math.round((end.getTime() - start.getTime()) / DAY_MS);
        const abs = Math.abs(days);
        // Whole calendar months/years, counted the way people do
        const [a, b] = days >= 0 ? [start, end] : [end, start];
        let months =
          (b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
          (b.getUTCMonth() - a.getUTCMonth());
        if (b.getUTCDate() < a.getUTCDate()) months--;
        return `From ${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)}: ${days} days${days < 0 ? " (the second date is earlier)" : ""} = ${Math.floor(abs / 7)} weeks ${abs % 7} days ≈ ${months} months ≈ ${Math.floor(months / 12)} years.`;
      } catch (error) {
        return `Date math failed: ${error instanceof Error ? error.message : "unknown error"}`;
      }
    },
  });
}
