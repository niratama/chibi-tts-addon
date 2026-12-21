FROM node:22-bookworm-slim

WORKDIR /app

# Dependencies and models are vendored in the add-on folder, so the image
# build needs no network access. All dependencies are pure JS / WASM and
# therefore architecture-independent.
# --chown + chmod: source files may arrive with restrictive permissions
# (e.g. 660 root) that the non-root runtime user cannot read.
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node node_modules ./node_modules
COPY --chown=node:node src ./src
COPY --chown=node:node models ./models
RUN chmod -R a+rX /app

# No USER directive: the HA supervisor writes /data/options.json as root
# with restrictive permissions, and add-ons conventionally run as root so
# they can read their options.

EXPOSE 10200 10201

CMD ["node", "src/server.mjs"]
