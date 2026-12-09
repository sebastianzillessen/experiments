FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
 && mkdir /data && chown node:node /data
COPY bot.mjs reminders.mjs status.mjs ./

USER node
CMD ["node", "bot.mjs"]
