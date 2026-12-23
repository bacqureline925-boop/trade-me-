import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected application error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#131722] text-[#D1D4DC] flex items-center justify-center p-6">
          <div className="max-w-lg w-full border border-[#2A2E39] bg-[#1E222D] rounded-md p-6 space-y-4">
            <div className="text-xs font-mono uppercase tracking-wider text-[#F23645]">
              Application Error
            </div>
            <h2 className="text-lg font-semibold text-white">
              Something interrupted the workspace
            </h2>
            <p className="text-sm text-[#787B86] break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm font-medium bg-[#2962FF] text-white rounded-md hover:bg-[#1E53E5] transition-colors"
            >
              Reload Workspace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
