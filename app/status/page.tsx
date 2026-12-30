"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import StatusConnections from "@/components/StatusConnections";
import AttentionCard from "@/components/AttentionCard";
import StatisticsCard, { type IndexSource } from "@/components/StatisticsCard";
import ReindexCard from "@/components/ReindexCard";
import ScanCard from "@/components/ScanCard";
import DataSyncCard from "@/components/DataSyncCard";
import HealthChecksCard from "@/components/HealthChecksCard";
import styles from "./page.module.css";

interface GoodreadsUserStatus {
  id: string;
  name: string;
  email?: string;
  bookCount: number;
  lastSyncedAt?: string;
}

interface SystemStatus {
  postgres: "connected" | "disconnected";
  lmStudio: "connected" | "disconnected";
  paperless: "connected" | "disconnected" | "not_configured" | "disabled";
  paperlessEnabled?: boolean;
  storage: "configured" | "not_configured";
  goodreads: "connected" | "not_configured";
  goodreadsUsers?: GoodreadsUserStatus[];
  index: IndexSource[];
  totalChunks: number;
  queue: {
    queued: number;
    running: number;
    failedRecently: { type: string; lastError: string | null; updatedAt: string }[];
  };
  failedFiles: { filePath: string; source: string; lastIndexed: string | null }[];
  dailySyncTime?: string;
  dailySyncLastRun?: string;
  dailySyncLastStatus?: string;
  dailySyncLastError?: string;
  config: {
    embeddingModel: string;
    chatModel: string;
    visionModel: string | null;
  };
}

