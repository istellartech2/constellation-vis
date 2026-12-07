/**
 * Cross-check against Orbital Engineering Lab (OEL, Apache-2.0).
 *
 * tests/oel_reference_data.json is produced by running OEL's own Python
 * implementation (tests/generate_oel_reference_data.py, pure-Python numeric
 * backend). Every numeric output field OEL reports is compared with the
 * TypeScript port, field by field. Fields OEL reports that the port does not
 * compute must be listed in NOT_PORTED so that gaps are explicit.
 */
import { describe, expect, it } from "bun:test";
import reference from "./oel_reference_data.json";
import * as core from "../src/lib/orbitalCalculator/core";
import {
  computeLinkLedger,
  DEFAULT_LINK_BUDGET_PARAMS,
  freeSpacePathLossDb,
  noiseDensityDbwHz,
  p618RainAttenuationDb,
  p838RainCoefficients,
  p838SpecificRainAttenuationDbPerKm,
} from "../src/lib/linkBudget";
import {
  collisionProbability2d,
  encounterGeometry,
  projectToEncounterPlane,
  ricBasis,
  ricSigmaToEciCovariance,
  type Vec3,
} from "../src/lib/conjunction";

type Json = number | boolean | null | Json[] | { [key: string]: Json };
interface Case {
  group: string;
  fn: string;
  args: Record<string, Json>;
  out: Record<string, Json>;
}

const cases = (reference as unknown as { cases: Case[] }).cases;

