"use client";

import { useEffect, useState } from "react";
import AssistantConfiguration from "@/components/AssistantConfiguration";
import ContextWindowSettings from "@/components/ContextWindowSettings";
import CustomOcrConfiguration from "@/components/CustomOcrConfiguration";
import EmailConfiguration from "@/components/EmailConfiguration";
import GithubConfiguration from "@/components/GithubConfiguration";
import GoodreadsIntegration from "@/components/GoodreadsIntegration";
import GoogleCalendarConfig from "@/components/GoogleCalendarConfig";
import MatrixConfiguration from "@/components/MatrixConfiguration";
import ModelConfiguration from "@/components/ModelConfiguration";
import PaperlessConfiguration from "@/components/PaperlessConfiguration";
import PortainerConfiguration from "@/components/PortainerConfiguration";
import PromptConfiguration from "@/components/PromptConfiguration";
import SyncedFilesConfiguration from "@/components/SyncedFilesConfiguration";
import TodoConfiguration from "@/components/TodoConfiguration";
import UserProfile from "@/components/UserProfile";
import WeatherConfiguration from "@/components/WeatherConfiguration";
import { useAuth } from "@/hooks/useAuth";
import styles from "./page.module.css";

/** Config sections shown in the left nav. Non-admins only see "profile". */
const TABS = [
  { key: "profile", label: "Profile", icon: "fa-user" },
  { key: "ai", label: "AI & Models", icon: "fa-robot" },
  { key: "documents", label: "Documents", icon: "fa-file-lines" },
  { key: "integrations", label: "Integrations", icon: "fa-plug" },
  { key: "matrix", label: "Matrix", icon: "fa-comments" },
] as const;

interface Settings {
  embeddingModel: string;
  chatModel: string;
  fastChatModel?: string | null;
  visionModel?: string | null;
  embeddingModelDimension: number;
  isDefault?: boolean;
  paperlessUrl: string | null;
  paperlessExternalUrl: string | null;
  paperlessEnabled: boolean;
  paperlessConfigured: boolean;
  customOcrEnabled: boolean;
  portainerUrl: string | null;
  portainerEndpointId: number;
  portainerEnabled: boolean;
  portainerConfigured: boolean;
  githubEnabled?: boolean;
  githubConfigured?: boolean;
  todoBaseUrl?: string | null;
  todoEnabled?: boolean;
  weatherEnabled?: boolean;
  weatherDefaultLocation?: string | null;
  weatherUnits?: string;
}

interface User {
  id: string;
  name: string;
  email: string | null;
  goodreadsSources: {
    id: string;
    rssFeedUrl: string;
    lastSyncedAt: string | null;
  } | null;
  _count: {
    goodreadsBooks: number;
  };
}

