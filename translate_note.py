#!/usr/bin/env python3
"""translate_note.py NOTE.md [NOTE.md ...] [--force]

Translate English notes into Dutch with the local AI (Ollama), the same way
sync_external.py does. Note: with an 8B model the Dutch is rough; check and
correct the result before you publish it.

    some_note.md     -> some_note_nl.md
    some_note_en.md  -> some_note_nl.md
    en.md / README.md -> nl.md

The Dutch file gets translated_by_ai: true, translated_from: "en" and
original: "<file>", and starts with the usual 🤖 line. The English file gets a
"Lees deze pagina in het Nederlands" link (for GitHub). An existing Dutch file
is left alone, unless you add --force.

Environment: OLLAMA_HOST, NOTES_AI_MODEL (see sync_external.py).
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sync_external as ai  # noqa: E402


def dutch_path(path):
    d, name = os.path.split(path)
    stem, ext = os.path.splitext(name)
    if name.lower() in ("en.md", "readme.md"):
        return os.path.join(d, "nl.md")
    if stem.lower().endswith("_en"):
        stem = stem[:-3]
    return os.path.join(d, f"{stem}_nl{ext}")


def translate_file(src, force):
    dst = dutch_path(src)
    if os.path.exists(dst) and not force:
        print(f"skip {dst} (exists; --force to overwrite)")
        return
    text = open(src, encoding="utf-8").read()
    fm_lines, body = ai.split(text)
    fields = ai.fm_dict(fm_lines)
    print(f"… {src}: translating with {ai.MODEL}")
    nl = dict(fields)
    for k in ("title", "description"):
        if k in fields:
            nl[k] = ai.q(ai.translate_line(ai.unquote(fields[k])))
    nl["translated_by_ai"] = "true"
    nl["translated_from"] = '"en"'
    nl["original"] = ai.q(os.path.basename(src))
    # the English "read in Dutch" line is not translated along
    body_en = re.sub(r"^\*🇳🇱 \[[^\]]*\]\([^)]*\)\*\n+", "", body, flags=re.M)
    nl_body = (f"> 🤖 *Deze pagina is met AI vertaald uit het Engels. "
               f"[Lees het origineel in het Engels]({os.path.basename(src)}).*\n\n" + ai.translate(body_en))
    ai.write_note(dst, nl, nl_body)
    print(f"✓ {dst}")

    # a link to the Dutch version at the top of the English note
    link = f"*🇳🇱 [Lees deze pagina in het Nederlands]({os.path.basename(dst)})*"
    if link not in body:
        ai.write_note(src, fields, link + "\n\n" + body)


def main(argv):
    force = "--force" in argv
    files = [a for a in argv if not a.startswith("--")]
    if not files:
        sys.exit(__doc__)
    if not ai.ai_available():
        sys.exit(f"The local AI (Ollama at {ai.OLLAMA}, model {ai.MODEL}) is not available.")
    for f in files:
        translate_file(f, force)


if __name__ == "__main__":
    main(sys.argv[1:])