/** Flatten nested arrays/objects to "key_0_1" style numeric leaves. */
function flatten(value: Json | undefined, prefix: string, into: Map<string, number | null>): void {
  if (value === undefined) return;
  if (value === null) {
    into.set(prefix, null);
  } else if (typeof value === "number") {
    into.set(prefix, value);
  } else if (typeof value === "boolean") {
    into.set(prefix, value ? 1 : 0);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => flatten(v, `${prefix}_${i}`, into));
  } else {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}_${k}` : k, into);
  }
}

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** TS result → map keyed by OEL field names (snake_case + per-function aliases). */
function toOelKeys(ts: Record<string, unknown>, aliases: Record<string, string> = {}): Map<string, number | null> {
  const renamed: Record<string, Json> = {};
  for (const [k, v] of Object.entries(ts)) {
    if (typeof v === "string") continue;
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) continue;
    renamed[aliases[k] ?? snake(k)] = v as Json;
  }
  const flat = new Map<string, number | null>();
  flatten(renamed, "", flat);
  return flat;
}

const n = (x: Json): number => x as number;

// ---------------------------------------------------------------- dispatch: OEL function -> TS port

type Port = (a: Record<string, Json>) => { value: Record<string, unknown>; aliases?: Record<string, string> };

const HOHMANN_ALIASES = {
  firstBurnKmS: "first_burn_delta_v_km_s",
  secondBurnKmS: "second_burn_delta_v_km_s",
  totalKmS: "total_delta_v_km_s",
  transferSemiMajorAxisKm: "transfer_semimajor_axis_km",
};
const RENDEZVOUS_ALIASES = { targetTravelDeg: "target_travel_during_transfer_deg", transferSemiMajorAxisKm: "transfer_semimajor_axis_km" };

const PORTS: Record<string, Port> = {
  circular_orbit_from_altitude: (a) => ({ value: { ...core.circularOrbitFromAltitude(n(a.altitude_km)) } }),
  altitude_from_period: (a) => ({ value: core.altitudeFromPeriod(n(a.period_s)) }),
  geosynchronous_orbit: () => ({ value: core.geosynchronousOrbit() }),
  vis_viva_velocity: (a) => ({ value: { velocityKmS: core.visVivaVelocity(n(a.radius_km), n(a.semi_major_axis_km)) } }),
  apogee_perigee_from_elements: (a) => ({ value: core.apogeePerigeeFromElements(n(a.semi_major_axis_km), n(a.eccentricity)) }),
  elements_from_apogee_perigee_altitudes: (a) => ({
    value: core.elementsFromApogeePerigeeAltitudes(n(a.perigee_altitude_km), n(a.apogee_altitude_km)),
  }),
  apogee_perigee_velocities_from_altitudes: (a) => ({ value: core.apsisVelocities(n(a.perigee_altitude_km), n(a.apogee_altitude_km)) }),
  classical_coe_to_rv: (a) => {
    const rv = core.coeToRv(n(a.semi_major_axis_km), n(a.eccentricity), n(a.inclination_deg), n(a.raan_deg), n(a.argp_deg), n(a.true_anomaly_deg));
    return { value: rv, aliases: { positionKm: "position_eci_km", velocityKmS: "velocity_eci_km_s" } };
  },
  rv_to_robust_elements: (a) => ({
    value: core.rvToRobustElements(a.r as Vec3, a.v as Vec3),
    aliases: { argPerigeeRateDegDay: "argument_of_perigee_rate_deg_day" },
  }),
  hohmann_transfer_between_circular_orbits: (a) => ({
    value: core.hohmannTransfer(n(a.initial_altitude_km), n(a.final_altitude_km)),
    aliases: HOHMANN_ALIASES,
  }),
  hohmann_rendezvous_phase_angle: (a) => ({
    value: core.hohmannRendezvousPhaseAngle(n(a.initial_altitude_km), n(a.target_altitude_km)),
    aliases: RENDEZVOUS_ALIASES,
  }),
  hohmann_rendezvous_wait_time: (a) => ({
    value: core.hohmannRendezvousWaitTime(n(a.initial_altitude_km), n(a.target_altitude_km), n(a.current_phase_angle_deg)),
    aliases: RENDEZVOUS_ALIASES,
  }),
  plane_change_delta_v: (a) => ({ value: { deltaVKmS: core.planeChangeDeltaV(n(a.speed_km_s), n(a.angle_deg)) }, aliases: { deltaVKmS: "delta_v_km_s" } }),
  combined_speed_plane_change_delta_v: (a) => ({
    value: { deltaVKmS: core.combinedPlaneChangeDeltaV(n(a.initial_speed_km_s), n(a.final_speed_km_s), n(a.angle_deg)) },
    aliases: { deltaVKmS: "delta_v_km_s" },
  }),
  sun_synchronous_inclination_from_altitude: (a) => ({ value: core.sunSynchronousInclination(n(a.altitude_km), n(a.eccentricity)) }),
  j2_secular_rates_from_elements: (a) => ({
    value: core.j2SecularRates(n(a.semi_major_axis_km), n(a.eccentricity), n(a.inclination_deg)),
    aliases: { argPerigeeRateDegDay: "argument_of_perigee_rate_deg_day", periodS: "orbital_period_s" },
  }),
  phasing_drift_from_altitude_change: (a) => ({
    value: core.phasingDriftFromAltitudeChange(n(a.reference_altitude_km), n(a.phasing_altitude_change_km)),
    aliases: { driftRateMS: "drift_rate_m_s" },
  }),
  hcw_intrack_drift_estimate: (a) => ({
    value: core.hcwIntrackDrift(n(a.altitude_km), n(a.radial_offset_m), n(a.intrack_velocity_bias_m_s), n(a.duration_orbits)),
  }),
  circular_eclipse_estimate: (a) => ({
    value: core.circularEclipseEstimate(n(a.altitude_km), n(a.beta_angle_deg)),
    aliases: { periodS: "orbital_period_s" },
  }),
  ground_track_drift_from_altitude: (a) => ({ value: core.groundTrackDrift(n(a.altitude_km)), aliases: { periodS: "orbital_period_s" } }),
  repeat_ground_track_approximation: (a) => ({ value: core.repeatGroundTrackApproximation(n(a.altitude_km), n(a.max_days)) }),
  entry_interface_estimate: (a) => ({
    value: core.entryInterfaceEstimate(n(a.apogee_altitude_km), n(a.perigee_altitude_km), n(a.interface_altitude_km)),
  }),
  rocket_equation_delta_v: (a) => ({ value: { deltaVMS: core.rocketEquationDeltaV(n(a.isp_s), n(a.mass_ratio)) }, aliases: { deltaVMS: "delta_v_m_s" } }),
  rocket_equation_mass_ratio: (a) => ({ value: core.rocketEquationMassRatio(n(a.delta_v_m_s), n(a.isp_s)) }),
  mission_recovery_from_intrack_impulse: (a) => ({
    value: core.missionRecoveryFromIntrackImpulse(
      n(a.reference_altitude_km),
      n(a.disturbance_delta_v_m_s),
      n(a.spacecraft_mass_kg),
      n(a.isp_s),
      n(a.slot_tolerance_deg),
    ),
    aliases: { recoveryDeltaVMS: "recovery_delta_v_m_s", totalEventDeltaVMS: "total_event_delta_v_m_s" },
  }),
  atmospheric_density_from_altitude: (a) => ({ value: { densityKgM3: core.densityUssa1976(n(a.altitude_km)) } }),
  ballistic_coefficient: (a) => ({
    value: { ballisticCoefficientKgM2: core.ballisticCoefficient(n(a.mass_kg), n(a.drag_coefficient), n(a.drag_area_m2)) },
  }),
  drag_force_acceleration_from_altitude: (a) => ({
    value: core.dragAtAltitude(n(a.altitude_km), n(a.mass_kg), n(a.drag_coefficient), n(a.drag_area_m2)),
    aliases: { speedMS: "circular_speed_m_s", forceN: "drag_force_n", accelerationMS2: "drag_accel_m_s2" },
  }),
  circular_orbit_drag_decay_rate: (a) => ({
    value: core.circularDecayRate(n(a.altitude_km), n(a.ballistic_coefficient_kg_m2)),
    aliases: { decayRateMS: "decay_rate_m_s" },
  }),
  drag_lifetime_range_estimate: (a) => ({
    value: core.dragLifetimeRange(n(a.initial_altitude_km), n(a.ballistic_coefficient_kg_m2), n(a.deorbit_altitude_km)),
    aliases: { lowDragS: "low_drag_lifetime_s", nominalS: "nominal_lifetime_s", highDragS: "high_drag_lifetime_s" },
  }),

  p838_3: (a) => {
    const { k, alpha } = p838RainCoefficients(n(a.frequency_ghz), n(a.elevation_deg), n(a.polarization_tilt_deg));
    const gamma = p838SpecificRainAttenuationDbPerKm(n(a.frequency_ghz), n(a.rain_rate_mm_h), n(a.elevation_deg), n(a.polarization_tilt_deg));
    return { value: { k, alpha, specificAttenuationDbKm: gamma } };
  },
  p618_14_rain_attenuation: (a) => ({
    value: {
      attenuationDb: p618RainAttenuationDb({
        frequencyGHz: n(a.frequency_ghz),
        elevationDeg: n(a.elevation_deg),
        stationLatitudeDeg: n(a.station_latitude_deg),
        stationHeightKm: n(a.station_height_km),
        rainHeightKm: n(a.rain_height_km),
        rainRateR001MmH: n(a.rain_rate_r001_mm_h),
        polarizationTiltDeg: n(a.polarization_tilt_deg),
        exceedancePercent: n(a.exceedance_percentage),
      }),
    },
  }),
  free_space_link_ledger: (a) => {
    const params = {
      ...DEFAULT_LINK_BUDGET_PARAMS,
      frequencyGHz: n(a.frequency_ghz),
      txPowerW: n(a.tx_power_w),
      txGainDbi: n(a.tx_gain_dbi),
      rxGainDbi: n(a.rx_gain_dbi),
      dataRateBps: n(a.data_rate_bps),
      systemNoiseTempK: n(a.system_noise_temperature_k),
      requiredEbN0Db: n(a.required_eb_n0_db),
      txLineLossDb: n(a.tx_line_loss_db),
      rxLineLossDb: n(a.rx_line_loss_db),
      miscLossDb: n(a.misc_loss_db),
      gaseousZenithLossDb: 0,
      rainRateR001MmH: 0,
      requiredMarginDb: 0,
    };
    const ledger = computeLinkLedger(n(a.range_km), 45, { latitudeDeg: 35, heightKm: 0 }, params);
    return {
      value: {
        ...ledger,
        txPowerDbw: 10 * Math.log10(params.txPowerW),
        noiseDensityDbwHz: noiseDensityDbwHz(params.systemNoiseTempK),
        fsplCheck: freeSpacePathLossDb(n(a.range_km), params.frequencyGHz * 1e9),
        marginPass: ledger.marginDb >= 0,
      },
      aliases: { fsplDb: "free_space_path_loss_db", eirpDbw: "eirp_dbw", fsplCheck: "_fspl_check" },
    };
  },

  collision_probability_2d: (a) => {
    const cov = a.covariance_plane_km2 as [[number, number], [number, number]];
    return { value: { collisionProbability: collisionProbability2d(a.mean_plane_km as [number, number], cov, n(a.hard_body_radius_km)) } };
  },
  ric_basis: (a) => {
    const s = a.state_eci_km_km_s as number[];
    const rows = ricBasis([s[0], s[1], s[2]], [s[3], s[4], s[5]]);
    // OEL returns the R, I, C unit vectors as matrix columns.
    const columns = [0, 1, 2].map((i) => [0, 1, 2].map((j) => rows[j][i]));
    return { value: { basisColumns: columns } };
  },
  project_combined_covariance: (a) => {
    const s1 = a.primary_state as number[];
    const s2 = a.secondary_state as number[];
    const r1: Vec3 = [s1[0], s1[1], s1[2]];
    const v1: Vec3 = [s1[3], s1[4], s1[5]];
    const r2: Vec3 = [s2[0], s2[1], s2[2]];
    const v2: Vec3 = [s2[3], s2[4], s2[5]];
    const km = (m: Json) => (m as number[]).map((x) => x / 1000) as Vec3;
    const c1 = ricSigmaToEciCovariance(km(a.primary_sigma_ric_m), r1, v1);
    const c2 = ricSigmaToEciCovariance(km(a.secondary_sigma_ric_m), r2, v2);
    const combined = [0, 1, 2].map((i) => [0, 1, 2].map((j) => c1[i][j] + c2[i][j])) as [Vec3, Vec3, Vec3];
    const geometry = encounterGeometry(r1, v1, r2, v2);
    const plane = projectToEncounterPlane(combined, geometry.basisRows);
    const tr = plane[0][0] + plane[1][1];
    const det = plane[0][0] * plane[1][1] - plane[0][1] * plane[1][0];
    const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    return {
      value: {
        encounterPlaneCovarianceKm2: plane,
        sigmaMajorKm: Math.sqrt(tr / 2 + disc),
        sigmaMinorKm: Math.sqrt(tr / 2 - disc),
        basisRows: geometry.basisRows,
      },
      aliases: { basisRows: "_basis_rows" },
    };
  },
};

/**
 * OEL output fields that the port intentionally does not return (echoed
 * inputs are skipped automatically). Keep this list short and explained.
 */
const NOT_PORTED: Record<string, string[]> = {
  // The port returns only r and v; OEL also echoes the element set and derived radii/period.
  classical_coe_to_rv: [
    "radius_km", "speed_km_s", "argument_of_latitude_deg", "longitude_of_perigee_deg", "true_longitude_deg",
    "perigee_altitude_km", "apogee_altitude_km", "period_s",
  ],
  // Echo of the input state and apsis radii (altitudes are compared).
  rv_to_robust_elements: ["position_eci_km", "velocity_eci_km_s", "perigee_radius_km", "apogee_radius_km"],
  // Intermediate radii / mean motions (transfer time, phase angle and rates are compared).
  hohmann_rendezvous_phase_angle: ["initial_radius_km", "target_radius_km", "transfer_semimajor_axis_km", "initial_mean_motion_rad_s", "target_mean_motion_rad_s"],
  hohmann_rendezvous_wait_time: [],
  // Equals the target rate by construction (the target rate is compared).
  sun_synchronous_inclination_from_altitude: ["nodal_precession_deg_day"],
  j2_secular_rates_from_elements: ["mean_motion_rad_s"],
  phasing_drift_from_altitude_change: ["altitude_change_km", "reference_mean_motion_rad_s", "phasing_mean_motion_rad_s"],
  circular_eclipse_estimate: ["orbit_radius_km"],
  entry_interface_estimate: ["interface_radius_km"],
  mission_recovery_from_intrack_impulse: ["reference_radius_km", "disturbed_speed_km_s", "recovery_propellant_fraction", "max_phasing_orbits", "slot_recovery_found"],
  // Same quantity in another unit (m/s and km/day are compared).
  circular_orbit_drag_decay_rate: ["decay_rate_m_day"],
  // Fixed settings echoed by OEL (the port uses the same 0.3 / 1 / 3 and 1 km).
  drag_lifetime_range_estimate: ["low_drag_density_scale", "nominal_density_scale", "high_drag_density_scale", "integration_step_km"],
};

// ---------------------------------------------------------------- tolerances

/**
 * Closed-form ports agree with OEL to rounding (observed ≤ 1e-14 relative).
 * Pc uses a different adaptive quadrature (SciPy quad vs adaptive Simpson);
 * observed agreement is ~2e-10 relative.
 */
function tolerance(fn: string): { rel: number; abs: number } {
  if (fn === "collision_probability_2d") return { rel: 1e-8, abs: 1e-15 };
  return { rel: 1e-12, abs: 1e-12 };
}

function echoedInputs(c: Case): Set<string> {
  const flat = new Map<string, number | null>();
  flatten(c.args as Json, "", flat);
  return new Set(flat.keys());
}

describe("OEL reference cross-check", () => {
  it("reference data comes from OEL", () => {
    const meta = reference as unknown as { source: string; numeric_backend: string };
    expect(meta.source).toContain("orbital-engineering-lab");
    expect(meta.numeric_backend).toBe("python");
    expect(cases.length).toBeGreaterThan(200);
  });

  const byFn = new Map<string, Case[]>();
  for (const c of cases) byFn.set(c.fn, [...(byFn.get(c.fn) ?? []), c]);

  for (const [fn, fnCases] of byFn) {
    it(`${fn} (${fnCases.length} cases)`, () => {
      const port = PORTS[fn];
      expect(port, `no TS port registered for ${fn}`).toBeDefined();
      const failures: string[] = [];
      const unmapped = new Set<string>();
      let compared = 0;
      for (const c of fnCases) {
        const expected = new Map<string, number | null>();
        flatten(c.out as Json, "", expected);
        const inputs = echoedInputs(c);
        const { value, aliases } = port(c.args);
        const actual = toOelKeys(value, aliases);
        for (const [key, want] of expected) {
          if (NOT_PORTED[fn]?.some((prefix) => key === prefix || key.startsWith(`${prefix}_`))) continue;
          if (!actual.has(key)) {
            if (inputs.has(key)) continue;
            unmapped.add(key);
            continue;
          }
          const got = actual.get(key) ?? null;
          compared += 1;
          if (want === null || got === null) {
            if (want !== got) failures.push(`${JSON.stringify(c.args)} ${key}: OEL=${want} TS=${got}`);
            continue;
          }
          const { rel, abs } = tolerance(fn);
          const err = Math.abs(got - want);
          if (!(err <= abs || err <= rel * Math.abs(want))) {
            failures.push(`${JSON.stringify(c.args)} ${key}: OEL=${want} TS=${got} (rel ${(err / Math.abs(want)).toExponential(2)})`);
          }
        }
      }
      expect({ failures, unmapped: [...unmapped] }).toEqual({ failures: [], unmapped: [] });
      expect(compared).toBeGreaterThanOrEqual(fnCases.length);
    });
  }
});
