import type {ReactNode} from 'react'

const book = <path d="M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14"/>
const people = <><circle cx="9" cy="8" r="3"/><path d="M3 20v-3a6 6 0 0 1 12 0v3m2-15a3 3 0 0 1 0 6m1 3q4 1 3 6"/></>
const list = <path d="M8 6h12M8 12h12M8 18h12M3 6h1m-1 6h1m-1 6h1"/>

const symbols: Record<string, ReactNode> = {
  '': <path d="m3 11 9-8 9 8v9h-6v-6H9v6H3z"/>,
  sales: <path d="M4 7h16l-1 14H5zM8 8V6a4 4 0 0 1 8 0v2"/>,
  bouquets: <path d="M12 14c-6 2-9-4-5-6-1-5 5-7 6-2 4-4 8 1 4 4 4 4-1 7-5 4zm0 0v7m0-3 5-2"/>,
  recipes: book,
  clients: people,
  products: book,
  receipts: <path d="M5 3h10l4 4v14l-3-2-3 2-3-2-3 2-2-1zM8 9h8m-8 4h8"/>,
  batches: <path d="m3 7 9-4 9 4-9 5-9-5zm0 0v10l9 5 9-5V7m-9 5v10"/>,
  inventory: <><rect x="4" y="4" width="16" height="17" rx="2"/><path d="M9 3h6v3H9zm-2 10 3 3 6-6"/></>,
  movements: <path d="M3 7h16m-4-4 4 4-4 4m6 6H5m4-4-4 4 4 4"/>,
  reports: <path d="M3 3v18h18M7 16v-4m5 4V7m5 9v-6"/>,
  shop: <path d="M4 10v10h16V10M2 9l2-6h16l2 6q-2 4-5 1-2 3-5 0-3 3-5 0-3 3-5-1z"/>,
  loyalty: <path d="M3 9h18v4H3zm2 4v8h14v-8M12 9v12m0-12C2 10 5 0 9 4zm0 0c10 1 7-9 3-5z"/>,
  categories: list,
  staff: people,
  logout: <path d="M10 4H4v16h6m-2-8h13m-5-5 5 5-5 5"/>,
}

export function SidebarIcon({section}: {section: string}) {
  return <svg className="sidebar-icon" viewBox="0 0 24 24" width="17" height="17"
    fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false">{symbols[section] ?? list}</svg>
}
