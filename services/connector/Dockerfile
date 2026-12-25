# Boshi connector service. Built by deploy/compose.yaml from the repo root (context: ..), because it
# uses shared packages. Dockerfile.dockerignore keeps the context to the files below. No npm
# packages are fetched: Node 26 runs the TypeScript source directly.
FROM node:26.15.1-slim

ENV NODE_ENV=production
WORKDIR /app
COPY packages/fhir-model/package.json packages/fhir-model/
COPY packages/fhir-model/src packages/fhir-model/src
COPY packages/phr/package.json packages/phr/
COPY packages/phr/src packages/phr/src
COPY services/connector/package.json services/connector/
COPY services/connector/src services/connector/src
# Link the shared packages as npm workspaces do. Node follows the links to packages/, outside
# node_modules, so it runs the TypeScript there. Tests are dropped. /data holds the encrypted
# portal tokens: a new volume mounted there takes its owner from here.
RUN mkdir -p services/connector/node_modules/@boshi packages/phr/node_modules/@boshi \
  && ln -s ../../../../packages/fhir-model services/connector/node_modules/@boshi/fhir-model \
  && ln -s ../../../../packages/phr services/connector/node_modules/@boshi/phr \
  && ln -s ../../../fhir-model packages/phr/node_modules/@boshi/fhir-model \
  && rm -f services/connector/src/*.test.ts packages/*/src/*.test.ts \
  && mkdir -m 700 /data && chown node:node /data

WORKDIR /app/services/connector
# The image's unprivileged "node" user (uid 1000).
USER node
VOLUME /data
EXPOSE 8106
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8106/api/connector/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"]
CMD ["node", "src/main.ts"]
