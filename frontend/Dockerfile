# syntax=docker/dockerfile:1
# Build the static app with Node, serve it with nginx (which also proxies /api to the backend).

FROM node:20.19-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Baked in at build time (Vite replaces import.meta.env.* in the bundle).
ARG VITE_API_BASE_URL=/api/v1
ARG VITE_ENABLE_PAYMENT_SIMULATOR=false
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_ENABLE_PAYMENT_SIMULATOR=$VITE_ENABLE_PAYMENT_SIMULATOR
RUN npm run build

FROM nginx:1.27-alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
