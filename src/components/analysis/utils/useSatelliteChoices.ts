import { useMemo } from "react";
import { buildSelectableSatellites, satellitePickerLabel } from "../../../lib/analysisSatellites";

export function useSatelliteChoices(satText: string, constText: string, onParseError: "throw" | "empty") {
  return useMemo(() => {
    try {
      return buildSelectableSatellites(satText, constText).map((item, index) => ({
        ...item,
        label: satellitePickerLabel(item.spec, index),
      }));
    } catch (error) {
      if (onParseError === "throw") throw error;
      return [];
    }
  }, [satText, constText, onParseError]);
}
