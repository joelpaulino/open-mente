import type { IncomingMessage, ServerResponse } from "node:http";

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

const MAX_BODY = 64 * 1024;

/** `maxBytes` raises the 64 KB limit for the few routes that take files (as base64 JSON). */
export async function readJsonBody(req: IncomingMessage, maxBytes = MAX_BODY): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new HttpError(413, "too_large", "Request body too large.");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "bad_json", "Request body is not valid JSON.");
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function hostnameOf(hostHeader: string): string {
  // "127.0.0.1:1234" → "127.0.0.1", "[::1]:1234" → "[::1]"
  return hostHeader.startsWith("[") ? hostHeader.slice(0, hostHeader.indexOf("]") + 1) : hostHeader.split(":")[0]!;
}

/**
 * The gateway binds to loopback, but a web page in the user's browser can still send
 * requests to it. Block the two ways that happens:
 * - DNS rebinding: Host must be a loopback name, not an attacker's domain.
 * - Cross-site requests: if a browser sends Origin, it must be a loopback origin; state-changing
 *   requests must be JSON (which forces a CORS preflight we never approve).
 */
export function checkLocalRequest(req: IncomingMessage): HttpError | null {
  const host = req.headers.host;
  if (!host || !LOOPBACK_HOSTS.has(hostnameOf(host))) {
    return new HttpError(403, "forbidden_host", "Requests must be made to the local gateway address.");
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originHost: string;
    try {
      originHost = new URL(origin).hostname;
    } catch {
      return new HttpError(403, "forbidden_origin", "Bad Origin header.");
    }
    if (!LOOPBACK_HOSTS.has(originHost) && !LOOPBACK_HOSTS.has(`[${originHost}]`)) {
      return new HttpError(403, "forbidden_origin", "Cross-site requests are not allowed.");
    }
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    const type = req.headers["content-type"] ?? "";
    if (!type.startsWith("application/json")) {
      return new HttpError(415, "json_required", "Send JSON.");
    }
  }
  return null;
}
