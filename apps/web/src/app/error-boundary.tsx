import { Component, type ReactNode } from "react";
import { Button } from "../components/ui/button.js";

/** Top-level error boundary: a calm recovery screen, never a white page. */
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  handleReload = () => {
    window.location.reload();
  };

  handleReset = () => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      return (
        <div
          className="flex min-h-dvh items-center justify-center bg-bg px-4"
          role="alert"
        >
          <div className="w-full max-w-md rounded-xl border border-line bg-surface p-8 text-center shadow-card">
            <h1 className="text-lg font-semibold text-ink">Something went wrong</h1>
            <p className="mt-2 text-sm text-ink-muted">
              The console hit an unexpected error. Your projects are safe — reloading
              usually fixes this.
            </p>
            <p className="mt-3 break-all font-mono text-xs text-ink-faint">
              {this.state.error.message}
            </p>
            <div className="mt-6 flex justify-center gap-2">
              <Button variant="secondary" onClick={this.handleReset}>
                Try again
              </Button>
              <Button variant="primary" onClick={this.handleReload}>
                Reload console
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
