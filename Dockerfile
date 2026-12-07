FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    DEXXSCAN_HOST=0.0.0.0 \
    DEXXSCAN_ALLOW_REMOTE=true \
    DEXXSCAN_PORT=8000 \
    DEXXSCAN_DB_FILE=/data/dexxscan.sqlite

COPY server ./server
RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 8000
CMD ["node", "server/index.mjs"]
