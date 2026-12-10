FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV VITE_API_BASE_URL=/orchestrator/api/v1
RUN npm --prefix web install && npm --prefix web run build -- --base=/orchestrator/
EXPOSE 9400
CMD ["node", "src/server/index.js"]
