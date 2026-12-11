import { randomBytes, timingSafeEqual } from "node:crypto";
import { applyScenarioOperation, emptyScenario, MAX_SCENARIO_BYTES, type RemoteScenario } from "../lib/remoteScenario";
import { tokenHash, type SessionStore } from "./sessionStore";

export const SESSION_TTL_SECONDS = 3600;
class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const headers = { "Cache-Control": "no-store, private", "Content-Type": "application/json", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers }); }

/** Count bytes as they arrive even when no Content-Length was supplied. */
export async function readSessionBytes(stream: AsyncIterable<Uint8Array | string>): Promise<Buffer<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const value of stream) {
    const chunk = typeof value === "string" ? Buffer.from(value) : value;
    length += chunk.byteLength;
    if (length > MAX_SCENARIO_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function body(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new ApiError(415, "Use application/json");
  if (Number(request.headers.get("content-length")) > MAX_SCENARIO_BYTES) throw new ApiError(413, "Request exceeds 256 KiB");
  if (!request.body) throw new ApiError(400, "JSON body required");
  const bytes = await readSessionBytes(request.body);
  if (!bytes) throw new ApiError(413, "Request exceeds 256 KiB");
  try {
    const result: unknown = JSON.parse(bytes.toString("utf8"));
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error();
    return result as Record<string, unknown>;
  } catch { throw new ApiError(400, "Invalid JSON object"); }
}

function applyOperation(current: RemoteScenario, operation: unknown) {
  try {
    return applyScenarioOperation(current, operation);
  } catch (error) {
    if (error instanceof Error) throw new ApiError(400, error.message);
    throw error;
  }
}

async function createSession(request: Request, store: SessionStore, now: number) {
  if (request.method !== "POST") throw new ApiError(405, "Use POST to create a session");
  const ip = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-forwarded-for") ?? "local";
  if (!await store.rateLimit(`create:${tokenHash(ip)}`, 10, 3600)) {
    throw new ApiError(429, "Session creation limit reached; retry later");
  }
  const input = await body(request);
  const initial = emptyScenario();
  const scenario = applyOperation(initial, { type: "replace", scenario: input.scenario ?? initial });
  const sessionId = randomBytes(16).toString("hex");
  const ownerToken = randomBytes(32).toString("base64url");
  const controllerToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now + SESSION_TTL_SECONDS * 1000).toISOString();
  await store.create(sessionId, {
    ownerHash: tokenHash(ownerToken),
    controllerHash: tokenHash(controllerToken),
    expiresAt,
    revision: 0,
    appliedRevision: -1,
    applicationStatus: "pending",
    scenario,
  }, SESSION_TTL_SECONDS);
  return json({ sessionId, ownerToken, controllerToken, expiresAt, revision: 0 }, 201);
}

function matches(actual: Buffer, hash: string) {
  const expected = Buffer.from(hash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function authorize(request: Request, store: SessionStore, id: string, now: number) {
  const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) throw new ApiError(401, "A session Bearer token is required");
  const record = await store.get(id);
  const invalid = "Invalid or expired session credentials";
  if (!record || Date.parse(record.expiresAt) <= now) throw new ApiError(401, invalid);
  const hash = Buffer.from(tokenHash(token), "hex");
  const owner = matches(hash, record.ownerHash);
  if (!owner && !matches(hash, record.controllerHash)) throw new ApiError(401, invalid);
  if (!await store.rateLimit(`request:${id}:${owner ? "owner" : "controller"}`, 120, 60)) {
    throw new ApiError(429, "Session request limit reached; retry later");
  }
  return { record, owner };
}

/** Injectable store/clock make authorization, expiry and concurrency deterministic in tests. */
export async function handleSessionRequest(request: Request, store: SessionStore, now = Date.now()): Promise<Response> {
  try {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) throw new ApiError(403, "Cross-origin requests are not allowed");
    const path = url.pathname.match(/^\/api\/sessions(?:\/([a-f0-9]{32}))?\/?$/);
    if (!path) throw new ApiError(404, "Not found");
    const id = path[1];
    if (!id) return await createSession(request, store, now);
    const { record, owner } = await authorize(request, store, id, now);
    if (request.method === "GET") {
      const { scenario, revision, appliedRevision, applicationStatus, expiresAt } = record;
      return json({ sessionId: id, revision, appliedRevision, applicationStatus, expiresAt, ...(url.searchParams.get("after") === String(revision) ? {} : { scenario }) });
    }
    if (request.method === "DELETE") {
      if (!owner) throw new ApiError(403, "Only the browser owner can end a session");
      await store.delete(id);
      return json({ ended: true });
    }
    if (request.method === "PATCH") {
      if (!owner) throw new ApiError(403, "Only the browser can acknowledge application");
      const input = await body(request);
      if (!Number.isInteger(input.revision) || !["applied", "error"].includes(String(input.status))) throw new ApiError(400, "revision and status (applied or error) are required");
      const updated = await store.acknowledge(id, Number(input.revision), input.status as "applied" | "error");
      if (!updated) throw new ApiError(409, "Revision has changed");
      return json({ acknowledged: true });
    }
    if (request.method === "PUT") {
      const input = await body(request);
      if (!Number.isInteger(input.expectedRevision) || input.expectedRevision !== record.revision) throw new ApiError(409, "Read the current revision and pass expectedRevision");
      const scenario = applyOperation(record.scenario, input.operation);
      if (!await store.update(id, record.revision, scenario)) throw new ApiError(409, "Revision has changed");
      return json({ revision: record.revision + 1, applicationStatus: "pending" });
    }
    throw new ApiError(405, "Supported methods: GET, PUT, PATCH, DELETE");
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message }, e.status);
    // Never log or return credentials, scenario content or provider errors.
    return json({ error: "Session service unavailable" }, 503);
  }
}
