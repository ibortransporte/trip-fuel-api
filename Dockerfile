# no browser here: a plain Node image is enough (much smaller than the Playwright one)
FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
ENV LANG C.UTF-8
COPY . .
RUN npm run build
CMD ["node", "dist/index.js"]
