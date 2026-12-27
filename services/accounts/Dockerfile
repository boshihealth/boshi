# Boshi accounts service. Built by deploy/compose.yaml from the repo root (context: ..), because it
# uses the shared @boshi/fhir-model package. Dockerfile.dockerignore keeps the context to the
# files below. No npm packages are fetched: Node 26 runs the TypeScript source directly.
FROM node:26.15.1-slim

ENV NODE_ENV=production
WORKDIR /app
# Boshi's version is in the root package.json.
COPY package.json ./
COPY packages/fhir-model/package.json packages/fhir-model/
COPY packages/fhir-model/src packages/fhir-model/src
COPY packages/usage/package.json packages/usage/
COPY packages/usage/src packages/usage/src
COPY services/accounts/package.json services/accounts/
COPY services/accounts/src services/accounts/src
# Link the shared packages as npm workspaces do. Node follows the links to packages/, outside
# node_modules, so it runs the TypeScript there. Tests and the Medplum stand-in are dropped. /data
# holds usage counts waiting to be sent: a new volume mounted there takes its owner from here.
RUN mkdir -p services/accounts/node_modules/@boshi \
  && ln -s ../../../../packages/fhir-model services/accounts/node_modules/@boshi/fhir-model \
  && ln -s ../../../../packages/usage services/accounts/node_modules/@boshi/usage \
  && rm -f services/accounts/src/*.test.ts services/accounts/src/fake-medplum.ts \
    packages/*/src/*.test.ts \
  && mkdir -m 700 /data && chown node:node /data

WORKDIR /app/services/accounts
# The image's unprivileged "node" user (uid 1000).
USER node
VOLUME /data
EXPOSE 8104
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8104/api/accounts/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"]
CMD ["node", "src/main.ts"]
