"use client";

import { useEffect } from "react";
import { ThemeProvider } from "next-themes";
import { ConfirmProvider } from "@/components/confirm-modal";
import { ToastProvider } from "@/components/toast";
import { CredentialsResetNotice } from "@/components/credentials-reset-notice";

export function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch((err: unknown) => console.error("Service worker registration failed", err));
    }
  }, []);

  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <ConfirmProvider>
        <ToastProvider>
          <CredentialsResetNotice />
          {children}
        </ToastProvider>
      </ConfirmProvider>
    </ThemeProvider>
  );
}
