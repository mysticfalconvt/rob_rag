"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import InstallAppButton from "@/components/InstallAppButton";
import { useAuth } from "@/hooks/useAuth";
import styles from "./Sidebar.module.css";

interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
  _count: { messages: number };
}

interface SidebarContentProps {
  appName: string;
}

const PAGE = 30;

interface NavItem {
  href: string;
  icon: string;
  label: string;
}

/** Everyday pages, always shown. */
const MAIN_NAV: NavItem[] = [
  { href: "/documents", icon: "fa-file-invoice", label: "Documents" },
  { href: "/books", icon: "fa-book", label: "Books" },
  { href: "/memory", icon: "fa-brain", label: "Memory" },
  { href: "/files", icon: "fa-folder-open", label: "Notes & Files" },
];

/** Occasional pages, folded under "More". */
const MORE_NAV: NavItem[] = [
  { href: "/tags", icon: "fa-tags", label: "Tags" },
  { href: "/status", icon: "fa-server", label: "Status" },
  { href: "/config", icon: "fa-cog", label: "Config" },
];

const ADMIN_NAV: NavItem[] = [
  { href: "/scheduled", icon: "fa-clock", label: "Scheduled Tasks" },
  { href: "/admin/dashboard", icon: "fa-chart-line", label: "Dashboard" },
  { href: "/admin/users", icon: "fa-users-cog", label: "Manage Users" },
  { href: "/admin/activity", icon: "fa-history", label: "Activity Log" },
];

