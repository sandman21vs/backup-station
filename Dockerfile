FROM alpine:3 AS restic
ARG RESTIC_VERSION=0.20.0
WORKDIR /out
RUN apk add --no-cache curl \
 && for a in amd64 arm64; do curl -fsSL -o $a.bz2 https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_$a.bz2; done \
 && echo "0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7  amd64.bz2" > sums \
 && echo "1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef  arm64.bz2" >> sums \
 && sha256sum -c sums && bunzip2 *.bz2 && rm sums && chmod 755 amd64 arm64

FROM restic/rest-server:0.15.0@sha256:5922067eb6f1ed8a632bc56101677ab4968a3b88a28806423e95ebb5eeecdebb AS rest

FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
ARG TARGETARCH
RUN apk add --no-cache openssh-client
# Both builds are kept: the app copies the matching one to each server it backs up
COPY --from=restic /out /opt/restic
RUN ln -s /opt/restic/${TARGETARCH} /usr/local/bin/restic
COPY --from=rest /usr/bin/rest-server /usr/local/bin/rest-server
COPY package.json /app/
COPY src /app/src
COPY public /app/public
RUN mkdir -p /data /repos && chown node:node /data /repos
USER node
ENV PORT=3000 DATA_DIR=/data REPOS_DIR=/repos
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "/app/src/server.js"]
