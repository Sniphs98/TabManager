import { describe, expect, it } from "vitest"
import { findRuleGroup, hostOf, isRealUrl, ruleMatches } from "../../src/shared/rules.js"

describe("ruleMatches", () => {
  it.each([
    ["youtube.com", "https://www.youtube.com/watch?v=1", true],
    ["youtube.com", "https://m.youtube.com/", true],
    ["youtube.com", "https://notyoutube.com/", false],
    ["youtube", "https://music.youtube.de/", true],
    ["github.com/firma", "https://github.com/firma/repo", true],
    ["github.com/firma", "https://github.com/andere/repo", false],
    ["*.atlassian.net", "https://team.atlassian.net/browse/X-1", true],
    ["https://www.youtube.com", "https://youtube.com/", true],
    ["youtube.com", "chrome://newtab/", false],
    ["", "https://youtube.com/", false]
  ])("%s ~ %s → %s", (rule, url, expected) => {
    expect(ruleMatches(rule, url)).toBe(expected)
  })
})

describe("findRuleGroup", () => {
  const groups = [
    { name: "A", active: false, rules: ["youtube.com"] },
    { name: "B", active: true, rules: ["youtube.com", "github.com"] }
  ]
  it("erster passender Bereich gewinnt", () => {
    expect(findRuleGroup(groups, "https://youtube.com/x", false)?.name).toBe("A")
  })
  it("nur eingeschaltete Bereiche, wenn verlangt", () => {
    expect(findRuleGroup(groups, "https://youtube.com/x", true)?.name).toBe("B")
    expect(findRuleGroup(groups, "https://example.org/", true)).toBeNull()
  })
})

describe("Adressen", () => {
  it("isRealUrl", () => {
    expect(isRealUrl("https://a.de")).toBe(true)
    expect(isRealUrl("chrome://newtab/")).toBe(false)
    expect(isRealUrl("about:blank")).toBe(false)
    expect(isRealUrl(undefined)).toBe(false)
  })
  it("hostOf entfernt www.", () => {
    expect(hostOf("https://www.example.org/a")).toBe("example.org")
  })
})
