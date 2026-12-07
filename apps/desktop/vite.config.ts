import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed port and fails if it's taken.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    // Tauri's webviews: Safari's WebKit on macOS, Chromium-based WebView2 on Windows.
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: "vendor-zod",
              test: /[\\/]node_modules[\\/]zod[\\/]/,
              priority: 25,
            },
            {
              name: "kenning-ui",
              test: /[\\/]packages[\\/]ui[\\/]src[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
