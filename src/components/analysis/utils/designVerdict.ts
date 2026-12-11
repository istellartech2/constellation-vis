import type { VerdictTone } from "../AnalysisLayout";

export const designVerdict = {
  nominal: { tone: "ok", label: "成立" },
  warning: { tone: "warn", label: "要注意" },
  critical: { tone: "ng", label: "不成立" },
} satisfies Record<string, { tone: VerdictTone; label: string }>;
