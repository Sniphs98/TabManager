/** Farben = Farben der Browser-Tabgruppen (Chrome & Firefox nutzen dieselben Namen). */
export const COLORS = {
  blue: { label: "Blau", hex: "#0A84FF" },
  green: { label: "Grün", hex: "#30B25B" },
  red: { label: "Rot", hex: "#FF453A" },
  yellow: { label: "Gelb", hex: "#F5B700" },
  orange: { label: "Orange", hex: "#FF9F0A" },
  pink: { label: "Pink", hex: "#FF375F" },
  purple: { label: "Lila", hex: "#AF52DE" },
  cyan: { label: "Türkis", hex: "#12A5C4" },
  grey: { label: "Grau", hex: "#8E8E93" }
} as const

export type ColorName = keyof typeof COLORS

export const isColorName = (c: unknown): c is ColorName => typeof c === "string" && c in COLORS
