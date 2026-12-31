export const REDACTED = "[REDACTED]";

const sensitiveKey =
  /^(authorization|cookie|set-cookie|password|passwd|secret|client_?secret|api_?key|x-api-key|access_?token|refresh_?token|id_?token|auth_?token|token|private_?key|iban|card_?number|cvv|ssn)$/i;
const sensitiveValue = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export type Redactor = (value: unknown) => unknown;

/** Pattern based, so it is a safety net and not a guarantee. Name project-specific fields in `extraKeys`. */
export function createRedactor(extraKeys: readonly string[] = [], maxStringLength = 100_000): Redactor {
  const extra = new Set(extraKeys.map((k) => k.toLowerCase()));
  const walk = (value: unknown, seen: readonly object[]): unknown => {
    if (typeof value === "string") {
      let out = value;
      for (const pattern of sensitiveValue) out = out.replace(pattern, REDACTED);
      return out.length > maxStringLength
        ? `${out.slice(0, maxStringLength)}[truncated ${out.length - maxStringLength} chars]`
        : out;
    }
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "function" || typeof value === "symbol") return undefined;
    if (!value || typeof value !== "object") return value;
    if (seen.includes(value)) return "[Circular]";
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Error) return { name: value.name, message: walk(value.message, seen) };
    const path = [...seen, value];
    if (Array.isArray(value)) return value.map((v) => walk(v, path));
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k, sensitiveKey.test(k) || extra.has(k.toLowerCase()) ? REDACTED : walk(v, path),
      ]),
    );
  };
  return (value) => walk(value, []);
}
