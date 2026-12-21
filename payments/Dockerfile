FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node payments/package*.json ./payments/
RUN cd payments && npm ci --omit=dev
COPY --chown=node:node payments/src ./payments/src
COPY --chown=node:node payments/public ./payments/public
COPY --chown=node:node watches/watches.json ./watches/watches.json
WORKDIR /app/payments
USER node
ENV NODE_ENV=production
CMD ["node", "src/server.js"]
