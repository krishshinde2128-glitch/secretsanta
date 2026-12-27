FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY views ./views
COPY public ./public

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_PATH=/app/data/store.json

EXPOSE 3000

CMD ["node", "src/server.js"]
