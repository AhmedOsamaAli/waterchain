import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles.css";

interface ErrorBoundaryState {
  error: Error | null;
}

class WaterChainErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#F5F2EB",
            color: "#131A22",
            padding: 24,
            fontFamily: "'IBM Plex Sans', system-ui, sans-serif",
          }}
        >
          <div
            style={{
              maxWidth: 460,
              background: "#FDFBF7",
              border: "1px solid #C8C1B2",
              borderRadius: 12,
              padding: "22px 24px",
              boxShadow: "0 12px 32px rgba(19, 26, 34, 0.10)",
            }}
          >
            <h1 style={{ fontFamily: "Georgia, serif", fontSize: 22, margin: "0 0 8px" }}>
              WaterChain Display Recovery
            </h1>
            <p style={{ fontSize: 13, lineHeight: 1.5, color: "#4B5763", margin: "0 0 14px" }}>
              The interactive map or Relate WASM viewer encountered an unexpected browser error
              (for example, WebGL context loss or blocked storage).
            </p>
            <pre
              style={{
                fontSize: 11,
                background: "#EFECE3",
                padding: 10,
                borderRadius: 6,
                overflowX: "auto",
                margin: "0 0 14px",
              }}
            >
              {this.state.error.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                background: "#0F6FB8",
                color: "#fff",
                border: "none",
                borderRadius: 8,
                padding: "9px 14px",
                fontWeight: 600,
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              Reload WaterChain
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <WaterChainErrorBoundary>
      <App />
    </WaterChainErrorBoundary>
  </React.StrictMode>
);
