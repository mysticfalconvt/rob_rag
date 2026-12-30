import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "RobRAG",
    short_name: "RobRAG",
    description: "Household assistant and document library",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#4a5568",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: "Documents",
        short_name: "Scan",
        description: "Upload or photograph a document",
        url: "/documents",
        icons: [{ src: "/icon-192.png", sizes: "192x192" }],
      },
    ],
  };
}
