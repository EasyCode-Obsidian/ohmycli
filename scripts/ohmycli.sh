#!/bin/sh
set -eu

base=$(CDPATH='' cd -P "$(dirname "$0")" && pwd)
if [ "$#" -eq 1 ] && [ -d "$1" ]; then
    set -- -C "$1"
fi
exec "$base/runtime/node" "$base/package/dist/cli.js" "$@"
