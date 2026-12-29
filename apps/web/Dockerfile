# Boshi family web app. Built by deploy/compose.yaml from the repo root (context: ..), because the
# app uses the shared packages in packages/. Dockerfile.dockerignore keeps the context to the
# files below.

# --- Build: install the web app's packages and run Vite's production build. ---
FROM node:26.15.1-slim AS build

WORKDIR /repo
# Every workspace's package.json, so npm ci can check them against the lockfile.
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY packages/fhir-model/package.json packages/fhir-model/
COPY packages/forms/package.json packages/forms/
COPY packages/phr/package.json packages/phr/
COPY packages/usage/package.json packages/usage/
COPY services/accounts/package.json services/accounts/
COPY services/backup/package.json services/backup/
COPY services/connector/package.json services/connector/
COPY services/usage-relay/package.json services/usage-relay/
# The root is included for Vitest, whose config helper vite.config.ts uses. No install scripts run.
RUN --mount=type=cache,target=/root/.npm \
  npm ci --workspace @boshi/web --include-workspace-root --ignore-scripts --no-audit --no-fund

COPY LICENSE NOTICE tsconfig.base.json ./
COPY packages/fhir-model/src packages/fhir-model/src
COPY packages/forms/src packages/forms/src
COPY packages/phr/src packages/phr/src
COPY packages/usage/src packages/usage/src
COPY apps/web apps/web
# No Medplum address is built in: the served app talks to Medplum through this same server.
RUN npm run build -w @boshi/web

# --- Serve: nginx as an unprivileged user (uid 101), on port 8080. ---
FROM nginxinc/nginx-unprivileged:1.30.6-alpine-slim

COPY apps/web/nginx/security-headers.conf /etc/nginx/boshi/security-headers.conf
COPY apps/web/nginx/default.conf /etc/nginx/conf.d/default.conf
# The image fills in templates when it starts. /tmp, because Compose makes the rest read-only.
COPY apps/web/nginx/templates /etc/nginx/templates
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp NGINX_ENVSUBST_FILTER=^BOSHI_WEB_ORIGIN$ \
  BOSHI_WEB_ORIGIN=http://localhost:8105
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
