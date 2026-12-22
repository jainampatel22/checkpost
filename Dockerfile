# checkpost: two images from one file.
#
#   docker build --target gateway   -t checkpost .            the CLI and the stdio gateway
#   docker build --target dashboard -t checkpost-dashboard .  the approvals page and audit views (web/, port 3501)
#
# NOT verified with Docker: there is no Docker daemon on the machine this was written on. The gateway stage is the
# same three commands the README runs natively from a clean clone (npm ci, npm run build, npm prune). The
# dashboard stage follows the scripts in web/package.json.

# ---- build the core -------------------------------------------------------------------------------------------
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
COPY src ./src
# --ignore-scripts: "prepare" would build before the sources are in place on some npm versions; build explicitly
RUN npm ci --ignore-scripts && npm run build && npm prune --omit=dev --ignore-scripts

# ---- the gateway ----------------------------------------------------------------------------------------------
# The gateway is not a network service. It is started by the agent's MCP client and talks over stdin and stdout.
# So this image is used two ways: as a one-off CLI (approvals, log, verify) next to a shared volume, and as the
# source of /opt/checkpost for the image the agent itself runs in (see deploy/README.md).
FROM node:24-slim AS gateway
ENV NODE_ENV=production CHECKPOST_DB=/data/checkpost.db
WORKDIR /opt/checkpost
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY bin ./bin
COPY config ./config
COPY docs/POLICY.md ./docs/POLICY.md
RUN chmod +x bin/checkpost.js && ln -s /opt/checkpost/bin/checkpost.js /usr/local/bin/checkpost \
 && mkdir -p /data && chown node:node /data
USER node
VOLUME /data
ENTRYPOINT ["checkpost"]
CMD ["--help"]

# ---- the dashboard --------------------------------------------------------------------------------------------
# web/ imports the core from ../src, so the build context is the repo root.
FROM node:24-slim AS dashboard-build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
COPY config ./config
COPY evals ./evals
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci
COPY web ./web
RUN cd web && npm run build

FROM node:24-slim AS dashboard
ENV NODE_ENV=production CHECKPOST_DB=/data/checkpost.db CHECKPOST_POLICY=/etc/checkpost/checkpost.yaml
WORKDIR /app
COPY --from=dashboard-build /app ./
RUN mkdir -p /data && chown node:node /data
USER node
WORKDIR /app/web
EXPOSE 3501
CMD ["npm", "run", "start"]
