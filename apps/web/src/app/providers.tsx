import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { ApiClientError } from "../api/client.js";
import { ToastProvider } from "../components/feedback/toast.js";
import { TooltipProvider } from "../components/ui/tooltip.js";
import { AuthProvider } from "./auth.js";
import { ThemeProvider } from "./theme.js";

/**
 * Application providers (Phase 7.2): theme → query → auth → toast →
 * tooltip. Must render inside a Router (auth navigation). The query
 * client retries only genuinely retryable API failures.
 */
export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (failureCount, error) =>
              error instanceof ApiClientError
                ? error.retryable && failureCount < 1
                : failureCount < 2,
            refetchOnWindowFocus: false,
          },
          mutations: { retry: false },
        },
      }),
  );

  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ToastProvider>
            <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
          </ToastProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
