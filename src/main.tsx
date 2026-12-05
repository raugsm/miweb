import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import App from "./App.tsx"
import { ThemeProvider } from "./context/theme.tsx"
import { PaisProvider } from "./utils/pais.tsx"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <PaisProvider>
        <App />
      </PaisProvider>
    </ThemeProvider>
  </StrictMode>,
)
