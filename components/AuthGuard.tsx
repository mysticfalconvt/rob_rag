"use client";

import { useEffect, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import Sidebar from "./Sidebar";
import MobileHeader from "./MobileHeader";
import { config } from "@/lib/config";
import styles from "../app/layout.module.css";

export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const hasRedirected = useRef(false);

  useEffect(() => {
    if (
      !isLoading &&
      !isAuthenticated &&
      pathname !== "/login" &&
      !hasRedirected.current
    ) {
      hasRedirected.current = true;
      const returnTo = `${window.location.pathname}${window.location.search}`;
      router.replace(
        returnTo === "/" ? "/login" : `/login?returnTo=${encodeURIComponent(returnTo)}`,
      );
    }

    // Reset redirect flag when becoming authenticated or when on login page
    if (isAuthenticated || pathname === "/login") {
      hasRedirected.current = false;
    }
  }, [isAuthenticated, isLoading, pathname, router]);

  // Show loading state while checking authentication
  if (isLoading) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100vh",
          fontSize: "1.2rem",
          color: "#666",
        }}
      >
        Loading...
      </div>
    );
  }

  // Allow access to login page without authentication (no sidebar)
  if (pathname === "/login") {
    return <>{children}</>;
  }

  // Require authentication for all other pages
  if (!isAuthenticated) {
    return null; // Will redirect via useEffect
  }

  // Get page title based on pathname
  const getPageTitle = () => {
    if (pathname === "/") return null; // Chat page uses ChatHeader
    if (pathname === "/status") return "Status";
    if (pathname === "/config") return "Config";
    if (pathname?.startsWith("/files")) return "Notes & Files";
    if (pathname?.startsWith("/documents")) return "Documents";
    if (pathname === "/books") return "Books";
    if (pathname === "/tags") return "Tags";
    if (pathname === "/scheduled") return "Scheduled";
    if (pathname === "/admin/users") return "Users";
    if (pathname === "/admin/dashboard") return "Dashboard";
    return undefined; // Default to RobRAG with icon
  };

  const pageTitle = getPageTitle();

  // Authenticated users get the sidebar + main content layout
  return (
    <div className={styles.container}>
      {pageTitle !== null && <MobileHeader title={pageTitle} />}
      <Sidebar appName={config.APP_NAME} />
      <main className={styles.main}>{children}</main>
    </div>
  );
}
