# syntax=docker/dockerfile:1.7
# ───────────── builder ─────────────
FROM node:22-alpine AS builder
RUN corepack enable && corepack prepare pnpm@9.12.0 --activate

WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile --filter @linkfox/web... --filter @linkfox/shared

COPY apps/web ./apps/web
COPY packages/shared ./packages/shared

# The production Compose stack provides its own build arg. This default keeps
# direct Docker builds on the service alias used by the deployed network.
ARG NEXT_PUBLIC_API_URL=http://api:3001
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN pnpm --filter @linkfox/web build

# ───────────── runtime ─────────────
FROM node:22-alpine AS runtime
RUN addgroup -g 1001 -S nodejs && adduser -S neptune -u 1001 -G nodejs
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# Next.js standalone 模式
COPY --from=builder --chown=neptune:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=neptune:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=neptune:nodejs /app/apps/web/public ./apps/web/public

USER neptune
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000 || exit 1

CMD ["node", "apps/web/server.js"]
