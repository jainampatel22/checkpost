import path from "node:path";

const repoRoot = path.join(import.meta.dirname, "..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // the core lives one folder up, in ../src, and is compiled as part of this app
  turbopack: { root: repoRoot },
  outputFileTracingRoot: repoRoot,
  // read with fs at request time, so the file tracer has to be told about them
  outputFileTracingIncludes: {
    "/**/*": ["../config/*.yaml", "../evals/results/*.json", "../evals/live/results.json", "../evals/live2/results.json", "../drills/results.json", "../examples/fixtures/*.json", "./demo/*.yaml"],
  },
};

export default nextConfig;
