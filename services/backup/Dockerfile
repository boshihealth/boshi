# Boshi backup service. Built by deploy/compose.yaml from the repo root (context: ..).
# Dockerfile.dockerignore keeps the context to the files below. No npm packages are fetched: Node 26
# runs the TypeScript source directly.
FROM node:26.15.1-slim AS tools

ARG TARGETARCH
ARG AGE_VERSION=1.4.0
# age (https://age-encryption.org) encrypts the backups. Debian's is too old for the newer kind of
# key, so it comes from age's own releases, checked against these checksums. Its licence stays with it.
RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) sum=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd ;; \
    arm64) sum=2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436 ;; \
    *) echo "No age for $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  node -e 'fetch(process.argv[1]).then(async (r) => { if (!r.ok) throw new Error("HTTP " + r.status); require("fs").writeFileSync("/tmp/age.tar.gz", Buffer.from(await r.arrayBuffer())); })' \
    "https://github.com/FiloSottile/age/releases/download/v$AGE_VERSION/age-v$AGE_VERSION-linux-$TARGETARCH.tar.gz"; \
  echo "$sum  /tmp/age.tar.gz" | sha256sum -c -; \
  mkdir /opt/age /opt/lib; \
  tar -xzf /tmp/age.tar.gz -C /opt/age --strip-components=1 --no-same-owner; \
  cp -L /lib/*-linux-gnu/libatomic.so.1 /opt/lib/ # Node needs it, and the image below lacks it

# The same image as the database, so pg_dump's version always matches (restore.sh loads the backup
# with the database's own pg_restore). Keep it in step with compose.yaml.
FROM postgres:16.16

COPY --from=tools /opt/age /opt/age
COPY --from=tools /opt/lib/libatomic.so.1 /usr/local/lib/
COPY --from=tools /usr/local/bin/node /usr/local/bin/node
RUN ldconfig && ln -s /opt/age/age /opt/age/age-keygen /opt/age/age-plugin-batchpass /usr/local/bin/ && node --version && age --version

ENV NODE_ENV=production
WORKDIR /app/services/backup
COPY services/backup/package.json services/backup/*.sh ./
COPY services/backup/src src
RUN rm -f src/*.test.ts && mkdir -m 700 /work

# Runs as root, because the files it reads belong to different users; compose.yaml takes away
# root's other rights, and lets it change only the backup key.
VOLUME /work
EXPOSE 8107
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8107/api/backup/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"]
ENTRYPOINT []
CMD ["node", "src/main.ts"]
