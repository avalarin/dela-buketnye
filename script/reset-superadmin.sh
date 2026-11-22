#!/usr/bin/env bash
set -euo pipefail
set +x

if [[ $# != 1 || ! -t 0 ]]; then
  echo "Использование в терминале: $0 EMAIL" >&2
  exit 2
fi
cd /opt/dela-buketnye

IFS= read -r -s -p 'Новый пароль: ' password
printf '\n' >&2
IFS= read -r -s -p 'Повторите пароль: ' confirmation
printf '\n' >&2
if [[ $password != "$confirmation" ]]; then
  echo "Пароли не совпадают" >&2
  exit 2
fi

exec 9>dev.lock
flock -w 30 9
printf '%s' "$password" | docker compose exec -T app /usr/local/bin/shop reset-superadmin "$1"
