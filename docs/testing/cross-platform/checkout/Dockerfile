FROM node:24-bookworm-slim
ARG QA_UID=1000
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates libgtk-3-0 libasound2 libnss3 libxss1 libxtst6 libdrm2 libgbm1 libxshmfence1 \
    fonts-liberation fonts-noto-cjk libnotify4 xvfb xauth dbus-x11 libx11-xcb1 libegl1 libgl1 \
    xdg-utils desktop-file-utils libglib2.0-bin openbox x11-utils \
    && rm -rf /var/lib/apt/lists/* \
    && (getent passwd "$QA_UID" >/dev/null || useradd --no-create-home --uid "$QA_UID" qa)
# The bind mount can come from a macOS host. Match its locked tsx transformer.
ARG ESBUILD_VERSION
RUN test -n "$ESBUILD_VERSION" && package="@esbuild/linux-$(node -p process.arch)" \
    && npm install --prefix /opt/tools --no-fund --no-audit --ignore-scripts "$package@$ESBUILD_VERSION" \
    && ln -s "/opt/tools/node_modules/$package/bin/esbuild" /opt/tools/esbuild
ENV ESBUILD_BINARY_PATH=/opt/tools/esbuild HOME=/tmp/home NODE_ENV=test CI=1 RAKAZO_ENV_FILE=none LANG=C.UTF-8
USER ${QA_UID}
WORKDIR /qa
