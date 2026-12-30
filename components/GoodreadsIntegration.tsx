"use client";

import { useEffect, useState } from "react";
import Card from "./Card";
import styles from "./GoodreadsIntegration.module.css";

interface User {
  id: string;
  name: string;
  email: string | null;
  personId?: string | null;
  goodreadsSources: {
    id: string;
    /** Goodreads profile URL (the column name predates the profile sync) */
    rssFeedUrl: string;
    lastSyncedAt: string | null;
  } | null;
  _count: {
    goodreadsBooks: number;
  };
}

interface HouseholdPerson {
  id: string;
  name: string;
}

interface GoodreadsIntegrationProps {
  users: User[];
  isLoadingUsers: boolean;
  onAddUser: (name: string, email: string) => Promise<void>;
  onUploadCSV: (userId: string, file: File) => Promise<void>;
  onSaveProfileUrl: (userId: string, profileUrl: string) => Promise<void>;
  onSync: (userId: string) => Promise<void>;
}

export default function GoodreadsIntegration({
  users,
  isLoadingUsers,
  onAddUser,
  onUploadCSV,
  onSaveProfileUrl,
  onSync,
}: GoodreadsIntegrationProps) {
  const [showAddUser, setShowAddUser] = useState(false);
  const [newUserName, setNewUserName] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  // Per-reader state, keyed by Goodreads user id (each card has its own inputs)
  const [csvFiles, setCsvFiles] = useState<Record<string, File | null>>({});
  const [profileUrls, setProfileUrls] = useState<Record<string, string>>({});
  const [editingUrl, setEditingUrl] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<Record<string, string | null>>({});
  const [people, setPeople] = useState<HouseholdPerson[]>([]);
  const [personOverrides, setPersonOverrides] = useState<
    Record<string, string | null>
  >({});

  useEffect(() => {
    fetch("/api/library/people")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: HouseholdPerson[]) => setPeople(rows))
      .catch(() => {});
  }, []);

  const setBusyFor = (userId: string, what: string | null) =>
    setBusy((b) => ({ ...b, [userId]: what }));

  const handleAddUser = async () => {
    if (!newUserName.trim()) {
      alert("Please enter a name");
      return;
    }
    await onAddUser(newUserName, newUserEmail);
    setShowAddUser(false);
    setNewUserName("");
    setNewUserEmail("");
  };

  const handleUploadCSV = async (userId: string) => {
    const file = csvFiles[userId];
    if (!file) return;
    setBusyFor(userId, "upload");
    await onUploadCSV(userId, file);
    setCsvFiles((f) => ({ ...f, [userId]: null }));
    setBusyFor(userId, null);
  };

  const handleSaveProfileUrl = async (userId: string) => {
    const url = (profileUrls[userId] ?? "").trim();
    if (!url) {
      alert("Please enter the Goodreads profile URL");
      return;
    }
    setBusyFor(userId, "save");
    await onSaveProfileUrl(userId, url);
    setProfileUrls((u) => ({ ...u, [userId]: "" }));
    setEditingUrl((e) => ({ ...e, [userId]: false }));
    setBusyFor(userId, null);
  };

  const handleSync = async (userId: string) => {
    setBusyFor(userId, "sync");
    await onSync(userId);
    setBusyFor(userId, null);
  };

  const handleLinkPerson = async (userId: string, personId: string) => {
    setBusyFor(userId, "person");
    try {
      const res = await fetch("/api/goodreads/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: userId, personId: personId || null }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(`❌ ${data.error || "Failed to link person"}`);
        return;
      }
      setPersonOverrides((o) => ({ ...o, [userId]: personId || null }));
    } finally {
      setBusyFor(userId, null);
    }
  };

  const personFor = (user: User) =>
    user.id in personOverrides
      ? personOverrides[user.id]
      : (user.personId ?? null);

  return (
    <Card title="Goodreads Library Integration">
      <div className={styles.formGroup}>
        <button
          type="button"
          onClick={() => setShowAddUser(!showAddUser)}
          className={styles.addButton}
        >
          {showAddUser ? "Cancel" : "+ Add reader"}
        </button>
      </div>

      {showAddUser && (
        <div className={styles.formGroup}>
          <input
            type="text"
            value={newUserName}
            onChange={(e) => setNewUserName(e.target.value)}
            placeholder="Name"
            aria-label="Reader name"
            className={styles.input}
          />
          <input
            type="email"
            value={newUserEmail}
            onChange={(e) => setNewUserEmail(e.target.value)}
            placeholder="Email (optional)"
            aria-label="Reader email (optional)"
            className={styles.input}
          />
          <button
            type="button"
            onClick={handleAddUser}
            className={styles.saveButton}
          >
            Add reader
          </button>
        </div>
      )}

      {isLoadingUsers ? (
        <p>Loading readers...</p>
      ) : users.length === 0 ? (
        <p>No readers yet. Add one to get started.</p>
      ) : (
        users.map((user) => {
          const source = user.goodreadsSources;
          const showUrlForm = !source || editingUrl[user.id];
          const urlValue = profileUrls[user.id] ?? "";
          const linkedTo = personFor(user);
          const takenBy = new Set(
            users
              .filter((u) => u.id !== user.id)
              .map((u) => personFor(u))
              .filter(Boolean),
          );
          return (
            <div key={user.id} className={styles.userCard}>
              <h3>{user.name}</h3>
              <p>Books: {user._count.goodreadsBooks}</p>

              {people.length > 0 && (
                <div className={styles.formGroup}>
                  <label htmlFor={`gr-person-${user.id}`}>
                    Household person (the Books page opens on their own shelves)
                  </label>
                  <select
                    id={`gr-person-${user.id}`}
                    className={styles.input}
                    value={linkedTo ?? ""}
                    disabled={busy[user.id] === "person"}
                    onChange={(e) => handleLinkPerson(user.id, e.target.value)}
                  >
                    <option value="">Not linked</option>
                    {people.map((p) => (
                      <option
                        key={p.id}
                        value={p.id}
                        disabled={takenBy.has(p.id)}
                      >
                        {p.name}
                        {takenBy.has(p.id) ? " (another reader)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {source && (
                <div>
                  <p>
                    Goodreads profile linked (recent books sync nightly)
                    {source.lastSyncedAt && (
                      <span>
                        {" "}
                        - Last synced:{" "}
                        {new Date(source.lastSyncedAt).toLocaleString()}
                      </span>
                    )}
                  </p>
                  <p className={styles.profileUrl}>
                    {/* Old RSS URLs carry a key in the query; don't show it */}
                    {source.rssFeedUrl.split("?")[0]}
                  </p>
                  <div className={styles.buttonRow}>
                    <button
                      type="button"
                      onClick={() => handleSync(user.id)}
                      disabled={busy[user.id] === "sync"}
                      className={styles.syncButton}
                    >
                      {busy[user.id] === "sync" ? "Syncing..." : "Sync now"}
                    </button>
                    {!editingUrl[user.id] && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingUrl((e) => ({ ...e, [user.id]: true }))
                        }
                        className={styles.addButton}
                      >
                        Change profile URL
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className={styles.formGroup}>
                <label htmlFor={`gr-csv-${user.id}`}>
                  Upload CSV export (full history and exact read dates; in
                  Goodreads: My Books → Import &amp; Export → Export Library)
                </label>
                <input
                  id={`gr-csv-${user.id}`}
                  type="file"
                  accept=".csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0] || null;
                    setCsvFiles((f) => ({ ...f, [user.id]: file }));
                  }}
                  className={styles.input}
                />
                {csvFiles[user.id] && (
                  <button
                    type="button"
                    onClick={() => handleUploadCSV(user.id)}
                    disabled={busy[user.id] === "upload"}
                    className={styles.saveButton}
                  >
                    {busy[user.id] === "upload" ? "Uploading..." : "Upload CSV"}
                  </button>
                )}
              </div>

              {showUrlForm && (
                <div className={styles.formGroup}>
                  <label htmlFor={`gr-url-${user.id}`}>
                    Goodreads profile URL
                  </label>
                  <input
                    id={`gr-url-${user.id}`}
                    type="url"
                    value={urlValue}
                    onChange={(e) =>
                      setProfileUrls((u) => ({
                        ...u,
                        [user.id]: e.target.value,
                      }))
                    }
                    placeholder="https://www.goodreads.com/user/show/123456-name"
                    className={styles.input}
                  />
                  <div className={styles.buttonRow}>
                    <button
                      type="button"
                      onClick={() => handleSaveProfileUrl(user.id)}
                      disabled={busy[user.id] === "save" || !urlValue.trim()}
                      className={styles.saveButton}
                    >
                      Save profile
                    </button>
                    {source && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingUrl((e) => ({ ...e, [user.id]: false }))
                        }
                        className={styles.addButton}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })
      )}
    </Card>
  );
}
