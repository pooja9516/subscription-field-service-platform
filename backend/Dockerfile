# syntax=docker/dockerfile:1
# Multi-stage build for the API.
#   build   : all dependencies, Prisma client generation, TypeScript -> dist/.
#             Also used by the `migrate` service in docker-compose (it needs the Prisma CLI).
#   runtime : production dependencies + dist/ only, runs as the non-root `node` user.

FROM node:20.19-bookworm-slim AS build
WORKDIR /app
# Prisma's query engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

FROM build AS prune
# Drop dev dependencies; the generated client in node_modules/.prisma is kept.
RUN npm prune --omit=dev

FROM node:20.19-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prune --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --chown=node:node package.json ./
USER node
EXPOSE 4000
# Liveness only (no DB call); readiness is /api/v1/health/ready.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
