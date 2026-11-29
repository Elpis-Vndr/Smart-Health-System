FROM node:20-slim

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

COPY backend ./backend
COPY dist ./dist

ENV PORT=5000
EXPOSE 5000

CMD ["node", "backend/server.js"]