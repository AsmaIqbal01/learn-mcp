import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import { OrdersTable } from "./OrdersTable.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
