FROM node:22-alpine

# Fonts for the list pictures (listimage.mjs): Alpine has none.
RUN apk add --no-cache fontconfig font-dejavu

ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
 && mkdir /data && chown node:node /data
COPY *.mjs ./

USER node
CMD ["node", "bot.mjs"]
