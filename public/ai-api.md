# Constellation Visualizer: AI session HTTP API

This public application provides private, temporary browser sessions. No account is required: access is authorized by independent, cryptographically random capability tokens. Treat tokens as passwords. Do not put them in URLs, logs, commits, or public messages.

## Connect to a browser

In the menu, open **シナリオ**, expand **AI連携** and click **AI連携を開始してコピー**. This uploads the current scenario and display options to a temporary session and copies the instructions, including a secret editing key. Paste them into a trusted AI that can make HTTP requests, then describe the change. Changes are applied automatically. On localhost, use an agent on the same machine.

**もう一度コピー** reuses the current session and its original expiry. If automatic copy fails, click **接続キーを含む文章を表示** and copy the text manually. The browser normally polls every two seconds. After errors it backs off to a maximum interval of 30 seconds. Keep the page open; reloading loses the browser's credentials and requires a new session.

Each session expires **one hour after creation**, without extending its lifetime on use. **連携を終了** deletes the active session from the server. The Vite development server uses memory and loses sessions on restart. The deployed API uses Redis. Closing the page leaves it until expiry. The app keeps tokens in memory. Copies of the controller token can remain in your clipboard or chat after the session ends, but the token no longer grants access. The current scenario remains visible in that browser after expiry/end. The AI integration does not persist credentials or the full scenario in browser storage. The existing application separately saves view preferences, including ISL endpoint selections, locally in the browser. Explicitly saving settings.toml downloads a local file.

On the deployed API, scenario text is encrypted with AES-256-GCM before Redis storage. The server processes plaintext in memory. Read/write access requires a session token; there is no public listing or public scenario URL. Redis TTL removes live records; infrastructure/provider backup retention is governed by the providers. This is not a promise that data never leaves your machine: the API, storage and AI provider receive/process data as described above.

## Credentials

The copied instructions contain an absolute endpoint `/api/sessions/{sessionId}` and a controller token. Send it in an HTTP header:

```http
Authorization: Bearer <controllerToken>
```

The controller may read and update only that session. The browser's separate owner token can also acknowledge application and end the session. Neither token is returned by reads. Responses use `Cache-Control: no-store, private`. Tokens and scenario bodies are not logged by the application. HTTP requests from terminal tools such as curl are supported; cross-origin browser requests are rejected.

## Read

`GET /api/sessions/{sessionId}` returns:

```json
{
  "sessionId": "…",
  "revision": 0,
  "appliedRevision": 0,
  "applicationStatus": "applied",
  "expiresAt": "2026-10-03T01:00:00.000Z",
  "scenario": {
    "satText": "",
    "constText": "",
    "gsText": "",
    "startTime": "2026-10-03T00:00:00.000Z"
  }
}
```

`GET ...?after=0` omits scenario text if revision is still 0, but always returns application status. A successful PUT means accepted by the API. Wait for `applicationStatus: "applied"` **and** `appliedRevision` matching the returned revision before reporting browser application. `pending` means awaiting the browser; `error` means browser validation/application failed. A background or closed browser can delay application.

## Update

Send `PUT /api/sessions/{sessionId}` with `Content-Type: application/json`:

```json
{
  "expectedRevision": 0,
  "operation": {
    "type": "replace",
    "scenario": {
      "satText": "",
      "constText": "",
      "gsText": "[[groundstations]]\nname = \"Tokyo\"\nlatitudeDeg = 35.68\nlongitudeDeg = 139.76\nheightKm = 0\nminElevationDeg = 10\n",
      "startTime": "2026-10-03T00:00:00Z"
    }
  }
}
```

Supported operations:

