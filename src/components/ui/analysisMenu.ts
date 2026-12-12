import { isSameEndpoint, type IslSettings } from "../../lib/isl/types";

export const analysisGroups = [
  { title: "通信・カバー範囲", tools: [
    { name: "地上局アクセス設計", question: "いつ、何分間、衛星が見える？" },
    { name: "全球アクセス設計", question: "緯度によって見える時間はどう変わる？" },
    { name: "RF回線設計", question: "衛星1機と地上局1局の通信時間とデータ量の目安は？" },
    { name: "ISL経路タイムライン解析", question: "衛星間リンクの遅延や経路はどう変わる？" },
  ] },
  { title: "軌道・電力・接近", tools: [
    { name: "軌道寿命・推進剤設計", question: "軌道維持に必要な燃料はどれくらい？" },
    { name: "日照・電力成立性評価", question: "日陰でもバッテリーは持つ？" },
    { name: "近接接近評価", question: "いつ、どこまで衛星同士が近づく？" },
  ] },
  { title: "設計案の比較・概算", tools: [
    { name: "コンステレーション設計比較", question: "要求を最も満たす衛星配置はどれ？" },
    { name: "軌道計算機", question: "速度や周期、ΔV をすぐに計算したい" },
  ] },
] as const;

type Tool = typeof analysisGroups[number]["tools"][number];
export type AnalysisType = Tool["name"] | "";

export function analysisTitle(type: AnalysisType) {
  return type === "RF回線設計" ? "RF回線設計（簡易解析）" : type;
}

/** Standalone calculators and previously saved comparison cases need no live scenario. */
export function missingInput(type: AnalysisType, satellites: number, stations: number,
  { endpointA, endpointB }: Pick<IslSettings, "endpointA" | "endpointB">) {
  if (!type || type === "軌道計算機" || type === "軌道寿命・推進剤設計" || type === "コンステレーション設計比較") return null;
  if (type === "近接接近評価" && satellites < 2) return "衛星を2機以上登録してください";
  if (!satellites) return "衛星またはコンステレーションを追加してください";
  if (!stations && (type === "地上局アクセス設計" || type === "RF回線設計")) return "地上局を追加してください";
  if (type === "ISL経路タイムライン解析" && (!endpointA || !endpointB || isSameEndpoint(endpointA, endpointB))) {
    return "異なる2地点を選んでください";
  }
  return null;
}
