"use client";

import { useState, useEffect } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useRouter } from "next/navigation";
import styles from "./page.module.css";

interface Session {
  id: string;
  createdAt: string;
  lastActive: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
  _count: { messages: number };
}

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
  isActive: boolean;
  userName: string | null;
  userBio: string | null;
  createdAt: string;
  updatedAt: string;
  conversationCount: number;
  uploadedFileCount: number;
  sessions?: Session[];
  conversations?: Conversation[];
}

interface HouseholdPerson {
  id: string;
  name: string;
  userId: string | null;
}

export default function UserManagementPage() {
  const { user, isLoading, isAdmin } = useAuth();
  const router = useRouter();
  const [users, setUsers] = useState<User[]>([]);
  const [people, setPeople] = useState<HouseholdPerson[]>([]);
  const [linkingUserId, setLinkingUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);
  const [expandedConversationsUserId, setExpandedConversationsUserId] =
    useState<string | null>(null);

  // Form state
  const [formData, setFormData] = useState({
    email: "",
    name: "",
    role: "user",
  });

  useEffect(() => {
    if (!isLoading && !isAdmin) {
      router.push("/");
    }
  }, [isLoading, isAdmin, router]);

  useEffect(() => {
    if (isAdmin) {
      loadUsers();
    }
  }, [isAdmin]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once when admin
  useEffect(() => {
    if (isAdmin) loadPeople();
  }, [isAdmin]);

  const loadPeople = async () => {
    try {
      const res = await fetch("/api/library/people");
      if (res.ok) setPeople(await res.json());
    } catch (err) {
      console.error("Error loading household people:", err);
    }
  };

  // Which household person an account is ("Mine" on Documents, Books default)
  const handleLinkPerson = async (userId: string, personId: string) => {
    const current = people.find((p) => p.userId === userId);
    if ((current?.id ?? "") === personId) return;
    setLinkingUserId(userId);
    setError("");
    try {
      const patch = (id: string, body: { userId: string | null }) =>
        fetch(`/api/library/people/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }).then((r) => {
          if (!r.ok) throw new Error("Failed to link person");
        });
      if (current) await patch(current.id, { userId: null });
      if (personId) await patch(personId, { userId });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to link person");
    } finally {
      await loadPeople();
      setLinkingUserId(null);
    }
  };

  const loadUsers = async () => {
    try {
      setLoading(true);
      const [usersRes, sessionsRes] = await Promise.all([
        fetch("/api/auth/users"),
        fetch("/api/admin/sessions"),
      ]);

      if (usersRes.ok && sessionsRes.ok) {
        const usersData = await usersRes.json();
        const sessionsData = await sessionsRes.json();

        // Ensure data is an array
        if (Array.isArray(usersData)) {
          // Group sessions by userId
          const sessionsByUser = sessionsData.reduce(
            (acc: Record<string, Session[]>, session: any) => {
              if (!acc[session.userId]) {
                acc[session.userId] = [];
              }
              acc[session.userId].push(session);
              return acc;
            },
            {},
          );

          // Attach sessions to users (conversations already come from API)
          const usersWithSessions = usersData.map((user: User) => ({
            ...user,
            sessions: sessionsByUser[user.id] || [],
          }));

          setUsers(usersWithSessions);
        } else {
          console.error("Invalid data format:", usersData);
          setError("Invalid data format received");
          setUsers([]);
        }
      } else {
        const errorData = await usersRes.json().catch(() => ({}));
        setError(errorData.error || "Failed to load users");
        setUsers([]);
      }
    } catch (err) {
      console.error("Error loading users:", err);
      setError("Network error loading users");
      setUsers([]);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    try {
      const res = await fetch("/api/auth/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });

      if (res.ok) {
        setShowCreateModal(false);
        setFormData({ email: "", name: "", role: "user" });
        await loadUsers();
      } else {
        const data = await res.json();
        setError(data.error || "Failed to create user");
      }
    } catch (err) {
      setError("Network error creating user");
    }
  };

  const handleToggleActive = async (userId: string, currentStatus: boolean) => {
    try {
      const res = await fetch(`/api/auth/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !currentStatus }),
      });

      if (res.ok) {
        await loadUsers();
      } else {
        const data = await res.json();
        setError(data.error || "Failed to update user");
      }
    } catch (err) {
      setError("Network error updating user");
    }
  };

  const handleDeleteUser = async (userId: string, userName: string) => {
    if (
      !confirm(
        `Are you sure you want to delete user "${userName}"? This will also delete all their conversations.`,
      )
    ) {
      return;
    }

    try {
      const res = await fetch(`/api/auth/users/${userId}`, {
        method: "DELETE",
      });

      if (res.ok) {
        await loadUsers();
      } else {
        const data = await res.json();
        setError(data.error || "Failed to delete user");
      }
    } catch (err) {
      setError("Network error deleting user");
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (!confirm("Are you sure you want to end this session?")) {
      return;
    }

    try {
      const res = await fetch(`/api/admin/sessions?sessionId=${sessionId}`, {
        method: "DELETE",
      });

      if (res.ok) {
        await loadUsers();
      } else {
        const data = await res.json();
        setError(data.error || "Failed to delete session");
      }
    } catch (err) {
      setError("Network error deleting session");
    }
  };

  const handleDeleteUserSessions = async (userId: string, userName: string) => {
    if (
      !confirm(
        `Are you sure you want to end all sessions for ${userName}? This will log them out of all devices.`,
      )
    ) {
      return;
    }

    try {
      const res = await fetch(`/api/admin/sessions?userId=${userId}`, {
        method: "DELETE",
      });

      if (res.ok) {
        const data = await res.json();
        alert(`✅ ${data.message}`);
        await loadUsers();
      } else {
        const data = await res.json();
        setError(data.error || "Failed to delete sessions");
      }
    } catch (err) {
      setError("Network error deleting sessions");
    }
  };

  const formatTimeAgo = (dateString: string) => {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    return `${diffDays}d ago`;
  };

  const getBrowserFromUserAgent = (userAgent: string | null) => {
    if (!userAgent) return "Unknown";
    if (userAgent.includes("Chrome")) return "Chrome";
    if (userAgent.includes("Firefox")) return "Firefox";
    if (userAgent.includes("Safari")) return "Safari";
    if (userAgent.includes("Edge")) return "Edge";
    return "Unknown";
  };

  const getOSFromUserAgent = (userAgent: string | null) => {
    if (!userAgent) return "Unknown";
    if (userAgent.includes("Windows")) return "Windows";
    if (userAgent.includes("Mac")) return "macOS";
    if (userAgent.includes("Linux")) return "Linux";
    if (userAgent.includes("Android")) return "Android";
    if (userAgent.includes("iOS")) return "iOS";
    return "Unknown";
  };

  if (isLoading || !isAdmin) {
    return (
      <div className={styles.container}>
        <div className={styles.loading}>Loading...</div>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1>User Management</h1>
        <button
          className={styles.createButton}
          onClick={() => setShowCreateModal(true)}
        >
          <i className="fas fa-user-plus"></i> Create User
        </button>
      </div>

      {error && <div className={styles.error}>{error}</div>}

      {loading ? (
        <div className={styles.loading}>Loading users...</div>
      ) : users.length === 0 ? (
        <div className={styles.emptyState}>
          <i className="fas fa-users"></i>
          <p>No users found</p>
        </div>
      ) : (
        <div className={styles.userList}>
          {users.map((u) => (
            <div key={u.id} className={styles.userCard}>
              <div className={styles.userInfo}>
                <div className={styles.userHeader}>
                  <div className={styles.userHeaderLeft}>
                    <h3>{u.name}</h3>
                    <div className={styles.badges}>
                      {u.role === "admin" && (
                        <span className={styles.adminBadge}>Admin</span>
                      )}
                      {!u.isActive && (
                        <span className={styles.inactiveBadge}>Inactive</span>
                      )}
                    </div>
                  </div>
                  <div className={styles.userActions}>
                    <button
                      className={styles.actionButton}
                      onClick={() => handleToggleActive(u.id, u.isActive)}
                      disabled={u.id === user?.id}
                      title={u.isActive ? "Deactivate user" : "Activate user"}
                    >
                      <i
                        className={`fas ${u.isActive ? "fa-user-slash" : "fa-user-check"}`}
                      ></i>
                    </button>
                    <button
                      className={`${styles.actionButton} ${styles.deleteButton}`}
                      onClick={() => handleDeleteUser(u.id, u.name)}
                      disabled={u.id === user?.id}
                      title="Delete user"
                    >
                      <i className="fas fa-trash"></i>
                    </button>
                  </div>
                </div>
                <div className={styles.userDetails}>
                  <p>
                    <i className="fas fa-envelope"></i> {u.email}
                  </p>
                  <p>
                    <i className="fas fa-desktop"></i> {u.sessions?.length || 0}{" "}
                    active sessions
                  </p>
                  <p>
                    <i className="fas fa-comments"></i> {u.conversationCount}{" "}
                    conversations
                  </p>
                  <p>
                    <i className="fas fa-file-upload"></i> {u.uploadedFileCount}{" "}
                    files uploaded
                  </p>
                  <p>
                    <i className="fas fa-house-user"></i>
                    <select
                      className={styles.personSelect}
                      aria-label={`Household person for ${u.name}`}
                      value={people.find((p) => p.userId === u.id)?.id ?? ""}
                      disabled={linkingUserId === u.id}
                      onChange={(e) => handleLinkPerson(u.id, e.target.value)}
                    >
                      <option value="">No household person</option>
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.userId && p.userId !== u.id ? " (linked)" : ""}
                        </option>
                      ))}
                    </select>
                  </p>
                  <p className={styles.timestamp}>
                    Created: {new Date(u.createdAt).toLocaleDateString()}
                  </p>
                </div>

                {/* Sessions Section */}
                {u.sessions && u.sessions.length > 0 && (
                  <div className={styles.sessionsSection}>
                    <div className={styles.sessionsHeader}>
                      <button
                        className={styles.toggleSessions}
                        onClick={() =>
                          setExpandedUserId(
                            expandedUserId === u.id ? null : u.id,
                          )
                        }
                      >
                        <i
                          className={`fas fa-chevron-${expandedUserId === u.id ? "up" : "down"}`}
                        ></i>
                        {expandedUserId === u.id ? "Hide" : "Show"} Sessions (
                        {u.sessions.length})
                      </button>
                      {u.sessions.length > 1 && (
                        <button
                          className={styles.endAllSessionsButton}
                          onClick={() => handleDeleteUserSessions(u.id, u.name)}
                        >
                          <i className="fas fa-sign-out-alt"></i> End All
                        </button>
                      )}
                    </div>

                    {expandedUserId === u.id && (
                      <div className={styles.sessionsList}>
                        {u.sessions.map((session) => (
                          <div key={session.id} className={styles.sessionItem}>
                            <div className={styles.sessionItemInfo}>
                              <div className={styles.sessionDevice}>
                                <i className="fas fa-laptop"></i>
                                <span>
                                  {getBrowserFromUserAgent(session.userAgent)}{" "}
                                  on {getOSFromUserAgent(session.userAgent)}
                                </span>
                              </div>
                              <div className={styles.sessionMeta}>
                                <span>
                                  <i className="fas fa-map-marker-alt"></i>{" "}
                                  {session.ipAddress || "Unknown IP"}
                                </span>
                                <span>
                                  <i className="fas fa-clock"></i>{" "}
                                  {formatTimeAgo(session.lastActive)}
                                </span>
                              </div>
                            </div>
                            <button
                              className={styles.endSessionButton}
                              onClick={() => handleDeleteSession(session.id)}
                              title="End session"
                            >
                              <i className="fas fa-times"></i>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Conversations Section */}
                {u.id !== user?.id &&
                  u.conversations &&
                  u.conversations.length > 0 && (
                    <div className={styles.conversationsSection}>
                      <div className={styles.conversationsHeader}>
                        <button
                          className={styles.toggleConversations}
                          onClick={() =>
                            setExpandedConversationsUserId(
                              expandedConversationsUserId === u.id
                                ? null
                                : u.id,
                            )
                          }
                        >
                          <i
                            className={`fas fa-chevron-${expandedConversationsUserId === u.id ? "up" : "down"}`}
                          ></i>
                          {expandedConversationsUserId === u.id
                            ? "Hide"
                            : "Show"}{" "}
                          Conversations ({u.conversations.length})
                        </button>
                      </div>

                      {expandedConversationsUserId === u.id && (
                        <div className={styles.conversationsList}>
                          {u.conversations.map((conversation) => (
                            <a
                              key={conversation.id}
                              href={`/?conversation=${conversation.id}`}
                              className={styles.conversationItem}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <div className={styles.conversationItemInfo}>
                                <div className={styles.conversationTitle}>
                                  <i className="fas fa-comment"></i>
                                  <span>{conversation.title}</span>
                                </div>
                                <div className={styles.conversationMeta}>
                                  <span>
                                    <i className="fas fa-messages"></i>{" "}
                                    {conversation._count.messages} messages
                                  </span>
                                  <span>
                                    <i className="fas fa-clock"></i>{" "}
                                    {formatTimeAgo(conversation.updatedAt)}
                                  </span>
                                </div>
                              </div>
                              <i className="fas fa-external-link-alt"></i>
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
              </div>
            </div>
          ))}
        </div>
      )}

      {showCreateModal && (
        <div className={styles.modal} onClick={() => setShowCreateModal(false)}>
          <div
            className={styles.modalContent}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>Create New User</h2>
            <form onSubmit={handleCreateUser}>
              <div className={styles.field}>
                <label htmlFor="name">Name</label>
                <input
                  id="name"
                  type="text"
                  value={formData.name}
                  onChange={(e) =>
                    setFormData({ ...formData, name: e.target.value })
                  }
                  required
                  autoFocus
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="email">Email</label>
                <input
                  id="email"
                  type="email"
                  value={formData.email}
                  onChange={(e) =>
                    setFormData({ ...formData, email: e.target.value })
                  }
                  required
                />
              </div>

              <small>
                The user signs in with Authentik. Their account is linked by
                email on first sign-in.
              </small>

              <div className={styles.field}>
                <label htmlFor="role">Role</label>
                <select
                  id="role"
                  value={formData.role}
                  onChange={(e) =>
                    setFormData({ ...formData, role: e.target.value })
                  }
                >
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </select>
              </div>

              <div className={styles.modalActions}>
                <button
                  type="button"
                  className={styles.cancelButton}
                  onClick={() => setShowCreateModal(false)}
                >
                  Cancel
                </button>
                <button type="submit" className={styles.submitButton}>
                  Create User
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