function SidebarContent({ appName }: SidebarContentProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentConversationId = searchParams.get("conversation");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [query, setQuery] = useState("");
  const [take, setTake] = useState(PAGE);
  const [loading, setLoading] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const { user, logout } = useAuth();

  const isActive = (path: string) =>
    pathname === path || (path !== "/" && pathname?.startsWith(`${path}/`));

  const moreItems =
    user?.role === "admin" ? [...MORE_NAV, ...ADMIN_NAV] : MORE_NAV;
  const moreHasActive = moreItems.some((item) => isActive(item.href));

  // "More" remembers whether it was open; it's always open on one of its pages.
  useEffect(() => {
    setMoreOpen(window.localStorage.getItem("sidebarMoreOpen") === "1");
  }, []);
  const toggleMore = () => {
    setMoreOpen((open) => {
      window.localStorage.setItem("sidebarMoreOpen", open ? "0" : "1");
      return !open;
    });
  };

  // Debounce typing before searching on the server.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(searchQuery.trim());
      setTake(PAGE);
    }, 250);
    return () => clearTimeout(t);
  }, [searchQuery]);

  useEffect(() => {
    let cancelled = false;
    const fetchConversations = async (showLoading: boolean) => {
      if (document.visibilityState === "hidden") return;
      if (showLoading) setLoading(true);
      try {
        const params = new URLSearchParams({ take: String(take) });
        if (query) params.set("q", query);
        const res = await fetch(`/api/conversations?${params}`);
        if (res.ok && !cancelled) setConversations(await res.json());
      } catch (error) {
        console.error("Failed to fetch conversations:", error);
      } finally {
        if (showLoading && !cancelled) setLoading(false);
      }
    };

    fetchConversations(true);
    // Keep titles and order fresh while chatting.
    const interval = setInterval(() => fetchConversations(false), 5000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [query, take]);

  useEffect(() => {
    const handleOpenMenu = () => setIsMobileMenuOpen(true);
    window.addEventListener("openMobileMenu", handleOpenMenu);
    return () => window.removeEventListener("openMobileMenu", handleOpenMenu);
  }, []);

  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsMobileMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMobileMenuOpen]);

  const handleDeleteConversation = async (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (!confirm("Delete this conversation?")) return;

    try {
      const res = await fetch(`/api/conversations/${id}`, { method: "DELETE" });
      if (res.ok) {
        setConversations((prev) => prev.filter((c) => c.id !== id));
        // If deleting current conversation, redirect to new chat
        if (id === currentConversationId) {
          window.location.href = "/";
        }
      }
    } catch (error) {
      console.error("Failed to delete conversation:", error);
    }
  };

  const formatRelativeTime = (dateString: string) => {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString();
  };

  const closeMobileMenu = () => {
    setIsMobileMenuOpen(false);
  };

  const navLink = (item: NavItem) => (
    <Link
      key={item.href}
      href={item.href}
      className={`${styles.link} ${isActive(item.href) ? styles.active : ""}`}
      onClick={closeMobileMenu}
    >
      <i className={`fas ${item.icon}`} aria-hidden />
      <span>{item.label}</span>
    </Link>
  );

  const showMore = moreOpen || moreHasActive;

  return (
    <>
      {/* Backdrop Overlay - Mobile Only */}
      {isMobileMenuOpen && (
        <div className={styles.backdrop} onClick={closeMobileMenu} />
      )}

      <aside
        className={`${styles.sidebar} ${isMobileMenuOpen ? styles.open : ""}`}
      >
        <div className={styles.sidebarHeader}>
          <div className={styles.logo}>
            <i className="fas fa-robot" aria-hidden />
            <span>{appName}</span>
          </div>
          <button
            type="button"
            className={styles.closeButton}
            onClick={closeMobileMenu}
            aria-label="Close menu"
          >
            <i className="fas fa-times" aria-hidden />
          </button>
        </div>

        <Link
          href="/"
          className={`${styles.newChat} ${isActive("/") && !currentConversationId ? styles.newChatActive : ""}`}
          onClick={closeMobileMenu}
        >
          <i className="fas fa-plus" aria-hidden />
          <span>New Chat</span>
        </Link>

        <nav className={styles.nav}>
          {MAIN_NAV.map(navLink)}
          <button
            type="button"
            className={`${styles.link} ${styles.moreToggle}`}
            onClick={toggleMore}
            aria-expanded={showMore}
            disabled={moreHasActive}
          >
            <i className="fas fa-ellipsis" aria-hidden />
            <span>More</span>
            <i
              className={`fas fa-chevron-down ${styles.chevron} ${showMore ? styles.chevronOpen : ""}`}
              aria-hidden
            />
          </button>
          {showMore && (
            <div className={styles.moreGroup}>{moreItems.map(navLink)}</div>
          )}
        </nav>

        <div className={styles.chats}>
          <div className={styles.searchContainer}>
            <i
              className={`fas ${loading ? "fa-spinner fa-spin" : "fa-search"} ${styles.searchIcon}`}
              aria-hidden
            />
            <input
              type="search"
              placeholder="Search chats"
              aria-label="Search chats by title or message"
              className={styles.searchInput}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className={styles.conversations}>
            <div className={styles.conversationsHeader}>
              {query ? "Matching chats" : "Recent chats"}
            </div>
            {conversations.length === 0 && !loading && (
              <p className={styles.empty}>
                {query ? "No chats match." : "No chats yet."}
              </p>
            )}
            <div className={styles.conversationsList}>
              {conversations.map((conv) => (
                <Link
                  key={conv.id}
                  href={`/?conversation=${conv.id}`}
                  className={`${styles.conversationItem} ${conv.id === currentConversationId ? styles.activeConversation : ""}`}
                  title={conv.title}
                  onClick={closeMobileMenu}
                >
                  <div className={styles.conversationContent}>
                    <div className={styles.conversationTitle}>{conv.title}</div>
                    <div className={styles.conversationMeta}>
                      {formatRelativeTime(conv.updatedAt)} ·{" "}
                      {conv._count.messages} msgs
                    </div>
                  </div>
                  <button
                    type="button"
                    className={styles.deleteButton}
                    onClick={(e) => handleDeleteConversation(conv.id, e)}
                    title="Delete conversation"
                    aria-label={`Delete ${conv.title}`}
                  >
                    <i className="fas fa-trash" aria-hidden />
                  </button>
                </Link>
              ))}
            </div>
            {conversations.length >= take && (
              <button
                type="button"
                className={styles.showMore}
                onClick={() => setTake((t) => t + PAGE)}
                disabled={loading}
              >
                {loading ? "Loading…" : "Show older chats"}
              </button>
            )}
          </div>
        </div>

        <div className={styles.footer}>
          <InstallAppButton />
          {user && (
            <div className={styles.userSection} title={user.email}>
              <i className="fas fa-user-circle" aria-hidden />
              <span className={styles.userName}>{user.name}</span>
              <button
                type="button"
                className={styles.logoutButton}
                onClick={logout}
                title="Log out"
                aria-label="Log out"
              >
                <i className="fas fa-sign-out-alt" aria-hidden />
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}

interface SidebarProps {
  appName: string;
}

export default function Sidebar({ appName }: SidebarProps) {
  return (
    <Suspense fallback={<div className={styles.sidebar}>Loading...</div>}>
      <SidebarContent appName={appName} />
    </Suspense>
  );
}
