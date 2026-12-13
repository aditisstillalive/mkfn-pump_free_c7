#!/usr/bin/env bash
# Research only. Runs one lab grid twice, on the dev day's slices and on the in-sample finals, and
# prints each setting's two summaries side by side (dev first), sorted by the finals total.
#   tools/both.sh '<set json>' '<grid json>'
set -euo pipefail
S=${SCRATCH:-/tmp/claude-1000/s/530180416239/scratchpad}
cd "$(dirname "$0")/.."
FIN=1126h05,1127h04-s1,1127h04-s2,1127h04-s3,1127h04-s4,1128h17,1124h11,1201h21,1203h02,1128h08,1125h20,1203h14
DEV=dev-s1,dev-s2,dev-s3,dev-s4
n=$(node -e "let g=JSON.parse(process.argv[1]);console.log(Object.values(g).reduce((a,v)=>a*v.length,1))" "$2")
node tools/lab.ts --harness=$S/harness --win=$S/win --split=$DEV --jobs=3 --set="$1" --grid="$2" 2>/dev/null | tail -n "$n" > $S/b-dev.txt
node tools/lab.ts --harness=$S/harness --win=$S/win --split=$FIN --jobs=3 --set="$1" --grid="$2" 2>/dev/null | tail -n "$n" > $S/b-fin.txt
paste -d'#' $S/b-dev.txt $S/b-fin.txt | awk -F'#' '{
  split($1,a," tot "); split($2,b," tot ");
  match(a[2], /^ *[-+0-9.]+/); d=substr(a[2],RSTART,RLENGTH);
  match(b[2], /^ *[-+0-9.]+/); f=substr(b[2],RSTART,RLENGTH);
  printf "%s | dev %7s | fin %s\n", a[1], d, b[2]
}' | sort -t'|' -k3.10,3.17 -g -r