- `replace`: replace the whole scenario with the four fields above and optional `display`. Omitting `display` preserves the existing display settings. Blank TOML sections are supported.
- `display`: `{ "type": "display", "settings": { "whiteBackground": true, "showGraticule": false } }`. Merge the supplied display fields into the session. Other fields and satellite data/startTime are preserved.
- `bundle`: `{ "type": "bundle", "text": "contents of settings.toml" }`. Use the application's exported format with `# === satellites ===`, `# === constellation ===`, `# === groundstations ===` section markers and `startTime`.
- `append`: `{ "type": "append", "section": "groundstations", "text": "TOML array-table entries" }`. Valid sections: `satellites`, `constellation`, `groundstations`. Constellation input uses `[[constellation.shells]]`; if an epoch is provided it must match the existing constellation epoch.
- `remove`: `{ "type": "remove", "section": "groundstations", "index": 0 }`. Indices are zero-based TOML entries in the current section, not generated satellite indices. Removing a constellation entry removes its whole shell. Use GET and its revision before removal. To change an individual generated satellite, edit/replace the constellation definition or represent that satellite separately.
- `clear`: `{ "type": "clear", "section": "satellites" }`. Omit section to clear all three sections; startTime is preserved.

A successful update returns `{ "revision": 1, "applicationStatus": "pending" }`. Every write must include the current `expectedRevision`. On `409`, GET again, reconcile the desired change and retry. This prevents two agents silently overwriting each other. Retrying an accepted request with its old revision returns 409 rather than appending twice.

Limits: 256 KiB JSON request/scenario, 2,000 expanded satellites, 500 ground stations. UTC startTime must end in `Z`. Malformed TOML, invalid domain values and excessive generated counts are rejected before commit. Unknown root tables are rejected. TOML is the application's existing schema; use single-line scalar values as in exported settings.

## Display options

Browser-created sessions include `scenario.display`, a snapshot of the current display options. GET returns the session state; manual changes in the browser after connection are not automatically uploaded. AI updates reapply the stored display state. `replace` may supply a partial `display`; `display` merges a partial `settings` object. Bundle, append, remove and clear preserve display settings. A display-only update does not reset satellite selection or simulation time. Camera position, named views, KML files and ISL link configuration are not part of this API.

