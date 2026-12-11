import React from 'react';
import { AlertCircle, RefreshCw } from './RareIcons';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

function extractReadableErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
    if (parsed && typeof parsed === 'object' && parsed.error) {
      if (parsed.error.toLowerCase().includes('permission')) {
        return `Cloud sync blocked (${parsed.operationType || 'access'} on ${parsed.path || 'workspace'}). Please sign in with a verified account or check your Firestore rules.`;
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  return raw || 'An unexpected application error occurred.';
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: extractReadableErrorMessage(error),
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('Vellum ErrorBoundary caught error:', error, info);
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-dvh w-full bg-background text-foreground oled-ambient-stage flex items-center justify-center p-4">
        <div className="max-w-md w-full p-6 rounded-[26px] liquid-glass-strong space-y-4 text-center">
          <div className="w-11 h-11 mx-auto rounded-2xl liquid-glass-subtle flex items-center justify-center text-destructive">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl text-foreground">
              Workspace recovery needed
            </h1>
            <p className="text-xs text-muted-foreground leading-relaxed break-words">
              {this.state.message}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="min-h-[40px] px-4 rounded-full liquid-glass-subtle hover:bg-foreground/[0.08] text-xs font-medium text-foreground transition-colors"
            >
              Dismiss
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[40px] px-4 rounded-full bg-foreground text-background hover:bg-foreground/90 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Reload app</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
