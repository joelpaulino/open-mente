import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { FindBar } from "./FindBar.tsx";
import { openLinksOutside } from "./links.ts";
import "./styles.css";

openLinksOutside();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    <FindBar />
  </StrictMode>,
);
