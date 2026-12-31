import { createServer, type Server } from "node:http";
import { messageOf, diffRuns, type DiffOptions } from "@neuron-ai/core";
import { html } from "./html.ts";
import { readRun, withStore } from "./project.ts";

/** Read-only local dashboard. Loopback only, GET only, and never runs an agent. */
export function serve(cwd: string, port: number, options: DiffOptions): Promise<Server> {
  const server = createServer((req, res) => {
    const send = (status: number, body: string, type = "text/plain") => {
      res.writeHead(status, {
        "content-type": `${type}; charset=utf-8`, "cache-control": "no-store",
        "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer",
      }).end(body);
    };
    // A foreign Host header means DNS rebinding: some website is trying to read local runs.
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return send(403, "Forbidden");
    if (req.method !== "GET") return send(405, "Method not allowed");
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      const runs = withStore(cwd, (s) => s.list(200));
      if (url.pathname === "/") return send(200, html({ report: null, baseline: null, diff: null, runs }), "text/html");
      const id = /^\/runs\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
      if (!id) return send(404, "Not found");
      const report = readRun(cwd, id);
      const against = url.searchParams.get("baseline");
      if (against && !/^[0-9a-f-]{36}$/.test(against)) return send(400, "Invalid baseline id");
      const baseline = against ? readRun(cwd, against) : null;
      return send(200, html({ report, baseline, diff: baseline && diffRuns(baseline, report, options), runs }), "text/html");
    } catch (e) { return send(404, messageOf(e)); }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
