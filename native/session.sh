#!/bin/sh
# Run in tmpfs. Leave Supervisor's autostart policy and the boot partitions alone.
# The session owns exactly one child. Never signal an unrelated PID after it exits.
set -u
umask 077
cd /tmp || exit 1
child=
alive() {
    [ -n "$child" ] && [ "$(readlink /proc/$child/exe 2>/dev/null)" = /tmp/carthing ]
}
cleanup() {
    trap - EXIT HUP INT TERM
    if alive; then
        kill -TERM "$child" 2>/dev/null || :
        sleep 1
        if alive; then kill -KILL "$child" 2>/dev/null || :; fi
    fi
    echo "native session ended, Chromium remains available"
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
# This firmware segfaults in libwayland-client during Chromium shutdown.
# Keep the running kiosk underneath the foreground surface as a hot fallback.
touch /tmp/relaydeck.started || exit 1
echo "native foreground"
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
