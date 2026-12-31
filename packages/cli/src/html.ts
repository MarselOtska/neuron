import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { RunDiff, RunReport, RunSummary } from "@neuron-ai/core";

export interface ViewerData { report: RunReport | null; baseline: RunReport | null; diff: RunDiff | null; runs: RunSummary[] | null }

const asset = (name: string): string => readFileSync(new URL(`../assets/${name}`, import.meta.url), "utf8");
const digest = (s: string): string => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

/** One self-contained page. Recorded data is inert JSON, and the CSP admits only our own script and style. */
export function html(data: ViewerData): string {
  const css = asset("viewer.css"), js = asset("viewer.js");
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const csp = `default-src 'none'; script-src ${digest(js)}; style-src ${digest(css)}; img-src data:; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>NEURON report</title>
<style>${css}</style>
</head>
<body>
<div id="app"><noscript>This report needs JavaScript. For plain text run: neuron show</noscript></div>
<script type="application/json" id="data">${json}</script>
<script>${js}</script>
</body>
</html>
`;
}
