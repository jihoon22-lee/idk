FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node
WORKDIR /opt/idk

FROM node AS manifests
ENV CI=true PNPM_HOME=/pnpm
RUN npm install --global pnpm@9.15.9 --no-fund --no-audit
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json tsconfig.node.json tsconfig.web.json tsconfig.strict-core.json ./
COPY apps/web/package.json ./apps/web/
COPY apps/server/package.json ./apps/server/
COPY apps/runner/package.json ./apps/runner/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/engine/package.json ./packages/engine/
COPY packages/providers/package.json ./packages/providers/
COPY packages/execution/package.json ./packages/execution/

FROM manifests AS server-deps
RUN --mount=type=cache,id=idk-pnpm-v9,target=/pnpm/store pnpm --filter @idk/server... install --frozen-lockfile --prod --ignore-scripts --store-dir=/pnpm/store

FROM manifests AS web-deps
RUN --mount=type=cache,id=idk-pnpm-v9,target=/pnpm/store pnpm --filter @idk/web... install --frozen-lockfile --ignore-scripts --store-dir=/pnpm/store

FROM web-deps AS web
COPY packages/contracts/src ./packages/contracts/src
COPY packages/engine/src ./packages/engine/src
COPY packages/providers/src ./packages/providers/src
COPY packages/execution/src ./packages/execution/src
COPY apps/web ./apps/web
RUN pnpm --filter @idk/web build

FROM node AS runtime
LABEL org.opencontainers.image.title="idk" \
      org.opencontainers.image.version="0.3.0" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.description="Personal AI workspace for side-by-side exploration and selective composition"
ENV NODE_ENV=production IDK_PORT=4310 IDK_HOST=0.0.0.0 IDK_DATA_DIR=/var/lib/idk IDK_DISABLE_LOCAL_BUILD=1
RUN install -d -o node -g node -m 700 /var/lib/idk
COPY --from=server-deps /opt/idk/ ./
COPY packages/contracts/src ./packages/contracts/src
COPY packages/engine/src ./packages/engine/src
COPY packages/providers/src ./packages/providers/src
COPY packages/execution/src ./packages/execution/src
COPY apps/server/src ./apps/server/src
COPY --from=web /opt/idk/apps/web/dist ./apps/web/dist
WORKDIR /opt/idk/apps/server
USER node
EXPOSE 4310
HEALTHCHECK --interval=15s --timeout=6s --start-period=20s --retries=6 CMD ["node","-e","fetch('http://127.0.0.1:4310/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","--import","tsx","src/main.ts"]
