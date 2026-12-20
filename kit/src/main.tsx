import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { KitRoot } from '@/kit/root'
import App from './App'
import './index.css'

// In dev, /?theme=<id> shows the page in one of theme.json's themes.
if (import.meta.env.DEV) {
  const theme = new URLSearchParams(location.search).get('theme')
  if (theme) document.documentElement.dataset.theme = theme
}

const root = createRoot(document.getElementById('root')!)

// The kit's examples: `pnpm dev` then open /?kitchen (every component), /?dashboard (the
// dashboard parts), /?board (a page with a board in front) or /?woven (tiles woven into the
// body), or `pnpm build:kitchen`, `build:dashboard`, `build:board`, `build:woven`. The checks on
// import.meta.env are written out so they are static: a normal `pnpm build` leaves the examples out.
const asks = (name: string) => new URLSearchParams(location.search).has(name)
const kitchen = (import.meta.env.DEV && asks('kitchen')) || import.meta.env.MODE === 'kitchen'
const dashboard = (import.meta.env.DEV && asks('dashboard')) || import.meta.env.MODE === 'dashboard'
const board = (import.meta.env.DEV && asks('board')) || import.meta.env.MODE === 'board'
const woven = (import.meta.env.DEV && asks('woven')) || import.meta.env.MODE === 'woven'

const show = (page: ReactNode) =>
  root.render(
    <StrictMode>
      <KitRoot>{page}</KitRoot>
    </StrictMode>,
  )

if (kitchen) {
  import('./examples/KitchenSink').then(({ default: KitchenSink }) => show(<KitchenSink />))
} else if (dashboard) {
  import('./examples/DashboardExample').then(({ default: DashboardExample }) => show(<DashboardExample />))
} else if (board) {
  import('./examples/BoardExample').then(({ default: BoardExample }) => show(<BoardExample />))
} else if (woven) {
  import('./examples/WovenExample').then(({ default: WovenExample }) => show(<WovenExample />))
} else {
  show(<App />)
}
