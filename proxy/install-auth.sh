#!/bin/sh
# Password check for squid (basic auth helper): reads "user password" lines, answers OK or ERR.
want=$(cat /run/squid/install-password)
while read -r user password; do
  if [ -n "$want" ] && [ "$user" = install ] && [ "$password" = "$want" ]; then echo OK; else echo ERR; fi
done
