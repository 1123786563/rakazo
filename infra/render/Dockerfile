# The published app image, plus what the shared start script needs to set the disk's owner
# before it drops to the node user.
ARG RAKAZO_IMAGE_TAG=latest
# The repository whose CI publishes the image; override to run a fork's.
ARG RAKAZO_REPOSITORY=1123786563/rakazo
FROM ghcr.io/${RAKAZO_REPOSITORY}/app:${RAKAZO_IMAGE_TAG}
USER root
COPY --chmod=755 infra/sandboxes/computer/apt-security.sh /tmp/apt-security.sh
RUN /tmp/apt-security.sh \
  && apt-get update && apt-get install -y --no-install-recommends gosu tini \
  && rm -rf /var/lib/apt/lists/* \
  && /tmp/apt-security.sh --check && rm -f /tmp/apt-security.sh
COPY --chmod=755 infra/railway/start.sh infra/railway/
COPY --chmod=755 infra/render/start.sh infra/render/
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["bash", "infra/render/start.sh"]
