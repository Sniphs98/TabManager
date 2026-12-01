/* Tab-Bereiche – gemeinsame Hilfsfunktionen (Hintergrund + Verwaltungsseite) */
(function (g) {
  'use strict';
  const api = g.browser ?? g.chrome;

  // Farben = Farben der Browser-Tabgruppen (Chrome & Firefox nutzen dieselben Namen)
  const COLORS = {
    blue:   { label: 'Blau',   hex: '#0A84FF' },
    green:  { label: 'Grün',   hex: '#30B25B' },
    red:    { label: 'Rot',    hex: '#FF453A' },
    yellow: { label: 'Gelb',   hex: '#F5B700' },
    orange: { label: 'Orange', hex: '#FF9F0A' },
    pink:   { label: 'Pink',   hex: '#FF375F' },
    purple: { label: 'Lila',   hex: '#AF52DE' },
    cyan:   { label: 'Türkis', hex: '#12A5C4' },
    grey:   { label: 'Grau',   hex: '#8E8E93' }
  };

  const IS_FIREFOX = api.runtime.getURL('').startsWith('moz-extension:');
  const NATIVE_GROUPS = !!(api.tabs && api.tabs.group && api.tabGroups);
  const MANAGER_URL = api.runtime.getURL('manager.html');

  function isManagerUrl(url) {
    return !!url && url.startsWith(MANAGER_URL);
  }

  // „Echte“ Adresse (keine leere Neuer-Tab-Seite)
  function isRealUrl(url) {
    return !!url && /^(https?|file|ftp):/i.test(url);
  }

  function hostOf(url) {
    try {
      const u = new URL(url);
      return u.hostname.replace(/^www\./, '') || u.protocol.replace(':', '');
    } catch { return url || ''; }
  }

  function escapeRe(s) { return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'); }

  /**
   * Regel-Syntax (eine Regel pro Zeile):
   *   youtube.com        → Domain inkl. Subdomains (m.youtube.com, www.youtube.com)
   *   youtube            → Domain enthält „youtube“
   *   github.com/firma   → Adresse beginnt mit github.com/firma
   *   *.google.*         → Platzhalter * für beliebige Zeichen
   */
  function ruleMatches(rule, url) {
    rule = (rule || '').trim().toLowerCase();
    if (!rule || !url) return false;
    let u;
    try { u = new URL(url); } catch { return false; }
    if (!/^(https?|file|ftp):$/.test(u.protocol)) return false;
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const rest = url.toLowerCase().replace(/^[a-z]+:\/\/(www\.)?/, '');
    rule = rule.replace(/^[a-z]+:\/\/(www\.)?/, '').replace(/^www\./, '');
    if (rule.includes('*')) {
      const re = new RegExp('^' + rule.split('*').map(escapeRe).join('.*') + '$');
      return re.test(host) || re.test(rest);
    }
    if (rule.includes('/')) return rest.startsWith(rule);
    if (!rule.includes('.')) return host.includes(rule);
    return host === rule || host.endsWith('.' + rule);
  }

  function findRuleGroup(groups, url, onlyActive) {
    for (const grp of groups) {
      if (onlyActive && !grp.active) continue;
      if ((grp.rules || []).some(r => ruleMatches(r, url))) return grp;
    }
    return null;
  }

  function uid() {
    return (g.crypto && g.crypto.randomUUID) ? g.crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  g.TB = { api, COLORS, IS_FIREFOX, NATIVE_GROUPS, MANAGER_URL, isManagerUrl, isRealUrl, hostOf, ruleMatches, findRuleGroup, uid };
})(globalThis);
