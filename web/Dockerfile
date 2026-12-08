# MoonPool Web – TypeScript runs via Node's type stripping; only the frontend (app/) is built.
# Stage 1: install all dependencies, build app/dist with Vite, drop the dev dependencies.
FROM node:24-alpine AS build
WORKDIR /src
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

# Stage 2: runtime with the server, the built frontend and the production node_modules (ws).
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data
WORKDIR /app

# Production files only, owned by root and read-only for the runtime user.
COPY --from=build /src/package.json ./
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/server ./server
COPY --from=build /src/scripts ./scripts
COPY --from=build /src/app/dist ./app/dist

# `docker run --rm -it moonpool-web hash-password` (the base image's entrypoint executes commands found in PATH).
# /data belongs to the runtime user, so an unmounted container still works; a bind mount needs chown 1000:1000.
RUN printf '#!/bin/sh\nexec node /app/scripts/hash-password.ts "$@"\n' > /usr/local/bin/hash-password \
 && chmod 755 /usr/local/bin/hash-password \
 && mkdir -p /data \
 && chown node:node /data

USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/main.ts"]
