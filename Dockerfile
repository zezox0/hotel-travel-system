FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node . .
RUN mkdir -p /app/data && chown node:node /app/data
ENV NODE_ENV=production PORT=3000
# run as an unprivileged user, not root
USER node
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["node", "server.js"]
