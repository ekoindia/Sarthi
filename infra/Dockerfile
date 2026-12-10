FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV VITE_API_BASE_URL=/orchestrator/api/v1
RUN npm --prefix apps/web install && npm --prefix apps/web run build -- --base=/orchestrator/
EXPOSE 9400
CMD ["node", "apps/server/src/index.js"]
