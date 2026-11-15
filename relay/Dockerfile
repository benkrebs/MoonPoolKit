# MoonPool push relay – no runtime dependencies, TypeScript runs via Node's type stripping.
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=8080
WORKDIR /app

# Production files only, owned by root and read-only for the runtime user.
COPY package.json ./
COPY src ./src

USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
