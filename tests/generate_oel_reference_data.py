"""
Generate reference values from Orbital Engineering Lab (OEL) for the ported
mission-analysis tools (orbital calculator, RF link budget, conjunction Pc).

OEL: https://github.com/adamcohen8/orbital-engineering-lab (Apache-2.0).
It is not vendored. Clone it, install numpy + scipy, and run:

    python -I tests/generate_oel_reference_data.py <path-to-oel-clone> [out.json]

The output (default tests/oel_reference_data.json) is consumed by
tests/oelReference.test.ts. OEL's pure-Python numeric backend is used
everywhere (no Rust extension required).
"""

from __future__ import annotations

import dataclasses
import json
import math
import subprocess
import sys
from pathlib import Path


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    oel_root = Path(sys.argv[1]).resolve()
    out_path = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).with_name("oel_reference_data.json")
    sys.path.insert(0, str(oel_root))

    import numpy as np
    from sim.orbital_calculator import core
    from sim.pro_communications import atmosphere as atm
    from sim.analysis import conjunction_probability as cp
    from sim.analysis.directed_link import free_space_link_ledger

    def plain(value):
        if dataclasses.is_dataclass(value):
            value = dataclasses.asdict(value)
        if isinstance(value, dict):
            items = {k: plain(v) for k, v in value.items() if not isinstance(v, str)}
            return {k: v for k, v in items.items() if not (v is None and isinstance(value[k], (list, tuple)))}
        if isinstance(value, np.ndarray):
            return plain(value.tolist())
        if isinstance(value, (list, tuple)):
            if value and all(isinstance(v, str) for v in value):
                return None
            return [plain(v) for v in value]
        if isinstance(value, (bool, int, float)) or value is None:
            if isinstance(value, float) and not math.isfinite(value):
                return None
            return value
        if isinstance(value, np.generic):
            return plain(value.item())
        return None

    cases: list[dict] = []

    def add(group: str, fn: str, args: dict, out) -> None:
        cases.append({"group": group, "fn": fn, "args": args, "out": plain(out)})

    # ------------------------------------------------------------ orbital calculator
    calc = "orbitalCalculator"
    for h in (200.0, 550.0, 800.0, 20200.0):
        add(calc, "circular_orbit_from_altitude", {"altitude_km": h}, core.circular_orbit_from_altitude(h))
    for t in (5400.0, 6000.0, 43082.0):
        add(calc, "altitude_from_period", {"period_s": t}, core.altitude_from_period(t))
    add(calc, "geosynchronous_orbit", {}, core.geosynchronous_orbit())
    add(calc, "vis_viva_velocity", {"radius_km": 7000.0, "semi_major_axis_km": 8000.0}, core.vis_viva_velocity(7000.0, 8000.0))
    for a, e in ((7000.0, 0.01), (24500.0, 0.73)):
        add(calc, "apogee_perigee_from_elements", {"semi_major_axis_km": a, "eccentricity": e}, core.apogee_perigee_from_elements(a, e))
    for hp, ha in ((300.0, 600.0), (200.0, 35786.0)):
        add(calc, "elements_from_apogee_perigee_altitudes", {"perigee_altitude_km": hp, "apogee_altitude_km": ha},
            core.elements_from_apogee_perigee_altitudes(hp, ha))
        add(calc, "apogee_perigee_velocities_from_altitudes", {"perigee_altitude_km": hp, "apogee_altitude_km": ha},
            core.apogee_perigee_velocities_from_altitudes(hp, ha))
    rv_cases = [
        (7000.0, 0.01, 98.0, 40.0, 30.0, 60.0),
        (7000.0, 0.0, 51.6, 120.0, 0.0, 45.0),
        (8000.0, 0.2, 0.0, 0.0, 70.0, 100.0),
        (42164.0, 0.0, 0.0, 0.0, 0.0, 75.0),
        (26600.0, 0.74, 63.4, 300.0, 270.0, 10.0),
    ]
    for a, e, i, raan, argp, nu in rv_cases:
        args = {"semi_major_axis_km": a, "eccentricity": e, "inclination_deg": i, "raan_deg": raan,
                "argp_deg": argp, "true_anomaly_deg": nu}
        rv = core.classical_coe_to_rv(a, e, i, raan, argp, nu)
        add(calc, "classical_coe_to_rv", args, rv)
        out = plain(rv)
        r = out["position_eci_km"] if "position_eci_km" in out else None
        v = out["velocity_eci_km_s"] if "velocity_eci_km_s" in out else None
        if r is not None and v is not None:
            add(calc, "rv_to_robust_elements", {"r": r, "v": v}, core.rv_to_robust_elements(*r, *v))
    hyper_r, hyper_v = [7000.0, 0.0, 0.0], [0.0, 11.5, 1.0]
    add(calc, "rv_to_robust_elements", {"r": hyper_r, "v": hyper_v}, core.rv_to_robust_elements(*hyper_r, *hyper_v))
    for h0, h1 in ((300.0, 35786.0), (400.0, 800.0), (800.0, 400.0)):
        add(calc, "hohmann_transfer_between_circular_orbits", {"initial_altitude_km": h0, "final_altitude_km": h1},
            core.hohmann_transfer_between_circular_orbits(h0, h1))
        add(calc, "hohmann_rendezvous_phase_angle", {"initial_altitude_km": h0, "target_altitude_km": h1},
            core.hohmann_rendezvous_phase_angle(h0, h1))
        for phase in (10.0, 170.0, -60.0):
            add(calc, "hohmann_rendezvous_wait_time",
                {"initial_altitude_km": h0, "target_altitude_km": h1, "current_phase_angle_deg": phase},
                core.hohmann_rendezvous_wait_time(h0, h1, phase))
    for v, ang in ((7.5, 1.0), (3.07, 28.5), (7.0, 120.0)):
        add(calc, "plane_change_delta_v", {"speed_km_s": v, "angle_deg": ang}, core.plane_change_delta_v(v, ang))
    for v0, v1, ang in ((1.6, 3.07, 28.5), (7.7, 7.7, 0.0), (7.7, 7.69, 0.01), (3.0, 1.0, 179.0)):
        add(calc, "combined_speed_plane_change_delta_v",
            {"initial_speed_km_s": v0, "final_speed_km_s": v1, "angle_deg": ang},
            core.combined_speed_plane_change_delta_v(v0, v1, ang))
    for h, e in ((500.0, 0.0), (800.0, 0.0), (700.0, 0.05)):
        add(calc, "sun_synchronous_inclination_from_altitude", {"altitude_km": h, "eccentricity": e},
            core.sun_synchronous_inclination_from_altitude(h, eccentricity=e))
    for a, e, i in ((7000.0, 0.001, 98.0), (26560.0, 0.74, 63.4), (6878.0, 0.0, 51.6)):
        add(calc, "j2_secular_rates_from_elements", {"semi_major_axis_km": a, "eccentricity": e, "inclination_deg": i},
            core.j2_secular_rates_from_elements(a, e, i))
    for h, dh in ((550.0, 10.0), (550.0, -5.0)):
        add(calc, "phasing_drift_from_altitude_change", {"reference_altitude_km": h, "phasing_altitude_change_km": dh},
            core.phasing_drift_from_altitude_change(h, dh))
    for h, dr, dv, n in ((500.0, 100.0, 0.0, 1.0), (500.0, 0.0, 0.05, 3.0), (700.0, -40.0, 0.02, 2.5)):
        add(calc, "hcw_intrack_drift_estimate",
            {"altitude_km": h, "radial_offset_m": dr, "intrack_velocity_bias_m_s": dv, "duration_orbits": n},
            core.hcw_intrack_drift_estimate(h, dr, dv, n))
    for h, beta in ((400.0, 0.0), (550.0, 30.0), (800.0, 70.0)):
        add(calc, "circular_eclipse_estimate", {"altitude_km": h, "beta_angle_deg": beta},
            core.circular_eclipse_estimate(h, beta))
    for h in (400.0, 800.0):
        add(calc, "ground_track_drift_from_altitude", {"altitude_km": h}, core.ground_track_drift_from_altitude(h))
    for h, days in ((560.0, 5.0), (705.0, 16.0), (800.0, 3.0)):
        add(calc, "repeat_ground_track_approximation", {"altitude_km": h, "max_days": days},
            core.repeat_ground_track_approximation(h, days))
    for ha, hp, hi in ((400.0, 50.0, 120.0), (35786.0, 60.0, 122.0)):
        add(calc, "entry_interface_estimate",
            {"apogee_altitude_km": ha, "perigee_altitude_km": hp, "interface_altitude_km": hi},
            core.entry_interface_estimate(ha, hp, hi))
    for isp, mr in ((300.0, 1.5), (450.0, 4.0)):
        add(calc, "rocket_equation_delta_v", {"isp_s": isp, "mass_ratio": mr}, core.rocket_equation_delta_v(isp, mr))
    for dv, isp in ((100.0, 220.0), (3000.0, 320.0)):
        add(calc, "rocket_equation_mass_ratio", {"delta_v_m_s": dv, "isp_s": isp}, core.rocket_equation_mass_ratio(dv, isp))
    for h, dv, m, isp, tol in ((550.0, 0.5, 150.0, 220.0, 1.0), (550.0, -2.0, 150.0, 220.0, 1.0), (400.0, 0.05, 20.0, 60.0, 0.5)):
        add(calc, "mission_recovery_from_intrack_impulse",
            {"reference_altitude_km": h, "disturbance_delta_v_m_s": dv, "spacecraft_mass_kg": m, "isp_s": isp,
             "slot_tolerance_deg": tol},
            core.mission_recovery_from_intrack_impulse(h, dv, m, isp, slot_tolerance_deg=tol))
    for h in (0.0, 86.0, 150.0, 300.0, 400.0, 550.0, 799.0, 1000.0):
        add(calc, "atmospheric_density_from_altitude", {"altitude_km": h}, core.atmospheric_density_from_altitude(h))
    add(calc, "ballistic_coefficient", {"mass_kg": 100.0, "drag_coefficient": 2.2, "drag_area_m2": 1.0},
        core.ballistic_coefficient(100.0, 2.2, 1.0))
    add(calc, "drag_force_acceleration_from_altitude",
        {"altitude_km": 400.0, "mass_kg": 100.0, "drag_coefficient": 2.2, "drag_area_m2": 1.0},
        core.drag_force_acceleration_from_altitude(400.0, 100.0, 2.2, 1.0))
    for h, b in ((400.0, 50.0), (600.0, 100.0)):
        add(calc, "circular_orbit_drag_decay_rate", {"altitude_km": h, "ballistic_coefficient_kg_m2": b},
            core.circular_orbit_drag_decay_rate(h, b))
    for h0, b, hd in ((400.0, 50.0, 120.0), (550.0, 100.0, 150.0)):
        add(calc, "drag_lifetime_range_estimate",
            {"initial_altitude_km": h0, "ballistic_coefficient_kg_m2": b, "deorbit_altitude_km": hd},
            core.drag_lifetime_range_estimate(h0, b, hd))

    # ------------------------------------------------------------ link budget
    link = "linkBudget"
    for f in (2.2, 8.2, 10.0, 12.0, 20.0, 30.0, 45.0):
        for el in (10.0, 40.0, 90.0):
            for tilt in (0.0, 45.0, 90.0):
                k, alpha = atm.p838_3_rain_coefficients(f, elevation_deg=el, polarization_tilt_deg=tilt)
                gamma = atm.p838_3_specific_rain_attenuation(
                    f, rain_rate_mm_h=50.0, elevation_deg=el, polarization_tilt_deg=tilt, numeric_backend="python")
                add(link, "p838_3", {"frequency_ghz": f, "elevation_deg": el, "polarization_tilt_deg": tilt,
                                     "rain_rate_mm_h": 50.0},
                    {"k": float(k), "alpha": float(alpha), "specific_attenuation_db_km": float(gamma)})
    p618_inputs = []
    for f in (8.2, 12.0, 20.0, 30.0):
        for el in (5.0, 10.0, 25.0, 40.0, 70.0):
            for lat, p in ((35.7, 0.01), (35.7, 0.1), (35.7, 1.0), (10.0, 0.1), (10.0, 0.01), (60.0, 0.5)):
                p618_inputs.append((f, el, lat, 0.05, 4.5 if lat < 50 else 2.5, 50.0 if lat < 50 else 25.0, 45.0, p))
    p618_inputs.append((12.0, 30.0, 35.7, 5.0, 4.5, 50.0, 0.0, 0.01))  # station above rain height
    for f, el, lat, hs, hr, r001, tilt, p in p618_inputs:
        value = atm.p618_14_rain_attenuation(
            f, elevation_deg=el, station_latitude_deg=lat, station_height_km=hs, rain_height_km=hr,
            rain_rate_r001_mm_h=r001, polarization_tilt_deg=tilt, exceedance_percentage=p, numeric_backend="python")
        add(link, "p618_14_rain_attenuation",
            {"frequency_ghz": f, "elevation_deg": el, "station_latitude_deg": lat, "station_height_km": hs,
             "rain_height_km": hr, "rain_rate_r001_mm_h": r001, "polarization_tilt_deg": tilt,
             "exceedance_percentage": p},
            {"attenuation_db": float(value)})
    ledger_cases = [
        {"range_km": 1200.0, "frequency_ghz": 8.2, "tx_power_w": 5.0, "tx_gain_dbi": 6.0, "rx_gain_dbi": 47.0,
         "data_rate_bps": 50e6, "system_noise_temperature_k": 200.0, "required_eb_n0_db": 4.4,
         "tx_line_loss_db": 1.0, "rx_line_loss_db": 0.5, "misc_loss_db": 2.0},
        {"range_km": 2500.0, "frequency_ghz": 2.2, "tx_power_w": 2.0, "tx_gain_dbi": 0.0, "rx_gain_dbi": 35.0,
         "data_rate_bps": 64e3, "system_noise_temperature_k": 300.0, "required_eb_n0_db": 9.6,
         "tx_line_loss_db": 0.5, "rx_line_loss_db": 1.0, "misc_loss_db": 3.0},
        {"range_km": 900.0, "frequency_ghz": 26.0, "tx_power_w": 10.0, "tx_gain_dbi": 20.0, "rx_gain_dbi": 55.0,
         "data_rate_bps": 1e9, "system_noise_temperature_k": 250.0, "required_eb_n0_db": 6.0,
         "tx_line_loss_db": 0.0, "rx_line_loss_db": 0.0, "misc_loss_db": 0.0},
    ]
    for c in ledger_cases:
        ledger = free_space_link_ledger(
            np.asarray([c["range_km"]]), carrier_frequency_hz=c["frequency_ghz"] * 1e9, tx_power_w=c["tx_power_w"],
            tx_gain_dbi=c["tx_gain_dbi"], rx_gain_dbi=c["rx_gain_dbi"], data_rate_bps=c["data_rate_bps"],
            system_noise_temperature_k=c["system_noise_temperature_k"], required_eb_n0_db=c["required_eb_n0_db"],
            tx_line_loss_db=c["tx_line_loss_db"], rx_line_loss_db=c["rx_line_loss_db"],
            misc_loss_db=c["misc_loss_db"], numeric_backend="python")
        out = {k: v[0] for k, v in plain(ledger).items() if isinstance(v, list)}
        add(link, "free_space_link_ledger", c, out)

    # ------------------------------------------------------------ conjunction Pc
    conj = "conjunction"
    pc_cases = [
        ([0.0, 0.0], [[0.01, 0.0], [0.0, 0.01]], 0.01),
        ([0.2, 0.0], [[0.04, 0.0], [0.0, 0.01]], 0.02),
        ([0.5, 0.1], [[0.09, 0.03], [0.03, 0.02]], 0.015),
        ([1.0, 0.0], [[0.25, 0.0], [0.0, 0.0004]], 0.01),
        ([0.05, 0.0], [[1e-4, 0.0], [0.0, 1e-2]], 0.01),
        ([2.0, 0.0], [[0.01, 0.0], [0.0, 0.01]], 0.01),
        ([0.03, 0.02], [[2e-5, 1e-5], [1e-5, 4e-4]], 0.005),
        ([0.0, 0.3], [[0.5, -0.2], [-0.2, 0.3]], 0.02),
    ]
    for mean, cov, radius in pc_cases:
        result = cp.collision_probability_2d(mean, cov, radius, numeric_backend="python")
        add(conj, "collision_probability_2d", {"mean_plane_km": mean, "covariance_plane_km2": cov, "hard_body_radius_km": radius},
            {"collision_probability": result["collision_probability"]})
    states = [
        ([6878.0, 0.0, 0.0, 0.0, 7.6126, 0.0]),
        ([4000.0, 3000.0, 4500.0, -5.0, 1.5, 4.0]),
        ([-2000.0, 6500.0, 1000.0, -6.8, -2.0, 2.9]),
    ]
    for s in states:
        add(conj, "ric_basis", {"state_eci_km_km_s": s}, {"basis_columns": cp.ric_basis(s).tolist()})
    s1 = states[1]
    s2 = [4000.5, 3000.0, 4499.8, 5.5, -1.0, 3.0]
    sig1 = [50.0, 200.0, 50.0]
    sig2 = [100.0, 1000.0, 100.0]
    cov1 = cp.covariance_rtn_si_to_eci_km(np.diag([x * x for x in sig1] + [1e-6] * 3), s1)
    cov2 = cp.covariance_rtn_si_to_eci_km(np.diag([x * x for x in sig2] + [1e-6] * 3), s2)
    rel_r = np.asarray(s2[:3]) - np.asarray(s1[:3])
    rel_v = np.asarray(s2[3:]) - np.asarray(s1[3:])
    z = rel_v / np.linalg.norm(rel_v)
    x = rel_r - np.dot(rel_r, z) * z
    x = x / np.linalg.norm(x)
    y = np.cross(z, x)
    basis = np.vstack((x, y, z))
    projected = cp.project_combined_covariance(cov1, cov2, basis)
    add(conj, "project_combined_covariance",
        {"primary_state": s1, "secondary_state": s2, "primary_sigma_ric_m": sig1, "secondary_sigma_ric_m": sig2,
         "encounter_basis_rows": basis.tolist()},
        {"encounter_plane_covariance_km2": projected["encounter_plane_covariance_km2"],
         "sigma_major_km": projected["sigma_major_km"], "sigma_minor_km": projected["sigma_minor_km"]})

    try:
        commit = subprocess.run(["git", "-C", str(oel_root), "rev-parse", "HEAD"], capture_output=True, text=True,
                                check=True).stdout.strip()
    except Exception:  # noqa: BLE001
        commit = None
    payload = {
        "source": "https://github.com/adamcohen8/orbital-engineering-lab",
        "commit": commit,
        "generator": "tests/generate_oel_reference_data.py",
        "numeric_backend": "python",
        "cases": cases,
    }
    out_path.write_text(json.dumps(payload, indent=1) + "\n")
    print(f"wrote {len(cases)} cases to {out_path}")


if __name__ == "__main__":
    main()
