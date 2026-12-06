FROM node:22-alpine

ENV NODE_ENV=production \
    # The Migros login (session.json) lives here, on the volume.
    XDG_CONFIG_HOME=/data \
    MIGROS_MCP_UPDATE_CHECK=false

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
 && mkdir /data && chown node:node /data

USER node
EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8000/healthz || exit 1

# One migros-mcp process per Claude session, closed after 10 idle minutes:
# the Pi 3 has 1 GB. --logLevel none: "info" logs every message, including
# 2FA codes, orders and addresses.
CMD ["node", "/app/node_modules/supergateway/dist/index.js", \
     "--stdio", "node /app/node_modules/migros-mcp/dist/index.js", \
     "--outputTransport", "streamableHttp", \
     "--stateful", "--sessionTimeout", "600000", \
     "--port", "8000", \
     "--healthEndpoint", "/healthz", \
     "--logLevel", "none"]
