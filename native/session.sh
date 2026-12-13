#!/bin/sh
# Run in tmpfs. Leave Supervisor's autostart policy and the boot partitions alone.
# The session owns exactly one child. Never signal an unrelated PID after it exits.
set -u
umask 077
cd /tmp || exit 1
child=
browser=
restore=0
restore_browser() {
    [ "$restore" = 1 ] || return 0
    if [ -n "$browser" ] && [ "$(readlink /proc/$browser/exe)" = /usr/bin/chromium-browser/chrome ]; then
        kill -CONT "$browser" 2>/dev/null || :
    fi
    for n in 1 2 3 4 5 6; do
        supervisorctl status chromium | grep -q RUNNING && return 0
        supervisorctl start chromium >/dev/null 2>&1 || :
        sleep 2
    done
    echo "Could not restore Chromium"
}
alive() {
    [ -n "$child" ] && [ "$(readlink /proc/$child/exe 2>/dev/null)" = /tmp/carthing ]
}
cleanup() {
    trap - EXIT HUP INT TERM
    restore_browser
    if alive; then
        kill -TERM "$child" 2>/dev/null || :
        sleep 1
        if alive; then kill -KILL "$child" 2>/dev/null || :; fi
    fi
    echo "native session ended"
    rm -f /tmp/carthing.pulse /tmp/carthing.return
    rmdir /tmp/carthing.session
}
mkdir /tmp/carthing.session || exit 1
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
rm -f /tmp/carthing.pulse /tmp/carthing.return
supervisorctl status chromium | grep -q RUNNING || exit 1
/tmp/carthing "$@" --guarded &
child=$!
# Rust starts its pulse only after keyboard focus, PC data and a compositor frame.
for n in 1 2 3 4 5 6; do
    sleep 1
    alive || exit 1
    [ -s /tmp/carthing.pulse ] && break
done
[ -s /tmp/carthing.pulse ] || exit 1
echo "native foreground"
touch /tmp/relaydeck.started || exit 1
# This firmware crashes in Wayland teardown on SIGTERM. Freeze only the
# verified kiosk parent so Supervisor uses its bounded stop timeout instead.
# Never change autostart or signal other Chrome processes by name.
browser=$(supervisorctl pid chromium)
case "$browser" in ""|*[!0-9]*) exit 1;; esac
[ "$(readlink /proc/$browser/exe)" = /usr/bin/chromium-browser/chrome ] || exit 1
restore=1
kill -STOP "$browser" || exit 1
supervisorctl stop chromium || exit 1
browser=
supervisorctl status chromium | grep -q STOPPED || exit 1
echo "native only"
last=
stale=0
while alive; do
    if [ -f /tmp/carthing.return ]; then
        sleep 3
        break
    fi
    pulse=
    read -r pulse </tmp/carthing.pulse || :
    if [ "$pulse" = "$last" ]; then
        stale=$((stale+1))
        if [ "$stale" -ge 6 ]; then
            echo "native UI stopped ticking"
            exit 1
        fi
    else
        stale=0
        last=$pulse
    fi
    sleep 2
done
if ! alive; then wait "$child"; fi
