#!/usr/bin/env python3
"""taxonomy_pages.py NOTES_DIR CONTENT_DIR — topic and genre pages for the site.

Reads NOTES_DIR/taxonomy.toml (the topics and genres with their English and
Dutch names) and writes, for both language halves (CONTENT_DIR/en, /nl):

    topic/_index.md          the overview of all topics
    topic/<slug>/_index.md   one page per topic (name, emoji, description)
    genre/...                the same for genres

so /topic/security/ and /nl/topic/security/ are each other's translation.

It also checks the notes: a note without topic/genre gets them from its
translation (same path in the other half), and unknown names are reported.
"""
import os
import re
import sys
import tomllib

LANGS = ("en", "nl")
KINDS = {
    "topic": {"en": ("Topics", "Every note, sorted by what it is about."),
              "nl": ("Onderwerpen", "Alle notities, gesorteerd op waar ze over gaan.")},
    "genre": {"en": ("Genres", "Every note, sorted by what kind of page it is."),
              "nl": ("Genres", "Alle notities, gesorteerd op wat voor soort pagina het is.")},
}
FIELD = re.compile(r'^(topic|genre):\s*(.*)$', re.M)


def q(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def split_fm(text):
    if not text.startswith("---\n"):
        return None, text
    end = text.find("\n---", 4)
    return text[4:end], text[end:]


def values(raw):
    raw = raw.strip()
    if raw.startswith("["):
        return [v.strip().strip("\"'") for v in raw.strip("[]").split(",") if v.strip()]
    return [raw.strip("\"'")] if raw else []


def main(notes, content):
    path = os.path.join(notes, "taxonomy.toml")
    if not os.path.exists(path):
        print("No taxonomy.toml in the notes: no topic/genre pages")
        return
    tax = tomllib.load(open(path, "rb"))

    # --- the overview and term pages
    n = 0
    for kind, labels in KINDS.items():
        for lang in LANGS:
            base = os.path.join(content, lang, kind)
            os.makedirs(base, exist_ok=True)
            title, desc = labels[lang]
            with open(os.path.join(base, "_index.md"), "w", encoding="utf-8") as f:
                f.write(f"---\ntitle: {q(title)}\ndescription: {q(desc)}\n---\n")
            for slug, t in tax.get(kind, {}).items():
                os.makedirs(os.path.join(base, slug), exist_ok=True)
                with open(os.path.join(base, slug, "_index.md"), "w", encoding="utf-8") as f:
                    f.write("---\n"
                            f"title: {q(t.get(lang) or t.get('en') or slug)}\n"
                            f"description: {q(t.get(lang + '_desc', ''))}\n"
                            f"emoji: {q(t.get('emoji', ''))}\n"
                            + (f"group: {q(t['group'])}\n" if t.get("group") else "")
                            + "---\n")
                n += 1

    # --- the notes: fill in missing fields from the translation, check names
    known = {kind: set(tax.get(kind, {})) for kind in KINDS}
    unknown = {}
    filled = 0
    pages = {}
    for lang in LANGS:
        root = os.path.join(content, lang)
        for dirpath, dirs, files in os.walk(root):
            rel_dir = os.path.relpath(dirpath, root)
            if rel_dir.split(os.sep)[0] in KINDS:
                continue
            for name in files:
                if name.endswith(".md"):
                    pages.setdefault(os.path.normpath(os.path.join(rel_dir, name)), {})[lang] = os.path.join(dirpath, name)
    for rel, by_lang in pages.items():
        fields = {}
        for lang, p in by_lang.items():
            fm, _ = split_fm(open(p, encoding="utf-8").read())
            fields[lang] = dict(FIELD.findall(fm or ""))
        for lang, p in by_lang.items():
            other = fields.get("nl" if lang == "en" else "en", {})
            missing = {k: v for k, v in other.items() if k not in fields[lang]}
            if missing:
                text = open(p, encoding="utf-8").read()
                fm, rest = split_fm(text)
                if fm is not None:
                    fm += "".join(f"\n{k}: {v}" for k, v in missing.items())
                    open(p, "w", encoding="utf-8").write("---\n" + fm + rest)
                    filled += 1
            for k, v in {**fields[lang], **missing}.items():
                for slug in values(v):
                    if slug not in known[k]:
                        unknown.setdefault((k, slug), []).append(rel)
    print(f"Topic/genre pages: {n // len(LANGS)} per language, {filled} notes got them from their translation")
    for (k, slug), where in sorted(unknown.items()):
        print(f"⚠️  unknown {k} {slug!r} (add it to taxonomy.toml): {', '.join(sorted(set(where))[:3])}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
