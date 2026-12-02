#!/usr/bin/env bash
# Bundles the server into one file and packs a Claude Desktop extension (.mcpb).
# Usage: mcpb/build.sh   (requires esbuild and @anthropic-ai/mcpb, e.g. via npx)
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf mcpb/dist && mkdir -p mcpb/dist/server
cp mcpb/manifest.json mcpb/dist/
npx -y esbuild src/index.ts --bundle --platform=node --target=node18 --format=esm \
  --outfile=mcpb/dist/server/index.mjs \
  --banner:js="import { createRequire } from 'module'; const require = createRequire(import.meta.url);"
npx -y @anthropic-ai/mcpb validate mcpb/dist/manifest.json
npx -y @anthropic-ai/mcpb pack mcpb/dist fiken-mcp.mcpb
