import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import { SalesChart } from "./SalesChart.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
