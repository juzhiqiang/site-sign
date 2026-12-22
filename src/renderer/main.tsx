import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/base.css'
import './styles/shell.css'
import './styles/controls.css'
import './styles/workspace.css'
import './styles/drawer.css'
import './styles/browser.css'
import './styles/logs.css'
import './styles/prompts.css'
import './styles/settings.css'
import { App } from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
