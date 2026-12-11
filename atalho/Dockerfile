# Atalho API + discovery scheduler (the web app is deployed separately, e.g. Vercel).
FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY tsconfig.json ./
COPY src ./src

# The SQLite database lives on a volume mounted at /data (see fly.toml).
ENV HOST=0.0.0.0 \
    PORT=8080 \
    ATALHO_DB=/data/atalho.db
EXPOSE 8080
CMD ["node", "--import", "tsx", "src/server/main.ts", "serve"]
