import type { MetadataRoute } from "next";

// PWA manifest — installable "Add to Home Screen" experience on mobile.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "HiddenGem AI",
    short_name: "HiddenGem AI",
    description: "Intelligent client assistant platform",
    start_url: "/",
    display: "standalone",
    background_color: "#eef4fd",
    theme_color: "#2f66e5",
    icons: [
      { src: "/icon", sizes: "32x32", type: "image/png" },
      { src: "/favicon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
