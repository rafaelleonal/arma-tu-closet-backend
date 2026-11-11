# syntax=docker/dockerfile:1.7

# Node LTS y pnpm fijados. Mantén PNPM_VERSION igual que "packageManager".
ARG NODE_IMAGE=node:24.22.1-alpine

FROM ${NODE_IMAGE} AS base
ARG PNPM_VERSION=10.33.2
RUN apk add --no-cache openssl && npm install -g pnpm@${PNPM_VERSION}
ENV PNPM_STORE_DIR=/pnpm/store
WORKDIR /app

# Todas las dependencias, para probar y compilar.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

# Pruebas unitarias con umbral de cobertura. Una imagen no se construye sin ellas.
FROM base AS test
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm prisma generate && pnpm lint && pnpm migrations:check && pnpm test:cov

# Compilación. El COPY desde `test` obliga a que esa etapa pase primero.
FROM base AS builder
COPY --from=test /app/package.json /tmp/test-passed
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build

# Migraciones: paso previo del despliegue, con DIRECT_URL. Nunca en el arranque
# de la API. `docker build --target migrator`.
FROM base AS migrator
COPY --from=builder /app/package.json /tmp/build-passed
COPY --from=deps /app/node_modules ./node_modules
COPY package.json prisma.config.ts ./
COPY prisma ./prisma
USER node
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

# Solo dependencias de ejecución, con el cliente de Prisma generado.
FROM base AS prod-deps
COPY --from=builder /app/package.json /tmp/build-passed
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.ts ./
COPY prisma ./prisma
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile \
 && pnpm prisma generate \
 && pnpm prune --prod --ignore-scripts

# Imagen final: sin pnpm, sin CLI de Prisma y sin usuario root.
FROM ${NODE_IMAGE} AS runner
ENV NODE_ENV=production
WORKDIR /app
RUN apk add --no-cache openssl dumb-init
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/package.json ./
USER node
# Cloud Run inyecta PORT; 8080 es su valor por defecto.
EXPOSE 8080
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/main.js"]
