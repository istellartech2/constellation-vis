import { expect, it } from "bun:test";
import { analysisGroups, missingInput } from "../src/components/ui/analysisMenu";

const empty = { endpointA: null, endpointB: null };

it("lists each of the nine analyses once", () => {
  const names = analysisGroups.flatMap(group => group.tools.map(tool => tool.name));
  expect(names).toHaveLength(9);
  expect(new Set(names).size).toBe(names.length);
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
