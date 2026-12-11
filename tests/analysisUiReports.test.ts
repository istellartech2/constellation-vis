import { describe, expect, it } from "bun:test";
import {
  analyzeOrbitMaintenance,
  createDefaultMaintenanceInput,
  createDesignSatelliteSpec,
} from "../src/lib/orbitMaintenanceAnalysis";
import { analyzeSolarPower, createDefaultSolarPowerInput } from "../src/lib/solarPowerAnalysis";
import { getChartTheme } from "../src/components/analysis/utils/chartTheme";
import { createAltitudeTimelineOption } from "../src/components/analysis/utils/maintenanceReport";
import { createSummaryHtml, createRepresentativeMinSocOption } from "../src/components/analysis/utils/solarReport";

const epoch = new Date("2025-05-20T00:00:00Z");
const orbit = createDefaultMaintenanceInput();
const spec = createDesignSatelliteSpec(orbit, epoch);

describe("analysis reports", () => {
  it("shows the perigee/apogee band only for a spread exceeding 1 km from mean altitude", () => {
    const result = analyzeOrbitMaintenance(spec, "Case A", epoch, orbit);
    const chart = (apogeeAltitudeKm: number) => createAltitudeTimelineOption({
      ...result,
      timeline: [{ ...result.timeline[0], altitudeKm: 550, perigeeAltitudeKm: 549, apogeeAltitudeKm }],
    }, getChartTheme());

    expect(chart(551).series).toMatchObject([{ name: "平均高度" }]);
    expect(chart(551.01).series).toMatchObject([
      { name: "近地点" }, { name: "近地点〜遠地点" }, { name: "平均高度" },
    ]);
  });

  it("uses the same verdict labels for a representative day and the exported report", () => {
    const result = analyzeSolarPower(spec, "Case A", epoch, createDefaultSolarPowerInput());
    for (const [designStatus, label] of [
      ["nominal", "成立"], ["warning", "要注意"], ["critical", "不成立"],
    ] as const) {
      const kpi = { ...result.currentDay, designStatus };
      const example = {
        ...result,
        currentDay: kpi,
        representativeDays: [{ ...result.representativeDays[0], kpi }],
      };
      const chart = createRepresentativeMinSocOption(example, getChartTheme());
      expect(chart.tooltip.formatter([{ dataIndex: 0 }])).toContain(`（${label}）`);
      expect(createSummaryHtml(example)).toContain(`<td>判定</td><td>${label}（`);
    }
  });
});
