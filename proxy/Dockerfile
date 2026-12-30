# Egress proxy sidecar (squid). Runs unprivileged; port 3128 needs no capabilities.
# Build: wslc build -t claude-egress-proxy:local proxy
#
# Pin the base image to a digest for reproducible builds, for example
#   ARG BASE_IMAGE=alpine:3.22@sha256:<digest>
ARG BASE_IMAGE=alpine:3.22
FROM ${BASE_IMAGE}

# Time of the last full update (Build-ClaudeSandbox.ps1 -Update); a new value installs again.
ARG REFRESH=""
RUN echo "packages from ${REFRESH:-an unknown time}"

RUN apk add --no-cache squid tini \
 && mkdir -p /run/squid \
 && chown -R squid:squid /run/squid /var/cache/squid /var/log/squid

COPY squid.conf install.conf /etc/squid/
COPY install-auth.sh /usr/local/bin/install-auth.sh
COPY entrypoint.sh /usr/local/bin/proxy-entrypoint.sh
# Strip Windows line endings in case the files were edited on Windows.
RUN sed -i 's/\r$//' /etc/squid/squid.conf /etc/squid/install.conf /usr/local/bin/install-auth.sh /usr/local/bin/proxy-entrypoint.sh \
 && chmod 0644 /etc/squid/squid.conf /etc/squid/install.conf \
 && chmod 0755 /usr/local/bin/install-auth.sh /usr/local/bin/proxy-entrypoint.sh

USER squid
EXPOSE 3128
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/proxy-entrypoint.sh"]