| Fields | Accepted values |
| --- | --- |
| `showCountryBorders`, `showClouds`, `showGraticule`, `showEcliptic`, `showGeoOrbit`, `showSunDirection`, `ecef`, `gse`, `satSunlitShading`, `satGlint`, `showPerturbation`, `brightEarth`, `whiteBackground`, `showGroundStationCones`, `showSatelliteFovCones`, `showBodyAxes`, `showBodySunDirection`, `stationAccessUseSatelliteFov` | Boolean. `showBodyAxes` / `showBodySunDirection` draw the satellite's body axes and the Sun direction in the close-up (近接) camera. `stationAccessUseSatelliteFov` (default false) is the 地上局アクセス設計 option 「衛星の視野も可視条件に加える」: when true the sensor FOV and `satelliteAttitude` are applied on top of each station's visibility condition. |
| `ecef` / `gse` | View frame: `ecef` rotates with the Earth; `gse` (Geocentric Solar Ecliptic) keeps the Sun on the right and ecliptic north up. `gse` wins when both are true; both false is the inertial (ECI) view. |
| `earthTexture` | `blue-marble` (satellite photo), `natural-earth` (colored map), `dark-monochrome`, `paper-atlas`. Older values `high-resolution`, `./assets/earth01.webp` and `./assets/earth02.webp` are still accepted and rewritten. |
| `satRadius` | 0.01–0.05 Earth radii (UI sizes: 0.01, 0.02, 0.03, 0.05) |
| `satPixelSize` | 0–3 CSS px. 0 draws satellites at `satRadius`; 1–3 keeps every dot that many pixels regardless of zoom. `satSunlitShading` dims satellites in the Earth's shadow; `satGlint` adds brief sun-glint flashes. |
| `groundConeDistanceKm` | 100–20000 km; drawn length of each ground-station cone (display only). Each cone opens at that station's own `minElevationDeg` from the ground-station TOML, the same value that decides satellite visibility. The retired `groundConeMinElevationDeg` (0–85) is still accepted and ignored. |
| `fovConeHalfAngleDeg` | 1–80 degrees |
| `fovConeAlongTrackDeg`, `fovConeCrossTrackDeg` | −60–60 degrees. Sensor mounting angles relative to the satellite body (forward toward +X, then sideways toward −Y); under `lvlh` they are the classic along-/cross-track tilts. |
| `satelliteAttitude` | Object `{ "mode": ..., "stationName"?: string, "inertialRaDeg"?: 0–360, "inertialDecDeg"?: −90–90, "eclipseMode"?: mode, "trackStationDuringPass"?: boolean, "maxSlewRateDegS"?: 0–90 }`, replaced as a whole (missing angles become 0; omitted schedule fields mean no scheduling). `mode`: `lvlh` (Earth pointing: sensor +Z to nadir, +X along velocity; default), `yawSteering` (nadir, yawed so the panel axis is perpendicular to the Sun), `station` (sensor toward ground station `stationName` while it is above that station's minimum elevation, otherwise `lvlh`; an unknown name also falls back to `lvlh`), `sun` (panel face toward the Sun), `inertial` (sensor toward the given right ascension/declination). Schedule (運用スケジュール), highest priority first: `trackStationDuringPass` points at `stationName` while that station sees the satellite above its minimum elevation; `eclipseMode` applies while the satellite is in Earth's shadow; otherwise `mode`. `maxSlewRateDegS` (> 0) turns between attitudes at that rate instead of switching instantly (0 or omitted = instant). Applies to all editor satellites (shell / satellite TOML overrides take precedence), the FOV cones and the 地上局アクセス設計 analysis; constellation comparison always evaluates `lvlh`. |
| `solarArrayType` | `fixed` (body-fixed panel on the −Z face) or `singleAxis` (panel rotates about the body Y axis toward the Sun). Used by the 3D model and the power analysis when its generation factor is computed from the attitude. |
| `satelliteModel` | `satellite-bus` (標準バス, default) or `library:<id>`: the 3D model drawn for the selected satellite in the close-up (近接) camera. Library models are imported by the user in the browser (表示 › 衛星・機体 › 3Dモデル) and stored only in that browser; ids are 1–64 characters `[A-Za-z0-9_-]`. An id that is not in the browser's library falls back to 標準バス. Display only. |
| `groundConeColor`, `fovConeColor`, `satelliteVisibleColor`, `satelliteHiddenColor`, `satelliteSelectedColor` | `#RRGGBB` |
| `speedExp` | 0–log10(600); speed multiplier = 10^speedExp |

Unknown fields, wrong types, nonfinite numbers, out-of-range values and arbitrary texture URLs are rejected. Display settings use the same authenticated, encrypted temporary session as scenario data.

## Browser acknowledgements and ending a session

Browser owner only:

- `PATCH /api/sessions/{sessionId}`: `{ "revision": 1, "status": "applied" }` (or `error`). A stale revision returns 409.
- `DELETE /api/sessions/{sessionId}`: deletes the session record. Subsequent credentials no longer work.

For headless creation, `POST /api/sessions` with `{}` creates an empty session; optionally include `scenario`. It returns `sessionId`, `ownerToken`, `controllerToken`, `expiresAt`, and `revision`. This alone does not connect a browser. For browser visualization, start the session in the UI and use its copied credentials.

## Errors and throttling

- 400: invalid input; revise the request.
- 401: missing, incorrect, expired or ended session credentials. Missing IDs and incorrect tokens return the same result.
- 403: browser-only operation attempted with controller token, or cross-origin request.
- 409: revision conflict.
- 413 / 415: body too large / wrong content type.
- 429: rate limit. Creation: 10 per IP per hour. Authenticated requests: 120 per token role per session per minute. Back off before retrying.
- 503: service unavailable/configuration missing. Retry with backoff; do not assume a write succeeded. GET the revision before retrying.

## curl example

Set `SESSION_API` and `SESSION_TOKEN` from the copied instructions in your private environment. Do not echo the token. Store the JSON payload in a file.

```sh
curl --fail-with-body -H "Authorization: Bearer $SESSION_TOKEN" "$SESSION_API"
curl --fail-with-body -X PUT -H "Authorization: Bearer $SESSION_TOKEN" \
  -H 'Content-Type: application/json' --data-binary @update.json "$SESSION_API"
```
