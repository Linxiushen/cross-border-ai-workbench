# syntax=docker/dockerfile:1.7
# ───────────── builder ─────────────
FROM node:22-alpine AS builder
RUN apk add --no-cache openssl && \
    corepack enable && corepack prepare pnpm@9.12.0 --activate
# Playwright 是 apps/api 的依赖(浏览器自动化),但 prod 不在容器里跑 Chromium
# (BROWSER_AUTOMATION_ENABLED=false / 走远程 BROWSER_CDP_URL)。跳过安装期的 Chromium 下载,
# 否则 alpine 上既慢又可能失败、还白白把镜像撑大 ~150MB。
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

WORKDIR /app
# 复制 workspace 配置 + 仅 api+shared 子项目
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile --filter @linkfox/api... --filter @linkfox/shared

COPY apps/api ./apps/api
COPY packages/shared ./packages/shared

RUN pnpm --filter @linkfox/api exec prisma generate
RUN pnpm --filter @linkfox/api build
RUN test -f apps/api/dist/main.js

# 剥离 devDependencies
RUN pnpm --filter @linkfox/api --prod deploy /out
# pnpm deploy 会从 store 重建 node_modules，丢掉 prisma generate 的产物 —— 在 /out 里重新生成
RUN cp -r apps/api/prisma /out/prisma && \
    cd /out && /app/apps/api/node_modules/.bin/prisma generate --schema=prisma/schema.prisma

# Explicit maintenance image: no migration is applied by the application container.
# Invoke only after a backup and migration-history review.
FROM builder AS maintenance
WORKDIR /app/apps/api
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "status", "--schema", "prisma/schema.prisma"]

# ───────────── runtime ─────────────
FROM node:22-alpine AS runtime
# openssl 是 Prisma query engine 在 alpine 上加载 libquery_engine 所必需
RUN apk add --no-cache curl openssl && \
    addgroup -g 1001 -S nodejs && adduser -S neptune -u 1001 -G nodejs

WORKDIR /app
ENV NODE_ENV=production
ENV API_PORT=3001

COPY --from=builder --chown=neptune:nodejs /out/dist ./dist
COPY --from=builder --chown=neptune:nodejs /out/node_modules ./node_modules
COPY --from=builder --chown=neptune:nodejs /out/package.json ./
COPY --from=builder --chown=neptune:nodejs /app/apps/api/prisma ./prisma
COPY --from=builder --chown=neptune:nodejs /app/apps/api/scripts/start.mjs ./scripts/start.mjs
COPY --chown=neptune:nodejs ops/http-healthcheck.mjs ./ops/http-healthcheck.mjs

USER neptune
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s \
  CMD ["node", "ops/http-healthcheck.mjs", "ready"]

CMD ["node", "scripts/start.mjs"]
