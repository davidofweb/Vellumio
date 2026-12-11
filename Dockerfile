FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .

ENV NODE_ENV=production
ENV PORT=3000
ENV VELLUM_WORKER_MODE=standalone
ENV VELLUM_DATA_DIR=/data/vellum

RUN mkdir -p /data/vellum && chmod 700 /data/vellum

EXPOSE 3000

CMD ["npm", "run", "worker"]
