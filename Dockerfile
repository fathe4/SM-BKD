FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000 --network-concurrency 4 --ignore-scripts
COPY . .
RUN yarn build

FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
WORKDIR /app
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000 --network-concurrency 4 --production --ignore-scripts && yarn cache clean

FROM node:22-alpine
WORKDIR /app
# The heap limit keeps the API small on a 2 GB server.
ENV NODE_ENV=production PORT=5000 NODE_OPTIONS=--max-old-space-size=320
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
RUN mkdir -p logs && chown node:node logs
USER node
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:$PORT/health || exit 1
CMD ["node", "dist/app.js"]
