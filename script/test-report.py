import html
import json
import sys
from collections import defaultdict
from pathlib import Path


work, report = map(Path, sys.argv[1:3])
api_passed, e2e_passed = (status == "0" for status in sys.argv[3:])
sources = Path(__file__).resolve().parents[1]


def read_json(path, default):
    return json.loads(path.read_text()) if path.exists() and path.stat().st_size else default


def read_go_results():
    results = {}
    for line in (work / "go.jsonl").read_text().splitlines():
        if not line.startswith("{"):
            continue
        event = json.loads(line)
        if "Test" in event and event["Action"] in {"pass", "fail", "skip"}:
            results[event["Test"]] = event["Action"]
    return results


def browser_cases(suite, parents=()):
    title = suite.get("title")
    path = (*parents, title) if title and title != suite.get("file") else parents
    for spec in suite.get("specs", []):
        results = [item["status"] for item in spec["tests"]]
        status = "skip" if "skipped" in results else "pass" if spec["ok"] else "fail"
        yield " → ".join(path) or "Общие сценарии", spec["title"], "E2E", status
    for child in suite.get("suites", []):
        yield from browser_cases(child, path)


def read_go_coverage():
    profile = work / "go.cover"
    modules = defaultdict(lambda: [0, 0])
    if profile.exists():
        for line in profile.read_text().splitlines()[1:]:
            block, size, count = line.split()
            path = block.rsplit(":", 1)[0].removeprefix("dela-buketnye/")
            statements = int(size)
            modules[path][0] += statements if int(count) else 0
            modules[path][1] += statements
    return modules


def read_browser_coverage():
    modules = defaultdict(dict)
    for file in (work / "browser-coverage").glob("*.json"):
        for snapshot in read_json(file, []):
            for path, counts in snapshot.items():
                for statement, hits in counts["s"].items():
                    modules[path][statement] = modules[path].get(statement, False) or hits > 0
    return {path: (sum(statements.values()), len(statements)) for path, statements in modules.items()}


def row(*values):
    return "<tr>" + "".join(f"<td>{html.escape(str(value))}</td>" for value in values) + "</tr>"


def coverage_rows(paths, measurements):
    covered = total_statements = 0
    for path in paths:
        hit, total = measurements.get(path, (0, 0))
        covered += hit
        total_statements += total
        yield row(path, f"{hit} / {total}" if total else "—", f"{hit / total:.1%}" if total else "—")
    if total_statements:
        yield row("Итого по измеренным модулям", f"{covered} / {total_statements}", f"{covered / total_statements:.1%}")


go = read_go_results()
api_cases = {
    "Вход": "Создание и сброс суперадминистратора, вход и выход, отзыв сеансов, защита Origin",
    "Настройки магазина": "Права ролей, ошибочный часовой пояс и сохранение выбранного значения",
    "Управление пользователями": "Создание, дубликат email, запреты POST и PATCH, смена ролей, отключение, границы длины пароля",
}
cases = [
    (scenario, detail, "Интеграционный API", go.get("TestAccessLifecycle"))
    for scenario, detail in api_cases.items()
]
cases.append(("Пароли", "Границы длины Unicode, сравнение полного пароля и старые bcrypt-хеши", "Unit",
              go.get("TestPasswordCharacterLengthAndCompatibility")))
browser = read_json(work / "e2e.json", {"suites": []})
for suite in browser["suites"]:
    cases.extend(browser_cases(suite))

status_text = {"pass": "Пройден", "fail": "Ошибка", "skip": "Пропущен", None: "Нет результата"}
go_paths = sorted(
    str(path.relative_to(sources))
    for directory in ("cmd", "migrations")
    for path in (sources / directory).rglob("*.go")
    if not path.name.endswith("_test.go")
)
web_paths = sorted(str(path.relative_to(sources)) for path in (sources / "web/src").rglob("*")
                   if path.suffix in {".ts", ".tsx"})
case_table = "\n".join(row(scenario, detail, level, status_text[status])
                       for scenario, detail, level, status in cases)
go_table = "\n".join(coverage_rows(go_paths, read_go_coverage()))
web_coverage = read_browser_coverage()
web_table = "\n".join(coverage_rows(web_paths, web_coverage))
summary = ("Все наборы прошли." if api_passed and e2e_passed else
           f"Go: {'успех' if api_passed else 'ошибка'}. E2E: {'успех' if e2e_passed else 'ошибка'}.")
if not browser["suites"]:
    summary += " Playwright не вернул результаты."
if not web_coverage:
    summary += " Покрытие TypeScript не измерено."

(report / "index.html").write_text(f"""<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Отчёт по тестированию</title>
<style>
body {{ font: 16px/1.5 system-ui, sans-serif; color: #202a24; background: #f5f7f4; margin: 0; }}
main {{ max-width: 70rem; margin: auto; padding: 2rem 1rem; }}
section {{ margin-bottom: 2rem; }}
.table {{ overflow-x: auto; }}
table {{ border-collapse: collapse; width: 100%; background: #fff; }}
th, td {{ padding: .55rem .8rem; text-align: left; border-bottom: 1px solid #d7e0d8; }}
th {{ background: #e1ece2; }}
</style>
<main>
<h1>Отчёт по тестированию</h1>
<p>{html.escape(summary)}</p>
<section><h2>Покрытые сценарии и тест-кейсы</h2>
<p>Строки API содержат результат общего интеграционного теста. Строки Playwright показывают результат каждого сценария.</p>
<div class="table"><table><thead><tr><th>Сценарий</th><th>Тест-кейс</th><th>Уровень</th><th>Результат</th></tr></thead>
<tbody>{case_table}</tbody></table></div></section>
<section><h2>Покрытие Go</h2><p>Доля выполненных инструкций при запуске unit- и интеграционных тестов.</p>
<div class="table"><table><thead><tr><th>Модуль</th><th>Инструкции</th><th>Покрытие</th></tr></thead>
<tbody>{go_table}</tbody></table></div></section>
<section><h2>Покрытие TypeScript</h2><p>Доля выполненных инструкций в браузере при прогоне E2E. Прочерк означает отсутствие измерения или исполняемых инструкций.</p>
<div class="table"><table><thead><tr><th>Модуль</th><th>Инструкции</th><th>Покрытие</th></tr></thead>
<tbody>{web_table}</tbody></table></div></section>
<p>Покрытие SQL, CSS и сценариев оболочки не измеряется.</p>
</main></html>
""", encoding="utf-8")

sys.exit(0 if browser["suites"] and web_coverage and (work / "go.cover").exists() else 1)
