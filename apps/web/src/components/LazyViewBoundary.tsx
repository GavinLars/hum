import { Component, type ErrorInfo, type ReactNode, Suspense } from "react";

export interface LazyViewBoundaryProps {
  /** Key that resets any prior chunk-load error when navigating to a different section. */
  readonly resetKey: string;
  readonly label: string;
  readonly children: ReactNode;
}

interface LazyViewBoundaryState {
  readonly hasError: boolean;
  readonly resetKey: string;
}

class ChunkErrorBoundary extends Component<LazyViewBoundaryProps, LazyViewBoundaryState> {
  override state: LazyViewBoundaryState = {
    hasError: false,
    resetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(): Partial<LazyViewBoundaryState> {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: LazyViewBoundaryProps,
    state: LazyViewBoundaryState,
  ): LazyViewBoundaryState | null {
    if (props.resetKey !== state.resetKey) {
      return { hasError: false, resetKey: props.resetKey };
    }
    return null;
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error state is rendered inline so offline or stale-deploy chunk failures stay recoverable.
  }

  private readonly handleRetry = (): void => {
    this.setState({ hasError: false });
  };

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="empty-state" role="alert">
          <p className="empty-title">Unable to load {this.props.label}</p>
          <p className="empty-subtitle">
            This view could not be loaded right now. Check your connection or retry.
          </p>
          <button type="button" className="btn-secondary" onClick={this.handleRetry}>
            Retry
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export function LazyViewBoundary({
  resetKey,
  label,
  children,
}: LazyViewBoundaryProps): React.JSX.Element {
  return (
    <ChunkErrorBoundary resetKey={resetKey} label={label}>
      <Suspense
        fallback={
          <div className="empty-state" aria-busy="true">
            <div className="pulse-orb" />
            <p className="empty-subtitle">Loading {label}…</p>
          </div>
        }
      >
        {children}
      </Suspense>
    </ChunkErrorBoundary>
  );
}
