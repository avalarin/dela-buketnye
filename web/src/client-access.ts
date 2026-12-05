import {createContext} from 'react'

export const ClientAccess = createContext({admin: false, revision: 0, changed: () => {}})
