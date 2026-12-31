from html.parser import HTMLParser
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
TARGETS = ["school-admin.html", "student-secure.html"]
EXTERNAL_JS = ["js/secure-attempt-monitor.js"]

class InlineScriptParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.current = None
        self.scripts = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() != "script":
            return
        attributes = dict(attrs)
        if "src" not in attributes:
            self.current = []

    def handle_data(self, data):
        if self.current is not None:
            self.current.append(data)

    def handle_endtag(self, tag):
        if tag.lower() == "script" and self.current is not None:
            source = "".join(self.current)
            if source.strip():
                self.scripts.append(source)
            self.current = None

for relative in TARGETS:
    parser = InlineScriptParser()
    parser.feed((ROOT / relative).read_text(encoding="utf-8"))
    if not parser.scripts:
        raise SystemExit(f"No inline JavaScript found in {relative}")

    for index, source in enumerate(parser.scripts, start=1):
        with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8") as temp:
            temp.write(source)
            temp.flush()
            subprocess.run(["node", "--check", temp.name], check=True)

    print(f"Inline JavaScript syntax OK: {relative} ({len(parser.scripts)} script(s))")

for relative in EXTERNAL_JS:
    subprocess.run(["node", "--check", str(ROOT / relative)], check=True)
    print(f"External JavaScript syntax OK: {relative}")
