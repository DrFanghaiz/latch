import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/theme.css";
import "./styles/workspace.css";
import "./styles/glass.css";
import App from "./App";
import { AlertPopupApp } from "./components/AlertPopupApp";
import { I18nProvider } from "./i18n";

const isAlertMode =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("mode") === "alert";

if (isAlertMode) {
  document.documentElement.dataset.windowMode = "alert";
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <I18nProvider>
      {isAlertMode ? <AlertPopupApp /> : <App />}
    </I18nProvider>
  </React.StrictMode>
);
