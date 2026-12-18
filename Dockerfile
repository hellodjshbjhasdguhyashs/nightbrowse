
FROM mcr.microsoft.com/playwright:v1.66.0-noble

WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data

COPY package.json ./

RUN npm install --omit=dev --no-audit --no-fund

COPY . .

RUN mkdir -p /app/data \
    && chown -R pwuser:pwuser /app

USER pwuser

EXPOSE 10000

CMD ["npm", "start"]
