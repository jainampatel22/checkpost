// Next looks for a request proxy file in this folder and then in every folder above it. One folder up it would
// find ../src/proxy.ts, which is checkpost's MCP stdio proxy and has nothing to do with Next. This file ends
// that search here. It matches one path nobody requests and passes it through.
import { NextResponse } from "next/server";

export function proxy() {
  return NextResponse.next();
}

export const config = { matcher: "/__no-proxy" };
