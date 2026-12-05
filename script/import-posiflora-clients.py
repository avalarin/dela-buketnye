"""Load a confirmed Posiflora client snapshot using a psql command supplied after --."""
import argparse
import csv
import hashlib
import io
import re
import subprocess
from decimal import Decimal
from pathlib import Path

from openpyxl import load_workbook


def read_clients(path):
    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        records = iter(workbook.active.values)
        header = next(records)
        columns = [header.index(field) for field in ("Имя", "Телефон", "Бонусов накоплено")]
        clients = {}
        total = None
        for line, row in enumerate(records, 2):
            if all(value is None for value in row):
                continue
            name, phone, amount = (row[i] for i in columns)
            if total is not None:
                raise ValueError(f"Строка после итога: {line}")
            amount = Decimal(str(amount))
            if not amount.is_finite() or amount < 0 or int(amount) != amount:
                raise ValueError(f"Некорректные бонусы в строке {line}")
            if name == "Итого" and phone is None:
                total = int(amount)
                continue
            name = name.strip() if isinstance(name, str) else ""
            phone = re.sub(r"[\s()+-]", "", str(phone))
            if len(phone) == 10:
                phone = "7" + phone
            elif len(phone) == 11 and phone.startswith("8"):
                phone = "7" + phone[1:]
            if not re.fullmatch(r"[0-9]{10,15}", phone) or not 1 <= len(name) <= 120 or any(ch in name for ch in "\r\n\x00"):
                raise ValueError(f"Некорректная карточка в строке {line}")
            old_name, old_amount = clients.get(phone, ("", 0))
            clients[phone] = (max((old_name, name), key=len), old_amount + int(amount))
        if not clients or total != sum(value[1] for value in clients.values()):
            raise ValueError("Итог бонусов не совпадает с суммой карточек")
        return clients
    finally:
        workbook.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=["dev", "prod"], required=True)
    parser.add_argument("--apply", action="store_true", help="Commit the verified transaction (default: rollback)")
    parser.add_argument("workbook", type=Path)
    parser.add_argument("command", nargs=argparse.REMAINDER, help="psql -X or a wrapper that reads SQL on stdin")
    args = parser.parse_args()
    command = args.command
    if command[:1] == ["--"]:
        command = command[1:]
    if not command:
        parser.error("Укажите команду psql после --")
    # Read once so the fingerprint and the rows always describe the same file.
    source = args.workbook.read_bytes()
    marker = "posiflora-clients:" + hashlib.sha256(source).hexdigest()
    clients = read_clients(io.BytesIO(source))
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n", quoting=csv.QUOTE_ALL)
    for phone, (name, amount) in clients.items():
        writer.writerow((phone, name, amount))
    sql = Path(__file__).with_suffix(".sql").read_text()
    # The original dev importer identified this exact workbook but stored numbered aliases.
    current_marker = marker + ":source-contacts" if args.target == "dev" else marker
    sql = sql.replace("@SCHEMA@", args.target).replace("@MARKER@", current_marker)
    sql = sql.replace("@ORIGINAL_MARKER@", marker)
    sql = sql.replace("@FINISH@", "COMMIT;" if args.apply else "ROLLBACK;")
    sql = sql.replace("@DATA@", buffer.getvalue().rstrip("\n"))
    subprocess.run(command, input=sql.encode(), check=True)


if __name__ == "__main__":
    main()
