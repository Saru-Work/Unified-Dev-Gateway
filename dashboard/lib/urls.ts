// Public addresses shown to developers in examples. Read on the server at
// request time, so one image works locally and behind a domain; the defaults
// are the local compose stack.

const trim = (url: string) => url.replace(/\/+$/, "");

function envUrl(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? trim(value) : undefined;
}

/** WSO2 gateway, where applications call APIs. */
export function gatewayUrl(fallback?: string): string {
  return envUrl("PUBLIC_GATEWAY_URL") ?? (fallback ? trim(fallback) : "https://localhost:8243");
}

/** WSO2's own host: the Publisher, and /oauth2/token for client credentials. */
export function portalUrl(): string {
  return envUrl("PUBLIC_PORTAL_URL") ?? "https://localhost:9443";
}

/** The OpenGate REST API, for scripts and CI. */
export function apiUrl(): string {
  return envUrl("PUBLIC_API_URL") ?? "http://localhost:4000";
}

/** Local WSO2 has a self-signed certificate; a real domain shouldn't. */
export const isLocal = (url: string) =>
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url + "/");

/** curl's " -k" when an HTTPS URL is local and needs it, else "". */
export const insecureFlag = (url: string) =>
  /^https:\/\//.test(url) && isLocal(url) ? " -k" : "";
