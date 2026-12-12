# Constellation Visualizer

Design satellite constellations, explore their orbits in 3D, and evaluate how they connect with the Earth and each other.

[Open the app](https://constellation-vis-rho.vercel.app/) · [日本語](docs/README.ja.md) · [Documentation](docs/how-it-works.md)

## Explore

- **Build a constellation** — define satellites from TLEs or orbital elements, import data from CelesTrak, or design a constellation from a pattern or mission requirements.
- **See the geometry** — explore orbits, ground stations, sensor fields of view, and satellite links around a 3D Earth.
- **Analyze a mission** — evaluate ground access, RF link budgets, satellite-to-satellite routes, close approaches and collision probability, orbital lifetime, propellant, and power, or run quick orbital-mechanics calculations.
- **Work with your tools** — save scenarios as TOML, run ground-link analysis from the CLI, or connect an AI to a temporary session.

Scenario orbit propagation uses `satellite.js` SGP4/SDP4. Catalog layers and scenarios above 20,000 satellites use a GPU approximation for display. Imported trajectory tracks use the supplied samples. Ground access and routing describe geometric opportunities. The simplified RF link budget estimates Eb/N0 margins for one satellite and one station at a time. None of them is an operating schedule. See the [calculation overview](docs/how-it-works.md) for model assumptions and limitations.

## Get started

Requires [Bun](https://bun.sh/) 1.4.4 or later. When running Vite with Node.js, use Node.js 20.19+, 22.13+, or 24+.

```sh
bun install
bun run dev
```

Open [localhost:5173](http://localhost:5173). The development server includes the in-memory AI session API. Use a local HTTP-capable agent to connect to localhost.

```sh
bun run test       # Bun tests
bun run lint       # ESLint
bun run build      # TypeScript and production build
bun run build:cli  # Bun-powered CLI in dist/
```

## Learn more

- [Calculation overview](docs/how-it-works.md) · [Models and implementation](docs/analysis-implementation.md)
- [Scenario comparison](docs/constellation-comparison.md) · [Satellite attitude](docs/satellite-attitude.md) · [Trajectory playback and 3D models](docs/trajectory-layer.md) · [Guided tours](docs/guided-tours.md)
- [ITU filings](docs/filings-import.md) · [Synthetic catalogs](docs/synthetic-catalogs.md)
- [Constellation patterns](docs/constellation-patterns.md) · [Mission-driven design](docs/constellation-design.md) · [ISL routing](docs/isl-routing.md)
- [Mission analysis tools](docs/mission-analysis-tools.md) (orbital calculator, RF link budget, conjunctions)
- [CLI guide](docs/constelation-cli-SKILLS.md) · [AI session API](public/ai-api.md) · [Deployment](docs/deployment.md)
- [Contributing](docs/CONTRIBUTING.md) · [Releasing](docs/releasing.md)

## License

Copyright 2026 Interstellar Technologies Inc. Project-authored material is licensed under [Apache-2.0](LICENSE). Third-party components and data retain their own terms; see [THIRD-PARTY.md](docs/THIRD-PARTY.md).
