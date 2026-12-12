import { defineConfig } from "vitest/config";

// Standalone config: loading vite.config.ts would pull the Cloudflare plugin into Vitest.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
