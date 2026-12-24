#!/usr/bin/env bash
set -euo pipefail
cd tests/cli
command -v yarn >/dev/null 2>&1 || npm install -g yarn@1
yarn install --frozen-lockfile
export MQTTX_BIN="../../dist/$ASSET"
yarn test:package
if [[ $RUNNER_OS == Linux ]]; then
  yarn test:live
fi
