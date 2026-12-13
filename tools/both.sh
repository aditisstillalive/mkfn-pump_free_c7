#!/usr/bin/env bash
# Research only. Runs one lab grid on two window groups and prints each setting's two summaries
# side by side, sorted by the sum of both totals. A setting is kept only if it holds in both.
#   tools/both.sh '<set json>' '<grid json>'            groups: in (Nov) and out (Dec)
#   A=<split> B=<split> tools/both.sh ...                any two splits or name lists
set -euo pipefail
S=${SCRATCH:-/tmp/claude-1000/s/530180416239/scratchpad}
cd "$(dirname "$0")/.."
A=${A:-in}
B=${B:-out}
n=$(node -e "let g=JSON.parse(process.argv[1]);console.log(Object.values(g).reduce((a,v)=>a*v.length,1))" "$2")
node tools/lab.ts --harness=$S/harness --win=$S/win --split=$A --jobs=3 --set="$1" --grid="$2" 2>/dev/null | tail -n "$n" > $S/b-a.txt
node tools/lab.ts --harness=$S/harness --win=$S/win --split=$B --jobs=3 --set="$1" --grid="$2" 2>/dev/null | tail -n "$n" > $S/b-b.txt
paste -d'#' $S/b-a.txt $S/b-b.txt | awk -F'#' '{
  split($1,a," tot "); split($2,b," tot ");
  ta=a[2]+0; tb=b[2]+0;
  sa=a[2]; sub(/ ex3.*/,"",sa); sb=b[2]; sub(/ ex3.*/,"",sb);
  printf "%8.2f  %s\n     A %s\n     B %s\n", ta+tb, a[1], sa, sb
}' | paste - - - | sort -g -r | tr '\t' '\n'
