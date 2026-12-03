/**
 * Reine Hilfsfunktionen rund um Adressen und Regeln – ohne Browser, ohne Effect.
 * Dadurch direkt und schnell testbar.
 */

/** „Echte“ Adresse (keine leere Neuer-Tab-Seite, keine Browser-internen Seiten). */
export const isRealUrl = (url: string | undefined | null): url is string =>
  !!url && /^(https?|file|ftp):/i.test(url)

export const hostOf = (url: string): string => {
  try {
    const u = new URL(url)
    return u.hostname.replace(/^www\./, "") || u.protocol.replace(":", "")
  } catch {
    return url || ""
  }
}

const escapeRe = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")

/**
 * Regel-Syntax (eine Regel pro Zeile):
 *   youtube.com        → Domain inkl. Subdomains (m.youtube.com, www.youtube.com)
 *   youtube            → Domain enthält „youtube“
 *   github.com/firma   → Adresse beginnt mit github.com/firma
 *   *.google.*         → Platzhalter * für beliebige Zeichen
 */
export const ruleMatches = (ruleIn: string, url: string): boolean => {
  let rule = (ruleIn || "").trim().toLowerCase()
  if (!rule || !url) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (!/^(https?|file|ftp):$/.test(u.protocol)) return false
  const host = u.hostname.replace(/^www\./, "").toLowerCase()
  const rest = url.toLowerCase().replace(/^[a-z]+:\/\/(www\.)?/, "")
  rule = rule.replace(/^[a-z]+:\/\/(www\.)?/, "").replace(/^www\./, "")
  if (rule.includes("*")) {
    const re = new RegExp("^" + rule.split("*").map(escapeRe).join(".*") + "$")
    return re.test(host) || re.test(rest)
  }
  if (rule.includes("/")) return rest.startsWith(rule)
  if (!rule.includes(".")) return host.includes(rule)
  return host === rule || host.endsWith("." + rule)
}

export interface RuleGroup {
  readonly active: boolean
  readonly rules: ReadonlyArray<string>
}

/** Erster Bereich (in Reihenfolge), dessen Regeln auf die Adresse passen. */
export const findRuleGroup = <G extends RuleGroup>(groups: ReadonlyArray<G>, url: string, onlyActive: boolean): G | null => {
  for (const g of groups) {
    if (onlyActive && !g.active) continue
    if ((g.rules || []).some((r) => ruleMatches(r, url))) return g
  }
  return null
}