export default function StatusPage() {
  const { isAdmin } = useAuth();
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isReindexing, setIsReindexing] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);

  const fetchStatus = async () => {
    try {
      const res = await fetch("/api/status");
      if (res.ok) {
        const data = await res.json();
        setStatus(data);
      }
    } catch (error) {
      console.error("Error fetching status:", error);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus();
    const interval = setInterval(fetchStatus, 10000);
    return () => clearInterval(interval);
  }, []);

  const handleReindexSource = async (source: string, label: string) => {
    if (
      !confirm(`Reindex all ${label} documents? This may take a few minutes.`)
    ) {
      return;
    }

    setIsReindexing(source);
    try {
      const res = await fetch("/api/reindex/source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source }),
      });

      if (res.ok) {
        const data = await res.json();
        alert(`✅ ${data.message}`);
        await fetchStatus();
      } else {
        const error = await res.json();
        alert(`❌ Reindex failed: ${error.details || error.error}`);
      }
    } catch (error) {
      console.error("Error reindexing:", error);
      alert("❌ Failed to reindex");
    } finally {
      setIsReindexing(null);
    }
  };

  const handleScanSource = async (source: string, label: string) => {
    setIsScanning(source);
    try {
      const res = await fetch("/api/scan/source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source }),
      });

      if (res.ok) {
        const data = await res.json();
        alert(`✅ ${data.message}`);
        await fetchStatus();
      } else {
        const error = await res.json();
        alert(`❌ Scan failed: ${error.details || error.error}`);
      }
    } catch (error) {
      console.error("Error scanning:", error);
      alert("❌ Failed to scan");
    } finally {
      setIsScanning(null);
    }
  };

  const handleScanAll = async () => {
    setIsScanning("all");
    try {
      const res = await fetch("/api/scan", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        alert(
          `✅ Scan complete!\nNotes & files: ${data.localIndexed} indexed, ${data.localDeleted} removed\nPaperless: ${data.paperlessIndexed} indexed, ${data.paperlessDeleted} removed`,
        );
        await fetchStatus();
      } else {
        alert("❌ Scan failed");
      }
    } catch (error) {
      console.error("Error scanning:", error);
      alert("❌ Failed to scan");
    } finally {
      setIsScanning(null);
    }
  };

  const handleForceReindexAll = async () => {
    const confirmed = confirm(
      "⚠️ Rebuild index\n\n" +
        "This clears the notes, files, Paperless and Goodreads index and rebuilds it from scratch. Library documents and calendar events are kept.\n" +
        "This may take several minutes depending on the number of files.\n\n" +
        "Are you sure you want to continue?",
    );

    if (!confirmed) return;

    setIsScanning("reindex");
    try {
      const res = await fetch("/api/reindex", { method: "POST" });
      if (res.ok) {
        await fetchStatus();
        alert("✅ Re-indexing complete!");
      } else {
        alert("❌ Re-indexing failed. Check console for details.");
      }
    } catch (error) {
      console.error("Error force re-indexing:", error);
      alert("❌ Re-indexing failed. Check console for details.");
    } finally {
      setIsScanning(null);
    }
  };

  const handleSaveSyncTime = async (time: string) => {
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dailySyncTime: time }),
      });

      if (res.ok) {
        await fetchStatus();
        alert("✅ Sync schedule saved!");
      } else {
        alert("❌ Failed to save sync schedule");
      }
    } catch (error) {
      console.error("Error saving sync schedule:", error);
      alert("❌ Failed to save sync schedule");
    }
  };

  const handleSyncNow = async () => {
    setIsSyncing(true);
    try {
      const res = await fetch("/api/sync/all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      if (res.ok) {
        const data = await res.json();
        let message = "✅ Sync complete!\n\n";

        if (data.calendar !== undefined) {
          message += `Calendar: ${data.calendar} events indexed\n`;
        }
        if (data.goodreads !== undefined) {
          message += `Goodreads: ${data.goodreads} books indexed\n`;
        }
        if (data.paperless !== undefined) {
          message += `Paperless: ${data.paperless} documents indexed\n`;
        }

        alert(message);
        await fetchStatus();
      } else {
        const error = await res.json();
        alert(`❌ Sync failed: ${error.details || error.error}`);
      }
    } catch (error) {
      console.error("Error syncing:", error);
      alert("❌ Failed to sync");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleRetryFiles = async () => {
    setIsReindexing("failed");
    try {
      const res = await fetch("/api/reindex/source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "failed" }),
      });
      const data = await res.json();
      alert(res.ok ? `✅ ${data.message}` : `❌ ${data.details || data.error}`);
      await fetchStatus();
    } catch {
      alert("❌ Retry failed");
    } finally {
      setIsReindexing(null);
    }
  };

  if (isLoading) return <div className={styles.loading}>Loading status...</div>;
  if (!status)
    return <div className={styles.error}>Failed to load status.</div>;

  const count = (key: string) => status.index.find((s) => s.key === key)?.items;

  return (
    <div className={styles.container}>
      <h1 className={styles.title}>System Status</h1>

      <div className={styles.grid}>
        <HealthChecksCard />
        <StatusConnections
          status={{
            postgres: status.postgres,
            lmStudio: status.lmStudio,
            paperless: status.paperless,
            goodreads: status.goodreads,
            goodreadsUsers: status.goodreadsUsers,
            storage: status.storage,
            models: status.config,
          }}
        />

        <StatisticsCard index={status.index} totalChunks={status.totalChunks} />

        <AttentionCard
          queue={status.queue}
          failedFiles={status.failedFiles}
          isAdmin={isAdmin}
          onRetryFiles={handleRetryFiles}
          retrying={isReindexing === "failed"}
        />

        {isAdmin && (
          <>
            <ScanCard
              files={count("files")}
              paperlessDocuments={count("paperless")}
              paperlessEnabled={status.paperlessEnabled}
              goodreadsBooks={count("goodreads")}
              isScanning={isScanning}
              onScanSource={handleScanSource}
              onScanAll={handleScanAll}
              onForceReindexAll={handleForceReindexAll}
            />

            <ReindexCard
              documents={count("document")}
              files={count("files")}
              paperlessDocuments={count("paperless")}
              paperlessEnabled={status.paperlessEnabled}
              goodreadsBooks={count("goodreads")}
              calendarEvents={count("google-calendar")}
              isReindexing={isReindexing}
              onReindexSource={handleReindexSource}
            />

            <div className={styles.fullWidth}>
              <DataSyncCard
                dailySyncTime={status.dailySyncTime || null}
                lastRun={status.dailySyncLastRun ? new Date(status.dailySyncLastRun) : null}
                lastStatus={status.dailySyncLastStatus || null}
                lastError={status.dailySyncLastError || null}
                onSave={handleSaveSyncTime}
                onSyncNow={handleSyncNow}
                isSaving={false}
                isSyncing={isSyncing}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
