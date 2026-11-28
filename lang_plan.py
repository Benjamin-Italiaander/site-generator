#!/usr/bin/env python3
"""lang_plan.py — decide which language every note in My_Notes belongs to.

    ./lang_plan.py NOTES_DIR

Prints one tab-separated line per page to publish:

    <source path>  <lang>  <destination path>  <fallback>  <role>

  source path   path of the note, relative to NOTES_DIR
  lang          "en" or "nl": the language tree the page goes into
  destination   path inside that language tree (content/<lang>/...)
  fallback      "-", or the language the text is really written in when the
                page is a copy shown because no translation exists
  role          "readme" for a folder page made from a folder README (or its
                translation), "note" for everything else

A note and its translation get the same destination in both trees, so Hugo
links them as translations of each other. Pairs are found by name:

    dir/en.md + dir/nl.md            -> dir/_index.md      (the folder page)
    dir/README.md + dir/nl.md        -> README is English
    dir/README.md + dir/en.md        -> README is Dutch
    X.md + X_nl.md / X.md + X_en.md  -> X.md in both trees
    X_en.md + X_nl.md                -> X.md in both trees

Generated landing pages ("edit en.md / nl.md instead of this file") are
skipped: the en.md / nl.md next to them become the folder page.
A note without a translation is published in both trees.
"""
import os
import re
import sys

LANGS = ("en", "nl")
GENERATED_LANDING = "edit en.md / nl.md instead of this file"


def other(lang):
    return "nl" if lang == "en" else "en"


def guess_lang(path):
    """Language of a note without a translation: front matter `lang:`,
    otherwise a rough count of common Dutch vs English words."""
    try:
        text = open(path, encoding="utf-8", errors="replace").read()
    except OSError:
        return "en"
    m = re.search(r"^lang(?:uage)?:\s*[\"']?(en|nl)", text, re.M)
    if m:
        return m.group(1)
    words = re.findall(r"[a-zA-Zë]+", text.lower())
    nl = sum(w in {"de", "het", "een", "en", "van", "je", "niet", "is", "dat", "voor", "met", "zijn", "ik", "op", "wat"} for w in words)
    en = sum(w in {"the", "a", "and", "of", "you", "not", "is", "that", "for", "with", "are", "i", "on", "what", "to"} for w in words)
    return "nl" if nl > en else "en"


def main(notes):
    rows = []
    for root, dirs, files in os.walk(notes):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        rel_dir = os.path.relpath(root, notes)
        rel_dir = "" if rel_dir == "." else rel_dir
        md = sorted(f for f in files if f.lower().endswith(".md") and not f.startswith("."))
        if not md:
            continue
        j = lambda *p: os.path.join(rel_dir, *p) if rel_dir else os.path.join(*p)
        lower = {f.lower(): f for f in md}

        # --- the folder page: README.md / en.md / nl.md
        readme, en, nl = lower.get("readme.md"), lower.get("en.md"), lower.get("nl.md")
        if readme:
            body = open(os.path.join(root, readme), encoding="utf-8", errors="replace").read()
            if GENERATED_LANDING in body and (en or nl):
                readme = None
        page = {}
        if en:
            page["en"] = en
        if nl:
            page["nl"] = nl
        if readme:
            if en and nl:
                print(f"warning: {j(readme)}: folder has README.md, en.md and nl.md; README.md skipped", file=sys.stderr)
            elif en:
                page["nl"] = readme
            elif nl:
                page["en"] = readme
            else:
                page["both"] = readme
        rows += pair_rows(page, j("_index.md"), root, "readme" if readme else "note")

        # --- the other notes, grouped by name without _en / _nl
        groups = {}
        for f in md:
            if f.lower() in ("readme.md", "en.md", "nl.md"):
                continue
            stem = f[:-3]
            m = re.match(r"^(.*)_(en|nl)$", stem, re.I)
            if m:
                groups.setdefault(m.group(1).lower(), []).append((f, m.group(2).lower(), m.group(1)))
            else:
                groups.setdefault(stem.lower(), []).append((f, None, stem))
        for key, members in sorted(groups.items()):
            plain = [m for m in members if m[1] is None]
            tagged = {m[1]: m for m in members if m[1]}
            base = (plain[0] if plain else members[0])[2]
            page = {lang: m[0] for lang, m in tagged.items()}
            if plain:
                taken = set(tagged)
                if len(taken) == 1:
                    page[other(taken.pop())] = plain[0][0]
                elif not taken:
                    page["both"] = plain[0][0]
                else:
                    print(f"warning: {j(plain[0][0])}: has both _en and _nl versions; skipped", file=sys.stderr)
            rows += pair_rows(page, j(base + ".md"), root)

    for r in rows:
        print("\t".join(r))


def pair_rows(page, dest, root, role="note"):
    """Rows for one page. A missing language gets a copy of the other one."""
    if "both" in page:
        src = page["both"]
        real = guess_lang(os.path.join(root, src))
        page = {real: src}
    rows = []
    for lang in LANGS:
        if lang in page:
            rows.append((rel(root, page[lang]), lang, dest, "-", role))
        elif other(lang) in page:
            rows.append((rel(root, page[other(lang)]), lang, dest, other(lang), role))
    return rows


NOTES = ""


def rel(root, f):
    return os.path.relpath(os.path.join(root, f), NOTES)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    NOTES = os.path.abspath(sys.argv[1])
    main(NOTES)
