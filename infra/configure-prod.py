import json
import os
from pathlib import Path
import re
import secrets

path = Path(os.environ["CONFIG_DIR"]) / "prod.json"
settings = json.loads(path.read_text()) if path.exists() else {}
settings["prod_domain"] = os.environ.get(
    "PROD_DOMAIN", settings.get("prod_domain", "dela-buketnye.avalarin.net")
)
if not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", settings["prod_domain"]):
    raise SystemExit("Invalid PROD_DOMAIN")
dev = json.loads(path.with_name("server.json").read_text())
if settings["prod_domain"] == dev["dev_domain"]:
    raise SystemExit("PROD_DOMAIN must differ from DEV_DOMAIN")
settings["certbot_email"] = dev["certbot_email"]
for key in ("prod_app_password", "prod_migration_password"):
    if key not in settings:
        settings[key] = secrets.token_urlsafe(32)
temporary = path.with_suffix(".tmp")
temporary.write_text(json.dumps(settings, indent=2) + "\n")
temporary.replace(path)
