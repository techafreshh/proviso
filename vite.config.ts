import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Bind IPv4 explicitly: the default localhost binding can resolve to
  // IPv6 only, which leaves 127.0.0.1 probes unable to connect.
  server: { host: "0.0.0.0" },
  plugins: [react(), tailwindcss(), cloudflare({ viteEnvironment: { name: "worker" } })],
  environments: {
    worker: {
      build: {
        sourcemap: true,
      },
    },
  },
});
