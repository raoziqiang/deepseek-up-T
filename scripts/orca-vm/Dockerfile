FROM node:22-bookworm

ARG SSH_USER=orca
ARG PROJECT_ROOT=/workspace/deepseek-up-T
ARG REPO_URL=https://github.com/raoziqiang/deepseek-up-T.git
ARG REPO_REF=main

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    gnupg \
    jq \
    openssh-server \
    ripgrep \
    sudo \
  && install -m 0755 -d /etc/apt/keyrings \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
     -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
  && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
     > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*

# Install Codex CLI globally so non-interactive SSH shells find it on /usr/local/bin.
RUN npm install -g @openai/codex && npm cache clean --force

# Create non-root workspace user with unlocked shadow entry for key-only SSH login.
RUN useradd -m -s /bin/bash "${SSH_USER}" \
  && usermod -p '*' "${SSH_USER}" \
  && echo "${SSH_USER} ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/${SSH_USER}" \
  && chmod 0440 "/etc/sudoers.d/${SSH_USER}" \
  && mkdir -p /run/sshd /workspace "/home/${SSH_USER}/.ssh" \
  && chmod 700 "/home/${SSH_USER}/.ssh" \
  && chown -R "${SSH_USER}:${SSH_USER}" /workspace "/home/${SSH_USER}"

# Harden sshd for key-only login and container reliability.
RUN printf '%s\n' \
    'PasswordAuthentication no' \
    'KbdInteractiveAuthentication no' \
    'PubkeyAuthentication yes' \
    'PermitRootLogin no' \
    "AllowUsers ${SSH_USER}" \
    'UsePAM no' \
    'ClientAliveInterval 30' \
    'ClientAliveCountMax 3' \
    > /etc/ssh/sshd_config.d/99-orca.conf

# Avoid Debian GnuTLS HTTP/2 disconnects on large Git packs.
RUN git config --system http.version HTTP/1.1 \
  && git config --system http.postBuffer 524288000

# Pre-clone the repository so per-workspace create only needs a fast fetch.
# Uses a local git bundle when provided by docker-ssh-base-snapshot.mjs, or clones from REPO_URL directly.
COPY orca-docker-ssh-entrypoint.sh .seed.bundl[e] /tmp/orca-build/
RUN if [ -f /tmp/orca-build/.seed.bundle ]; then \
      chmod 0644 /tmp/orca-build/.seed.bundle \
      && su - "${SSH_USER}" -c "git init '${PROJECT_ROOT}' && git -C '${PROJECT_ROOT}' fetch /tmp/orca-build/.seed.bundle 'refs/orca-seed/${REPO_REF}:refs/heads/${REPO_REF}' && git -C '${PROJECT_ROOT}' checkout '${REPO_REF}' && git -C '${PROJECT_ROOT}' remote add origin '${REPO_URL}' && git -C '${PROJECT_ROOT}' fetch origin '${REPO_REF}' && git -C '${PROJECT_ROOT}' checkout -B '${REPO_REF}' FETCH_HEAD"; \
    else \
      su - "${SSH_USER}" -c "git clone --branch '${REPO_REF}' '${REPO_URL}' '${PROJECT_ROOT}'"; \
    fi \
  && mv /tmp/orca-build/orca-docker-ssh-entrypoint.sh /usr/local/bin/orca-docker-ssh-entrypoint \
  && sed -i 's/\r$//' /usr/local/bin/orca-docker-ssh-entrypoint \
  && chmod 0755 /usr/local/bin/orca-docker-ssh-entrypoint \
  && rm -rf /tmp/orca-build

# Remove any baked SSH host keys; entrypoint generates unique keys per container on first start.
RUN rm -f /etc/ssh/ssh_host_*

EXPOSE 22
ENTRYPOINT ["/usr/local/bin/orca-docker-ssh-entrypoint"]
