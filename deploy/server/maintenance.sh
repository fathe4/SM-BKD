#!/bin/bash
# Every night (cron): back up the database, then free what the server no longer needs. Never deletes code or live data.
# The database's own old bot records are cleared by the API (sm_cleanup).
set -u; umask 077; export PATH=/usr/local/bin:/usr/bin:/bin
B=~/backups; LOG=~/dambala/maintenance.log; mkdir -p "$B"
say(){ echo "$(date '+%F %T') $*" >> "$LOG"; }
F="$B/dambala-$(date +%F).dump"
if docker exec sm-db pg_dump -U sm_admin -Fc dambala > "$F.part" && docker exec -i sm-db pg_restore -l < "$F.part" > /dev/null; then
  mv "$F.part" "$F"; say "backup ok $(du -h "$F" | cut -f1)"
  # Old backups go only after a new one has succeeded. The newest 14 always stay.
  ls -1t "$B"/dambala-*.dump | tail -n +15 | xargs -r rm -f --
else rm -f "$F.part"; say "BACKUP FAILED"; fi
sudo -n journalctl --vacuum-size=200M > /dev/null 2>&1
if [ "$(date +%u)" = 7 ]; then # Sundays
  docker image prune -f > /dev/null 2>&1; docker builder prune -f > /dev/null 2>&1
  rm -rf ~/.cache/yarn ~/.cache/pnpm ~/.npm/_cacache ~/.local/share/pnpm/store
  sudo -n apt-get clean
fi
tail -n 400 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
U=$(df --output=pcent / | tail -1 | tr -dc 0-9); say "disk ${U}% used$([ "$U" -ge 85 ] && echo ' - GETTING FULL')"
