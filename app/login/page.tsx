"use client";

import { useEffect, useState } from "react";
import { config } from "@/lib/config";
import styles from "./page.module.css";

/**
 * Sign-in is handled entirely by Authentik. This page sends the browser
 * straight to Authentik, unless the user just logged out or a sign-in error
 * needs to be shown.
 */
export default function LoginPage() {
  const [error, setError] = useState("");
  const [loggedOut, setLoggedOut] = useState(false);
  const [loginHref, setLoginHref] = useState("/api/auth/login");
  const [redirecting, setRedirecting] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errorParam = params.get("error") || "";
    const wasLoggedOut = params.has("loggedOut");
    const returnTo = params.get("returnTo");
    const href = returnTo
      ? `/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`
      : "/api/auth/login";

    setError(errorParam);
    setLoggedOut(wasLoggedOut);
    setLoginHref(href);

    if (!errorParam && !wasLoggedOut) {
      setRedirecting(true);
      window.location.replace(href);
    }
  }, []);

  return (
    <div className={styles.container}>
      <div className={styles.loginBox}>
        <div className={styles.header}>
          <h1>{config.APP_NAME}</h1>
          <p>
            {redirecting
              ? "Redirecting to Authentik…"
              : loggedOut
                ? "You have been signed out"
                : "Sign in to your account"}
          </p>
        </div>

        <div className={styles.form}>
          {error && <div className={styles.error}>{error}</div>}

          <a
            href={loginHref}
            className={styles.submitButton}
            aria-disabled={redirecting}
            onClick={() => setRedirecting(true)}
          >
            <i className="fas fa-right-to-bracket"></i>{" "}
            {redirecting ? "Signing in…" : "Sign in with Authentik"}
          </a>
        </div>
      </div>
    </div>
  );
}
