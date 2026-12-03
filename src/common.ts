/**
 * Gemeinsame Hilfen für die Verwaltungsseite (manager.js).
 * Wird als eigenes Skript gebündelt und stellt sie – wie bisher – als globales `TB` bereit.
 */
import { COLORS } from "./shared/colors.js"
import { findRuleGroup, hostOf, isRealUrl, ruleMatches } from "./shared/rules.js"

const g = globalThis as any
const api = g.browser ?? g.chrome

const MANAGER_URL: string = api.runtime.getURL("manager.html")

g.TB = {
  api,
  COLORS,
  IS_FIREFOX: api.runtime.getURL("").startsWith("moz-extension:"),
  NATIVE_GROUPS: !!(api.tabs && api.tabs.group && api.tabGroups),
  MANAGER_URL,
  isManagerUrl: (url: string | undefined) => !!url && url.startsWith(MANAGER_URL),
  isRealUrl,
  hostOf,
  ruleMatches,
  findRuleGroup,
  uid: () => (g.crypto?.randomUUID ? g.crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36))
}
