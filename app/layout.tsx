import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import "@fortawesome/fontawesome-free/css/all.min.css";
import { config } from "@/lib/config";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: config.APP_NAME,
  description:
    "A RAG (Retrieval-Augmented Generation) application for document-based question answering",
};

import Sidebar from "@/components/Sidebar";
import AuthGuard from "@/components/AuthGuard";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import { Providers } from "./providers";

import styles from "./layout.module.css";

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${geistSans.variable} ${geistMono.variable}`}>
        <Providers>
          <AuthGuard>{children}</AuthGuard>
          <ServiceWorkerRegister />
        </Providers>
      </body>
    </html>
  );
}
