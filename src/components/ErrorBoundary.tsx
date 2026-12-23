import React from 'react';
import { tr } from '../lib/i18n';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  description?: string;
  resetLabel?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : '';
    return {
      hasError: true,
      errorMessage: message.slice(0, 280),
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('Selectra ErrorBoundary caught error:', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
    if (this.props.onReset) {
      this.props.onReset();
    } else if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const heading =
      this.props.title ||
      tr('Došlo k neočekávané chybě', 'An unexpected error occurred');
    const body =
      this.props.description ||
      tr(
        'Zobrazení se nepodařilo vykreslit. Vaše uložené značky i soubory zůstaly v bezpečí.',
        'The screen could not be rendered. Your saved marks and files remain safe.'
      );
    const buttonLabel =
      this.props.resetLabel ||
      (this.props.onReset
        ? tr('Zpět na složky', 'Back to folders')
        : tr('Obnovit aplikaci', 'Reload app'));

    return (
      <div
        role="alert"
        className="min-h-[100dvh] w-full flex flex-col items-center justify-center bg-[#09090B] text-zinc-100 pl-[calc(var(--selectra-safe-left)+1.5rem)] pr-[calc(var(--selectra-safe-right)+1.5rem)] pt-[calc(var(--selectra-safe-top)+2.5rem)] pb-[calc(var(--selectra-safe-bottom)+2.5rem)]"
      >
        <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#141417] p-6 space-y-4 text-center shadow-2xl">
          <h1 className="font-display text-lg font-bold text-zinc-50">
            {heading}
          </h1>
          <p className="text-sm text-zinc-400 leading-relaxed">{body}</p>
          {this.state.errorMessage && (
            <p className="rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-xs font-mono text-rose-300 break-words text-left">
              {this.state.errorMessage}
            </p>
          )}
          <button
            type="button"
            onClick={this.handleReset}
            className="w-full min-h-[44px] rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition-colors cursor-pointer"
          >
            {buttonLabel}
          </button>
        </div>
      </div>
    );
  }
}
