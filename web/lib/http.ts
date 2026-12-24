// Small helpers shared by the route handlers.
import { INSTANCE } from "./runtime";

/** Every answer names the server process that gave it, so a probe can see how many there are. */
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", "x-checkpost-instance": INSTANCE.id, ...headers } });

/** The same response with cookies set on it. */
export function withCookies(response: Response, cookies: string[]): Response {
  const headers = new Headers(response.headers);
  for (const line of cookies) headers.append("set-cookie", line);
  return new Response(response.body, { status: response.status, headers });
}

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
