import json
import os
import pathlib
import re
import secrets
import subprocess


directory = pathlib.Path(os.environ["CONFIG_DIR"])
config_path = directory / "server.json"
settings = json.loads(config_path.read_text()) if config_path.exists() else {}
for name in ("db_password", "app_password", "migration_password", "gate_password", "backup_password"):
    if name not in settings:
        settings[name] = secrets.token_urlsafe(32)

defaults = {
    "dev_domain": "dela-buketnye-dev.avalarin.net",
    "gate_user": "team",
    "certbot_email": "",
    "telegram_chat_id": "",
    "telegram_bot_token": "",
    "backup_repository": "",
    "backup_ssh_private_key": "",
    "backup_known_hosts": "",
}
for name, default in defaults.items():
    settings[name] = os.environ.get(name.upper(), settings.get(name, default))
if not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", settings["dev_domain"]):
    raise SystemExit("Invalid DEV_DOMAIN")
if not re.fullmatch(r"[A-Za-z0-9_@.+-]+", settings["gate_user"]):
    raise SystemExit("Invalid GATE_USER")
if settings["telegram_chat_id"] and not settings["telegram_bot_token"]:
    raise SystemExit("TELEGRAM_CHAT_ID requires TELEGRAM_BOT_TOKEN")
if settings["telegram_chat_id"] and not re.fullmatch(r"-?\d+", settings["telegram_chat_id"]):
    raise SystemExit("Invalid TELEGRAM_CHAT_ID")
if settings["backup_repository"] and settings["backup_repository"] != "/var/backups/dela-buketnye-dev/restic":
    if not re.fullmatch(r"sftp:[\w.-]+@[\w.-]+:[\w./-]+", settings["backup_repository"]):
        raise SystemExit("Use sftp:user@host:path for BACKUP_REPOSITORY")
    if not (settings["backup_ssh_private_key"] and settings["backup_known_hosts"]):
        raise SystemExit("The off-host repository requires a restricted SSH key and pinned host key")
if "gate_hash" not in settings:
    settings["gate_hash"] = subprocess.check_output(
        ["openssl", "passwd", "-apr1", "-stdin"], input=settings["gate_password"] + "\n", text=True
    ).strip()
settings["deploy_public_key"] = (directory / "dev-deploy.pub").read_text().strip()
temporary = config_path.with_suffix(".tmp")
temporary.write_text(json.dumps(settings, indent=2) + "\n")
temporary.replace(config_path)
