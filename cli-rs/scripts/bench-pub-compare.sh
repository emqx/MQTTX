#!/usr/bin/env bash
# bench pub: Rust edition vs Node edition, 200 connections x 1 msg/ms each (target 200k msg/s).
# usage: scripts/bench-pub-compare.sh [port]   (EMQX on 127.0.0.1:<port>; needs cli/dist and target/release)
cd "$(dirname "$0")/.."
PORT=${1:-1883}
ulimit -n 65536
export HOME=$(mktemp -d)
NODE=${NODE:-node}; NJ=$PWD/scripts/node-mqttx.js; M=$PWD/target/release/mqttx
mkdir -p results
runp(){ ed=$1; q=$2; L=$3; shift 3
  /usr/bin/time -l timeout -s INT 90 "$@" bench pub -h 127.0.0.1 -p "$PORT" -c 200 -i 1 -im 1 -q $q -L $L -t 'bp/%i' -v > results/bp-$ed-$q.out 2> results/bp-$ed-$q.time
  rates=$(grep -a "message rate" results/bp-$ed-$q.out | sed -E 's/.*rate: ([0-9]+).*/\1/' | sort -n | awk '{a[NR]=$1} END{print a[int(NR/2)+1]}')
  echo "$ed qos$q L=$L: median $rates msg/s | $(grep -E ' real' results/bp-$ed-$q.time | awk '{print "wall "$1"s user "$3"s sys "$5"s"}') | $(grep -E 'maximum resident' results/bp-$ed-$q.time | awk '{printf "RSS %.0f MiB", $1/1048576}')"
  sleep 20  # let TIME_WAIT sockets expire between runs
}
runp rust 0 1000000 $M; runp node 0 1000000 $NODE $NJ; runp rust 1 500000 $M; runp node 1 500000 $NODE $NJ
