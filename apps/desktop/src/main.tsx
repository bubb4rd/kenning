import { StrictMode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { PortalProvider } from "@kenning/ui";
import "@kenning/ui/styles.css";
import "./app.css";
import "./tutor/tutor.css";
import { App } from "./App.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PortalProvider render={createPortal}>
      <App />
    </PortalProvider>
  </StrictMode>,
);
