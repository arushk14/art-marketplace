import { Component, type ErrorInfo, type ReactNode } from 'react';

/** Shows a way back instead of a blank page when rendering fails. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page crashed', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="container-content flex flex-col items-center justify-center gap-5 py-32 text-center">
        <p className="font-serif text-3xl text-ink">Something went wrong</p>
        <p className="font-sans text-sm text-ink-muted">Please reload the page. If it keeps happening, try again later.</p>
        <button onClick={() => window.location.reload()} className="btn-outline">Reload</button>
      </div>
    );
  }
}
