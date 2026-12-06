FROM oven/bun:1.3.14
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run typecheck && bun test && bun run build
ENV NODE_ENV=production
USER bun
CMD ["bun","run","start"]
