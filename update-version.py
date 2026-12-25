#!/usr/bin/env python3
"""Put a version on all file addresses in index.html.

Run this after each change of a .js or .css file. A test checks it.
Browsers then never mix old and new files from their cache.
"""
import hashlib
import re
from pathlib import Path

ROOT = Path(__file__).parent
PATTERN = re.compile(r'((?:src|href)=")([\w./-]+\.(?:js|css))(?:\?v=\w+)?"')


def add_versions(page):
    def replace(match):
        content = (ROOT / match[2]).read_bytes()
        return f'{match[1]}{match[2]}?v={hashlib.sha256(content).hexdigest()[:8]}"'
    return PATTERN.sub(replace, page)


if __name__ == "__main__":
    index = ROOT / "index.html"
    index.write_text(add_versions(index.read_text()))
