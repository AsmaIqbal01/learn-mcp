import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/base.css";
import { OrderForm } from "./OrderForm.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
