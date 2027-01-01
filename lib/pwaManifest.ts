import type { MetadataRoute } from "next";

/** The web app manifest, served by app/manifest.webmanifest/route.ts. */
export function pwaManifest(): MetadataRoute.Manifest {
  return {
    name: "RobRAG",
    short_name: "RobRAG",
    description: "Household assistant and document library",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#4a5568",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      // Padded so round and squircle launcher shapes don't clip the robot
      {
        src: "/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    // Android share sheet: "Share → RobRAG" adds files to the document
    // library. public/sw.js intercepts the POST; see app/share-target.
    share_target: {
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [
          {
            name: "files",
            accept: [
              "application/pdf",
              "image/*",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "text/plain",
              "text/markdown",
              ".pdf",
              ".docx",
              ".txt",
              ".md",
            ],
          },
        ],
      },
    },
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
