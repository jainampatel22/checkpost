#!/bin/sh
# with-timeout.sh <seconds> <command...>
# Run a command in its own process group and kill the whole group when the time is up, so a hung test run can
# leave nothing behind: not the runner, not its workers, not a gateway, not a tool server. The command stays in
# the foreground of this script; nothing is detached. Exit code: the command's, or 124 when it was killed.
secs=$1
shift
set -m
"$@" &
pid=$!
trap 'kill -TERM -- -"$pid" 2>/dev/null' INT TERM
# The timer is stopped with the command, so nothing of this script outlives it (a sleep left behind would also
# hold a pipe open and keep `with-timeout.sh ... | tail` waiting).
(
  sleep "$secs" &
  timer=$!
  trap 'kill "$timer" 2>/dev/null; exit 0' TERM
  wait "$timer"
  echo "with-timeout: still running after ${secs}s, killing process group $pid" >&2
  kill -KILL -- -"$pid" 2>/dev/null
) &
watchdog=$!
wait "$pid"
code=$?
kill -TERM "$watchdog" 2>/dev/null
wait "$watchdog" 2>/dev/null
[ "$code" -eq 137 ] && code=124
exit "$code"
