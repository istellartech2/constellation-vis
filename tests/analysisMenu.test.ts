import { expect, it } from "bun:test";
import { matchingAnalyses, missingInput } from "../src/components/ui/analysisMenu";

const empty = { endpointA: null, endpointB: null };

it("finds all nine tools by name, task and full-width technical keywords", () => {
  const results = (query: string) => matchingAnalyses(query).flatMap(group => group.tools.map(tool => tool.name));
  expect(new Set(results("")).size).toBe(9);
  expect(results("ＲＦ　降雨")).toEqual(["RF回線設計"]);
  expect(results("燃料")).toEqual(["軌道寿命・推進剤設計"]);
  expect(results("遅延")).toEqual(["ISL経路タイムライン解析"]);
  expect(results("missing")).toEqual([]);
});

it("requires only the inputs consumed by the selected analysis", () => {
  for (const tool of ["軌道計算機", "軌道寿命・推進剤設計", "コンステレーション設計比較"] as const) {
    expect(missingInput(tool, 0, 0, empty)).toBeNull();
  }
  expect(missingInput("全球アクセス設計", 1, 0, empty)).toBeNull();
  expect(missingInput("地上局アクセス設計", 1, 0, empty)).toContain("地上局");
  expect(missingInput("近接接近評価", 1, 0, empty)).toContain("2機");
  const endpointA = { kind: "adhoc" as const, name: "A", latitudeDeg: 5, longitudeDeg: 0, heightKm: 0, minElevationDeg: 10 };
  expect(missingInput("ISL経路タイムライン解析", 1, 0, { endpointA, endpointB: endpointA })).toContain("2地点");
  expect(missingInput("ISL経路タイムライン解析", 1, 0, { endpointA, endpointB: { ...endpointA, latitudeDeg: 10 } })).toBeNull();
});
