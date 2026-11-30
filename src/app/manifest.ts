import type { MetadataRoute } from "next";

// Lets the browser install broke as an app (Chrome on Mac: Install; iPhone: Add to Home Screen).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "broke",
    short_name: "broke",
    description: "Where your money went.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f3f3f2",
    theme_color: "#f3f3f2",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