export default function ConfigPage() {
  const { isAdmin } = useAuth();
  const [activeTab, setActiveTab] = useState<string>("profile");
  const [isLoading, setIsLoading] = useState(true);
  const [embeddingModels, setEmbeddingModels] = useState<string[]>([]);
  const [chatModels, setChatModels] = useState<string[]>([]);
  const [visionModels, setVisionModels] = useState<string[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [selectedEmbeddingModel, setSelectedEmbeddingModel] = useState("");
  const [selectedChatModel, setSelectedChatModel] = useState("");
  const [selectedFastChatModel, setSelectedFastChatModel] = useState("");
  const [selectedVisionModel, setSelectedVisionModel] = useState("");
  const [customOcrEnabled, setCustomOcrEnabled] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Restore the active tab from the ?tab= query param on load. Done client-side
  // (rather than useSearchParams) to avoid the Suspense-boundary requirement.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t && TABS.some((tab) => tab.key === t)) setActiveTab(t);
  }, []);

  const [paperlessUrl, setPaperlessUrl] = useState("");
  const [paperlessExternalUrl, setPaperlessExternalUrl] = useState("");
  const [paperlessApiToken, setPaperlessApiToken] = useState("");
  const [paperlessEnabled, setPaperlessEnabled] = useState(false);
  const [isTesting, setIsTesting] = useState(false);

  const [portainerUrl, setPortainerUrl] = useState("");
  const [portainerEndpointId, setPortainerEndpointId] = useState(1);
  const [portainerApiKey, setPortainerApiKey] = useState("");
  const [portainerEnabled, setPortainerEnabled] = useState(false);
  const [isTestingPortainer, setIsTestingPortainer] = useState(false);
  const [githubToken, setGithubToken] = useState("");
  const [githubEnabled, setGithubEnabled] = useState(false);
  const [isTestingGithub, setIsTestingGithub] = useState(false);
  const [todoBaseUrl, setTodoBaseUrl] = useState("");
  const [todoEnabled, setTodoEnabled] = useState(false);
  const [isTestingTodo, setIsTestingTodo] = useState(false);
  const [weatherDefaultLocation, setWeatherDefaultLocation] = useState("");
  const [weatherUnits, setWeatherUnits] = useState("imperial");
  const [weatherEnabled, setWeatherEnabled] = useState(false);
  const [isTestingWeather, setIsTestingWeather] = useState(false);

  const [users, setUsers] = useState<User[]>([]);
  const [isLoadingUsers, setIsLoadingUsers] = useState(false);

  const [syncedFilesConfig, setSyncedFilesConfig] = useState<any>(null);

  const fetchModels = async () => {
    try {
      const res = await fetch("/api/models");
      if (res.ok) {
        const data = await res.json();
        const allModels = data.models || [];
        const embedModels = allModels.filter((model: string) =>
          model.toLowerCase().includes("embed"),
        );
        const chatModelsList = allModels.filter(
          (model: string) => !model.toLowerCase().includes("embed"),
        );
        // Vision models typically have "vision", "vl", "llava", "pixtral", "ocr" in their names
        const visionModelsList = allModels.filter((model: string) => {
          const lower = model.toLowerCase();
          return (
            lower.includes("vision") ||
            lower.includes("-vl") ||
            lower.includes("llava") ||
            lower.includes("pixtral") ||
            lower.includes("qwen2-vl") ||
            lower.includes("ocr") ||
            lower.includes("gemma")
          );
        });
        setEmbeddingModels(embedModels);
        setChatModels(chatModelsList);
        setVisionModels(visionModelsList);
      }
    } catch (error) {
      console.error("Error fetching models:", error);
    }
  };

  const fetchSettings = async () => {
    try {
      const res = await fetch("/api/settings");
      if (res.ok) {
        const data = await res.json();
        setSettings(data);
        setSelectedEmbeddingModel(data.embeddingModel);
        setSelectedChatModel(data.chatModel);
        setSelectedFastChatModel(data.fastChatModel || "");
        setSelectedVisionModel(data.visionModel || "");
        setCustomOcrEnabled(data.customOcrEnabled || false);
        setPaperlessUrl(data.paperlessUrl || "");
        setPaperlessExternalUrl(data.paperlessExternalUrl || "");
        setPaperlessEnabled(data.paperlessEnabled || false);

        setPortainerUrl(data.portainerUrl || "");
        setPortainerEndpointId(data.portainerEndpointId || 1);
        setPortainerEnabled(data.portainerEnabled || false);
        setGithubEnabled(data.githubEnabled || false);
        setTodoBaseUrl(data.todoBaseUrl || "");
        setTodoEnabled(data.todoEnabled || false);
        setWeatherDefaultLocation(data.weatherDefaultLocation || "");
        setWeatherUnits(data.weatherUnits || "imperial");
        setWeatherEnabled(data.weatherEnabled || false);

        // Load synced files config
        if (data.syncedFilesConfig) {
          try {
            setSyncedFilesConfig(JSON.parse(data.syncedFilesConfig));
          } catch (e) {
            console.error("Failed to parse syncedFilesConfig:", e);
            setSyncedFilesConfig(null);
          }
        } else {
          setSyncedFilesConfig(null);
        }
      }
    } catch (error) {
      console.error("Error fetching settings:", error);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchUsers = async () => {
    setIsLoadingUsers(true);
    try {
      const res = await fetch("/api/goodreads/users");
      if (res.ok) {
        const data = await res.json();
        setUsers(data);
      }
    } catch (error) {
      console.error("Error fetching users:", error);
    } finally {
      setIsLoadingUsers(false);
    }
  };

  useEffect(() => {
    fetchModels();
    fetchSettings();
    fetchUsers();
  }, []);

  const handleSaveSettings = async () => {
    if (!settings) return;

    const embeddingModelChanged =
      selectedEmbeddingModel !== settings.embeddingModel;

    if (embeddingModelChanged) {
      const confirmed = confirm(
        "⚠️ Warning: Changing Embedding Model\n\n" +
          "Changing the embedding model will require re-indexing ALL documents.\n" +
          "Different embedding models produce incompatible vector representations.\n\n" +
          "Afterwards, on the Status page under Reindex by Source, reindex every source:\n" +
          "Document library, Notes & files, Goodreads, Google Calendar (and Paperless if used).\n" +
          "Search results will be poor until that finishes.\n\n" +
          "Are you sure you want to continue?",
      );

      if (!confirmed) return;
    }

    setIsSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          embeddingModel: selectedEmbeddingModel,
          chatModel: selectedChatModel,
          fastChatModel: selectedFastChatModel || null,
          visionModel: selectedVisionModel || null,
          embeddingModelDimension: 1024,
          customOcrEnabled,
        }),
      });

      if (res.ok) {
        await fetchSettings();
        alert(
          "✅ Settings saved successfully!" +
            (embeddingModelChanged
              ? "\n\n⚠️ Remember to re-index all files!"
              : ""),
        );
      } else {
        alert("❌ Failed to save settings");
      }
    } catch (error) {
      console.error("Error saving settings:", error);
      alert("❌ Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestPaperlessConnection = async () => {
    if (!paperlessUrl) {
      alert("Please enter a Paperless-ngx URL");
      return;
    }

    setIsTesting(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          embeddingModel: selectedEmbeddingModel,
          chatModel: selectedChatModel,
          visionModel: selectedVisionModel || null,
          embeddingModelDimension: 1024,
          customOcrEnabled,
          paperlessUrl,
          paperlessExternalUrl: paperlessExternalUrl || undefined,
          paperlessApiToken: paperlessApiToken || undefined,
          paperlessEnabled: true,
        }),
      });

      if (res.ok) {
        const statusRes = await fetch("/api/status");
        if (statusRes.ok) {
          const statusData = await statusRes.json();
          if (statusData.paperless === "connected") {
            alert("✅ Connection successful!");
          } else {
            alert("❌ Connection failed. Please check your URL and API token.");
          }
        }
      } else {
        alert("❌ Failed to test connection");
      }
    } catch (error) {
      console.error("Error testing connection:", error);
      alert("❌ Failed to test connection");
    } finally {
      setIsTesting(false);
    }
  };

  const handleSavePaperlessSettings = async () => {
    setIsSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          embeddingModel: selectedEmbeddingModel,
          chatModel: selectedChatModel,
          visionModel: selectedVisionModel || null,
          embeddingModelDimension: 1024,
          customOcrEnabled,
          paperlessUrl: paperlessUrl || null,
          paperlessExternalUrl: paperlessExternalUrl || null,
          paperlessApiToken: paperlessApiToken || undefined,
          paperlessEnabled,
        }),
      });

      if (res.ok) {
        await fetchSettings();
        alert("✅ Paperless-ngx settings saved successfully!");
        setPaperlessApiToken("");
      } else {
        alert("❌ Failed to save settings");
      }
    } catch (error) {
      console.error("Error saving settings:", error);
      alert("❌ Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveOcrSettings = async () => {
    if (!selectedVisionModel) {
      alert("⚠️ Please select a vision model");
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          embeddingModel: selectedEmbeddingModel,
          chatModel: selectedChatModel,
          embeddingModelDimension: 1024,
          visionModel: selectedVisionModel || null,
          customOcrEnabled,
        }),
      });

      if (res.ok) {
        await fetchSettings();
        alert("✅ Vision model saved!");
      } else {
        alert("❌ Failed to save settings");
      }
    } catch (error) {
      console.error("Error saving settings:", error);
      alert("❌ Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddUser = async (name: string, email: string) => {
    try {
      const res = await fetch("/api/goodreads/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          email: email || null,
        }),
      });

      if (res.ok) {
        await fetchUsers();
        alert("✅ User added successfully!");
      } else {
        alert("❌ Failed to add user");
      }
    } catch (error) {
      console.error("Error adding user:", error);
      alert("❌ Failed to add user");
    }
  };

  const handleUploadCSV = async (userId: string, file: File) => {
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("userId", userId);

      const res = await fetch("/api/goodreads/upload-csv", {
        method: "POST",
        body: formData,
      });

      if (res.ok) {
        const data = await res.json();
        alert(
          `✅ CSV uploaded! Created: ${data.created}, Updated: ${data.updated}`,
        );
        await fetchUsers();
      } else {
        const error = await res.json();
        alert(`❌ Failed to upload CSV: ${error.details || error.error}`);
      }
    } catch (error) {
      console.error("Error uploading CSV:", error);
      alert("❌ Failed to upload CSV");
    }
  };

  const handleSaveSyncedFilesConfig = async (config: any) => {
    setIsSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          syncedFilesConfig: JSON.stringify(config),
        }),
      });

      if (res.ok) {
        await fetchSettings();
        alert(
          "✅ Synced files configuration saved! Run a scan from the Status page to apply changes.",
        );
      } else {
        alert("❌ Failed to save configuration");
      }
    } catch (error) {
      console.error("Error saving synced files config:", error);
      alert("❌ Failed to save configuration");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveRSSFeed = async (userId: string, rssUrl: string) => {
    try {
      const res = await fetch("/api/goodreads/rss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, rssFeedUrl: rssUrl }),
      });

      if (res.ok) {
        alert("✅ Goodreads profile saved!");
        await fetchUsers();
      } else {
        const data = await res.json().catch(() => ({}));
        alert(`❌ Failed to save: ${data.error || res.status}`);
      }
    } catch (error) {
      console.error("Error saving Goodreads profile:", error);
      alert("❌ Failed to save Goodreads profile");
    }
  };

  const handleSyncRSS = async (userId: string) => {
    try {
      const res = await fetch("/api/goodreads/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });

      if (res.ok) {
        const data = await res.json();
        alert(
          `✅ Sync complete! Checked ${data.fetched} recent books. New: ${data.created}, updated: ${data.updated}`,
        );
        await fetchUsers();
      } else {
        const error = await res.json();
        alert(`❌ Sync failed: ${error.details || error.error}`);
      }
    } catch (error) {
      console.error("Error syncing Goodreads:", error);
      alert("❌ Failed to sync Goodreads");
    }
  };

  const handleTestPortainerConnection = async () => {
    if (!portainerUrl) {
      alert("Please enter a Portainer URL");
      return;
    }

    setIsTestingPortainer(true);
    try {
      // Save settings first so the test connection uses them
      await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          portainerUrl,
          portainerApiKey: portainerApiKey || undefined,
          portainerEndpointId,
          portainerEnabled: true,
        }),
      });

      // Test by hitting the Portainer containers endpoint via our API
      const testRes = await fetch("/api/docker/test");
      if (testRes.ok) {
        const data = await testRes.json();
        alert(
          `Connection successful! Found ${data.containerCount} container(s).`,
        );
      } else {
        const errorData = await testRes.json().catch(() => ({}));
        alert(
          `Connection failed: ${errorData.error || "Check your URL and API key."}`,
        );
      }
    } catch (error) {
      console.error("Error testing Portainer connection:", error);
      alert("Failed to test connection");
    } finally {
      setIsTestingPortainer(false);
    }
  };

  const handleSavePortainerSettings = async () => {
    setIsSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          portainerUrl: portainerUrl || null,
          portainerApiKey: portainerApiKey || undefined,
          portainerEndpointId,
          portainerEnabled,
        }),
      });

      if (res.ok) {
        await fetchSettings();
        alert("Portainer settings saved successfully!");
        setPortainerApiKey("");
      } else {
        alert("Failed to save settings");
      }
    } catch (error) {
      console.error("Error saving Portainer settings:", error);
      alert("Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveGithubSettings = async () => {
    setIsSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          githubToken: githubToken || undefined,
          githubEnabled,
        }),
      });
      if (res.ok) {
        await fetchSettings();
        alert("GitHub settings saved successfully!");
        setGithubToken("");
      } else {
        alert("Failed to save settings");
      }
    } catch (error) {
      console.error("Error saving GitHub settings:", error);
      alert("Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestGithubConnection = async () => {
    setIsTestingGithub(true);
    try {
      // Persist current values first so the test endpoint reads them.
      await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          githubToken: githubToken || undefined,
          githubEnabled: true,
        }),
      });
      const res = await fetch("/api/github/test");
      const data = await res.json();
      if (res.ok && data.success) {
        alert(`GitHub connection OK — authenticated as ${data.login}`);
      } else {
        alert(`GitHub test failed: ${data.error || "unknown error"}`);
      }
    } catch (error) {
      console.error("Error testing GitHub connection:", error);
      alert("GitHub test failed");
    } finally {
      setIsTestingGithub(false);
    }
  };

  const handleSaveTodoSettings = async () => {
    setIsSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          todoBaseUrl: todoBaseUrl || null,
          todoEnabled,
        }),
      });
      if (res.ok) {
        await fetchSettings();
        alert("Todo XP settings saved successfully!");
      } else {
        alert("Failed to save settings");
      }
    } catch (error) {
      console.error("Error saving Todo XP settings:", error);
      alert("Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestTodoConnection = async () => {
    setIsTestingTodo(true);
    try {
      await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          todoBaseUrl: todoBaseUrl || null,
          todoEnabled: true,
        }),
      });
      const res = await fetch("/api/todo/test");
      const data = await res.json();
      if (res.ok && data.success) {
        alert(`Todo XP connection OK — tested ${data.testedMember}'s token`);
      } else {
        alert(`Todo XP test failed: ${data.error || "unknown error"}`);
      }
    } catch (error) {
      console.error("Error testing Todo XP connection:", error);
      alert("Todo XP test failed");
    } finally {
      setIsTestingTodo(false);
    }
  };

  const handleSaveWeatherSettings = async () => {
    setIsSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          weatherDefaultLocation: weatherDefaultLocation || null,
          weatherUnits,
          weatherEnabled,
        }),
      });
      if (res.ok) {
        await fetchSettings();
        alert("Weather settings saved successfully!");
      } else {
        alert("Failed to save settings");
      }
    } catch (error) {
      console.error("Error saving Weather settings:", error);
      alert("Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestWeather = async () => {
    setIsTestingWeather(true);
    try {
      await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          weatherDefaultLocation: weatherDefaultLocation || null,
          weatherUnits,
          weatherEnabled: true,
        }),
      });
      const res = await fetch("/api/weather/test");
      const data = await res.json();
      if (res.ok && data.success) {
        alert(`Weather OK — resolved location: ${data.resolved}`);
      } else {
        alert(`Weather test failed: ${data.error || "unknown error"}`);
      }
    } catch (error) {
      console.error("Error testing weather:", error);
      alert("Weather test failed");
    } finally {
      setIsTestingWeather(false);
    }
  };

  const hasChanges = !!(
    settings &&
    (selectedEmbeddingModel !== settings.embeddingModel ||
      selectedChatModel !== settings.chatModel ||
      selectedFastChatModel !== (settings.fastChatModel || ""))
  );

  if (isLoading)
    return <div className={styles.loading}>Loading configuration...</div>;

  const availableTabs = isAdmin
    ? TABS
    : TABS.filter((t) => t.key === "profile");
  // Fall back to Profile if the current tab isn't available (e.g. non-admin
  // landing on ?tab=matrix, or an unknown value).
  const currentTab = availableTabs.some((t) => t.key === activeTab)
    ? activeTab
    : "profile";

  const selectTab = (key: string) => {
    setActiveTab(key);
    window.history.replaceState(null, "", `/config?tab=${key}`);
  };

  return (
    <div className={styles.container}>
      <h1 className={styles.title}>Configuration</h1>

      <div className={styles.layout}>
        <nav className={styles.sectionNav}>
          {availableTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`${styles.navLink} ${currentTab === t.key ? styles.navActive : ""}`}
              onClick={() => selectTab(t.key)}
            >
              <i className={`fas ${t.icon}`} />
              <span>{t.label}</span>
            </button>
          ))}
        </nav>

        <div className={styles.sectionContent}>
          {/* Profile - available to all users */}
          {currentTab === "profile" && <UserProfile />}

          {/* AI & Models */}
          {isAdmin && currentTab === "ai" && (
            <>
              <div className={styles.compactGrid}>
                <ModelConfiguration
                  settings={settings}
                  embeddingModels={embeddingModels}
                  chatModels={chatModels}
                  selectedEmbeddingModel={selectedEmbeddingModel}
                  selectedChatModel={selectedChatModel}
                  selectedFastChatModel={selectedFastChatModel}
                  isSaving={isSaving}
                  hasChanges={hasChanges}
                  onEmbeddingModelChange={setSelectedEmbeddingModel}
                  onChatModelChange={setSelectedChatModel}
                  onFastChatModelChange={setSelectedFastChatModel}
                  onSave={handleSaveSettings}
                />

                <CustomOcrConfiguration
                  visionModels={visionModels}
                  selectedVisionModel={selectedVisionModel}
                  customOcrEnabled={customOcrEnabled}
                  onVisionModelChange={setSelectedVisionModel}
                  onEnabledChange={setCustomOcrEnabled}
                  onSave={handleSaveOcrSettings}
                  isSaving={isSaving}
                />
              </div>

              <ContextWindowSettings />

              <PromptConfiguration />

              <AssistantConfiguration />
            </>
          )}

          {/* Documents */}
          {isAdmin && currentTab === "documents" && (
            <div className={styles.compactGrid}>
              <PaperlessConfiguration
                paperlessUrl={paperlessUrl}
                paperlessExternalUrl={paperlessExternalUrl}
                paperlessApiToken={paperlessApiToken}
                paperlessEnabled={paperlessEnabled}
                paperlessConfigured={settings?.paperlessConfigured || false}
                isTesting={isTesting}
                isSaving={isSaving}
                onUrlChange={setPaperlessUrl}
                onExternalUrlChange={setPaperlessExternalUrl}
                onTokenChange={setPaperlessApiToken}
                onEnabledChange={setPaperlessEnabled}
                onTest={handleTestPaperlessConnection}
                onSave={handleSavePaperlessSettings}
              />

              <SyncedFilesConfiguration
                config={syncedFilesConfig}
                onSave={handleSaveSyncedFilesConfig}
                isSaving={isSaving}
              />
            </div>
          )}

          {/* Integrations */}
          {isAdmin && currentTab === "integrations" && (
            <>
              <GoogleCalendarConfig />

              <EmailConfiguration />

              <div className={styles.compactGrid}>
                <PortainerConfiguration
                  portainerUrl={portainerUrl}
                  portainerEndpointId={portainerEndpointId}
                  portainerApiKey={portainerApiKey}
                  portainerEnabled={portainerEnabled}
                  portainerConfigured={settings?.portainerConfigured || false}
                  isTesting={isTestingPortainer}
                  isSaving={isSaving}
                  onUrlChange={setPortainerUrl}
                  onEndpointIdChange={setPortainerEndpointId}
                  onApiKeyChange={setPortainerApiKey}
                  onEnabledChange={setPortainerEnabled}
                  onTest={handleTestPortainerConnection}
                  onSave={handleSavePortainerSettings}
                />

                <GithubConfiguration
                  githubToken={githubToken}
                  githubEnabled={githubEnabled}
                  githubConfigured={settings?.githubConfigured || false}
                  isTesting={isTestingGithub}
                  isSaving={isSaving}
                  onTokenChange={setGithubToken}
                  onEnabledChange={setGithubEnabled}
                  onTest={handleTestGithubConnection}
                  onSave={handleSaveGithubSettings}
                />

                <TodoConfiguration
                  todoBaseUrl={todoBaseUrl}
                  todoEnabled={todoEnabled}
                  isTesting={isTestingTodo}
                  isSaving={isSaving}
                  onBaseUrlChange={setTodoBaseUrl}
                  onEnabledChange={setTodoEnabled}
                  onTest={handleTestTodoConnection}
                  onSave={handleSaveTodoSettings}
                />

                <WeatherConfiguration
                  weatherDefaultLocation={weatherDefaultLocation}
                  weatherUnits={weatherUnits}
                  weatherEnabled={weatherEnabled}
                  isTesting={isTestingWeather}
                  isSaving={isSaving}
                  onDefaultLocationChange={setWeatherDefaultLocation}
                  onUnitsChange={setWeatherUnits}
                  onEnabledChange={setWeatherEnabled}
                  onTest={handleTestWeather}
                  onSave={handleSaveWeatherSettings}
                />

                <GoodreadsIntegration
                  users={users}
                  isLoadingUsers={isLoadingUsers}
                  onAddUser={handleAddUser}
                  onUploadCSV={handleUploadCSV}
                  onSaveRSSFeed={handleSaveRSSFeed}
                  onSyncRSS={handleSyncRSS}
                />
              </div>
            </>
          )}

          {/* Matrix */}
          {isAdmin && currentTab === "matrix" && <MatrixConfiguration />}
        </div>
      </div>
    </div>
  );
}
