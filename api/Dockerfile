FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY mock-data ./mock-data
COPY scripts ./scripts
COPY src ./src

EXPOSE 8000

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]

HEALTHCHECK CMD node -e 'fetch("http://127.0.0.1:" + (process.env.PORT ?? 8000) + "/health").then(response => { if (!response.ok) process.exitCode = 1; }).catch(() => { process.exitCode = 1; })'
