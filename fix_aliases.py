#!/usr/bin/env python3
"""fix_aliases.py CONTENT_DIR — remove aliases (redirects) that would clash.

Old URLs of the one-language site are kept as aliases on both language halves
(content/en, content/nl). An alias must not be the URL of a real page, and
two pages must not claim the same alias. When they do, English wins: the alias
is removed from the Dutch page (English is the site's main language, and every
English page links to its Dutch version).
"""
import os
import re
import sys

ALIASES = re.compile(r'^aliases:\s*\[(.*)\]\s*$', re.M)


def page_url(lang, rel):
    u = rel[:-3]
    if u == "_index":
        u = ""
    elif u.endswith("/_index"):
        u = u[:-len("/_index")]
    u = ("/" if lang == "en" else f"/{lang}/") + u + ("/" if u else "")
    return u.replace(" ", "-")


def front_matter(text):
    if not text.startswith("---\n"):
        return None, None
    end = text.find("\n---", 4)
    return (text[:end], text[end:]) if end > 0 else (None, None)


def main(content):
    files = []      # (lang, path)
    for lang in sorted(os.listdir(content)):
        for root, _, names in os.walk(os.path.join(content, lang)):
            files += [(lang, os.path.join(root, n)) for n in names if n.endswith(".md")]
    pages = {page_url(l, os.path.relpath(p, os.path.join(content, l))) for l, p in files}

    claimed = set()
    removed = 0
    # English first, so it keeps an alias that both halves claim
    for lang, path in sorted(files, key=lambda f: (f[0] != "en", f[1])):
        text = open(path, encoding="utf-8").read()
        fm, rest = front_matter(text)
        m = fm and ALIASES.search(fm)
        if not m:
            continue
        keep = []
        for a in re.findall(r'"([^"]+)"', m.group(1)):
            if a in pages or a in claimed:
                removed += 1
                continue
            claimed.add(a)
            keep.append(a)
        line = "aliases: [" + ", ".join(f'"{a}"' for a in keep) + "]" if keep else ""
        fm = fm[:m.start()] + line + fm[m.end():]
        fm = re.sub(r"\n\n+", "\n", fm)
        open(path, "w", encoding="utf-8").write(fm + rest)
    print(f"Removed {removed} clashing aliases")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
