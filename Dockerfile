# ── Stage 1: build ──────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

# Enable corepack so pnpm is available at the pinned version from package.json
RUN corepack enable && corepack prepare pnpm@10.33.2 --activate

WORKDIR /app

# Copy manifests first for layer-cached installs
COPY package.json pnpm-lock.yaml ./

# Install all deps (including devDependencies needed for tsc)
RUN pnpm install --frozen-lockfile

# Copy source
COPY . .

# Compile TypeScript → dist/
RUN pnpm build

# ── Stage 2: production ──────────────────────────────────────────────────────
FROM node:20-alpine AS production

RUN corepack enable && corepack prepare pnpm@10.33.2 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml ./

# Install production deps only
RUN pnpm install --frozen-lockfile --prod

# Copy compiled output from builder
COPY --from=builder /app/dist ./dist

# Copy openapi.json (served by Swagger UI at runtime)
COPY --from=builder /app/openapi.json ./openapi.json

# Copy public assets if any
COPY --from=builder /app/public ./public

EXPOSE 3500

ENV NODE_ENV=production

# Default: run the API server
# Override CMD to run the email worker:
#   docker run <image> node dist/workers/email-worker.js
CMD ["node", "dist/index.js"]
