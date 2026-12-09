import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HashRouter } from "react-router-dom";
import { Toaster } from "sonner";

import "@/i18n";
import "../index.css";
import { AdminApp } from "./AdminApp";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: 1 },
  },
});

createRoot(document.getElementById("admin-root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <AdminApp />
        <Toaster
          theme="dark"
          position="top-right"
          toastOptions={{
            style: { background: "#0b0d13", border: "1px solid #1d2230", color: "#e9edf6", fontSize: "12px" },
          }}
        />
      </HashRouter>
    </QueryClientProvider>
  </StrictMode>,
);
