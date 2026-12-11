import type { ViteDevServer } from "vite";
import { handleSessionRequest, readSessionBytes } from "./sessionApi";
import { LocalSessionStore } from "./localSessionStore";

/** Expose the same session API only in Vite's local development server. */
export function configureLocalSession(server: ViteDevServer): void {
  const store = new LocalSessionStore();
  server.middlewares.use(async (req, res, next) => {
    if (!req.url?.match(/^\/api\/sessions(?:\/|\?|$)/)) return next();
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const body = await readSessionBytes(req);
      if (!body) {
        res.writeHead(413, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ error: "Request exceeds 256 KiB" }));
        return;
      }
      const method = req.method ?? "GET";
      const request = new Request(`http://${req.headers.host}${req.url}`, {
        method, headers,
        ...(!["GET", "HEAD"].includes(method) ? { body } : {}),
      });
      const response = await handleSessionRequest(request, store);
      response.headers.forEach((value, name) => res.setHeader(name, value));
      res.statusCode = response.status;
      res.end(await response.text());
    } catch {
      res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ error: "Local session service unavailable" }));
    }
  });
}
