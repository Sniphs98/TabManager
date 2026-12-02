/** Die Teile der Browser-Objekte, die die Erweiterung benutzt (Chrome und Firefox). */

export interface BrowserTab {
  id: number
  windowId: number
  index: number
  url?: string
  pendingUrl?: string
  title?: string
  favIconUrl?: string
  /** -1 = in keiner Tabgruppe */
  groupId: number
  pinned: boolean
  active: boolean
  incognito: boolean
  discarded?: boolean
  openerTabId?: number
}

export interface BrowserWindow {
  id: number
  type: string
  incognito: boolean
  focused?: boolean
}

export interface BrowserTabGroup {
  id: number
  windowId: number
  title?: string
  color?: string
}

export interface TabChangeInfo {
  url?: string
  title?: string
  favIconUrl?: string
  groupId?: number
  status?: string
}

export interface RemoveInfo {
  windowId: number
  isWindowClosing: boolean
}

export interface CreateTabProps {
  url?: string
  active?: boolean
  windowId?: number
  /** nur Firefox: Tab anlegen, aber nicht laden */
  discarded?: boolean
  title?: string
}
