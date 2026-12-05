import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { FindBar } from "./FindBar.tsx";
import { openLinksOutside } from "./links.ts";
import { showTitlesAsTips } from "./tips.ts";
import "./styles.css";

openLinksOutside();
showTitlesAsTips();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
    <FindBar />
  </StrictMode>,
);
