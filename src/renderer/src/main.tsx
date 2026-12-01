// Must stay the first import. In development @vitejs/plugin-react normally sets up
// React Fast Refresh with an inline <script>, which index.html's Content-Security-Policy
// (default-src 'self') blocks. Importing the same setup as a module is allowed.
// It resolves to an empty module in production builds.
import '@vitejs/plugin-react/preamble'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('#root element is missing from index.html')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
)
