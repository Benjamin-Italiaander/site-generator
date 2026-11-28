#!/usr/bin/env python3
"""sync_external.py NOTES_DIR [--local OWNER/REPO=DIR ...] [--no-translate]

Notes whose content lives somewhere else, for example the README of a GitHub
repository. A note like this is a small file in My_Notes with `external:` in
its front matter:

    ---
    title: "Kitty Terminal: My Working Config"
    external: "https://github.com/OWNER/REPO/blob/HEAD/README.md"
    ---

On every run this script:
  * downloads the file (raw.githubusercontent.com) and puts it in the note:
    its front matter (title, description, date, genre, topic, ...) and its
    text, with relative links pointing to GitHub;
  * checks whether the Dutch version (<name>_nl.md) is still up to date
    (externalHash in the front matter) and warns when it is not. Only with
    NOTES_AI_TRANSLATE=1 (or --translate) it lets the local AI (Ollama)
    translate it; the Dutch of small local models was too poor, so this is
    off by default;
  * leaves everything as it is when the download or the AI is not available.

The notes are changed in place, so commit My_Notes afterwards.

  --local OWNER/REPO=DIR  read that repository from a local folder instead of
                          GitHub (to try changes before you push them)
  --translate             translate with the local AI (same as NOTES_AI_TRANSLATE=1)
  --no-translate          never call the AI (the default)

Environment: OLLAMA_HOST (default http://localhost:11434),
             NOTES_AI_MODEL (default qwen3:8b).
"""
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.request

OLLAMA = os.environ.get("OLLAMA_HOST", "http://localhost:11434").rstrip("/")
if not OLLAMA.startswith("http"):
    OLLAMA = "http://" + OLLAMA
MODEL = os.environ.get("NOTES_AI_MODEL", "qwen3:8b")
GITHUB = re.compile(r"^https://github\.com/([^/]+/[^/]+)/blob/([^/]+)/(.+)$")


# ------------------------------------------------------------------ front matter
def split(text):
    """(front matter lines, body). Blank lines before the opening --- are allowed."""
    stripped = text.lstrip("\n")
    if not stripped.startswith("---\n"):
        return [], text
    end = stripped.find("\n---", 4)
    if end < 0:
        return [], text
    fm = [l for l in stripped[4:end].split("\n") if l.strip()]
    body = stripped[end + 4:].lstrip("\n")
    return fm, body


def fm_dict(lines):
    d = {}
    for l in lines:
        m = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", l)
        if m:
            d[m.group(1)] = m.group(2).strip()
    return d


def unquote(v):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
        v = v[1:-1]
    return v.replace('\\"', '"')


def q(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def write_note(path, fields, body):
    lines = ["---"] + [f"{k}: {v}" for k, v in fields.items()] + ["---", "", body.rstrip("\n"), ""]
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


# ------------------------------------------------------------------ fetching
def fetch(url, local):
    m = GITHUB.match(url)
    if not m:
        raise ValueError(f"not a GitHub file URL: {url}")
    repo, branch, path = m.groups()
    if repo in local:
        with open(os.path.join(local[repo], path), encoding="utf-8") as f:
            return f.read(), repo, branch, path
    raw = f"https://raw.githubusercontent.com/{repo}/{branch}/{path}"
    with urllib.request.urlopen(urllib.request.Request(raw, headers={"User-Agent": "notes-site-sync"}), timeout=30) as r:
        return r.read().decode("utf-8"), repo, branch, path


def absolute_links(body, repo, branch, path):
    """Relative links and images in the README point to the file on GitHub."""
    base = os.path.dirname(path)

    def fix(m):
        bang, text, target = m.group(1), m.group(2), m.group(3)
        if re.match(r"^([a-z][a-z0-9+.-]*:|#|/)", target, re.I):
            return m.group(0)
        target = os.path.normpath(os.path.join(base, target)).replace(os.sep, "/")
        if bang:
            return f"![{text}](https://raw.githubusercontent.com/{repo}/{branch}/{target})"
        return f"[{text}](https://github.com/{repo}/blob/{branch}/{target})"

    out, fence = [], False
    for line in body.split("\n"):
        if re.match(r"^\s*(```|~~~)", line):
            fence = not fence
        out.append(line if fence else re.sub(r"(!?)\[([^\]]*)\]\(([^)\s]+)\)", fix, line))
    return "\n".join(out)


# ------------------------------------------------------------------ translating
def ai_available():
    try:
        with urllib.request.urlopen(f"{OLLAMA}/api/tags", timeout=5) as r:
            names = [m["name"] for m in json.load(r).get("models", [])]
        if MODEL not in names and MODEL + ":latest" not in names:
            print(f"⚠️  AI model {MODEL} not found in Ollama (have: {', '.join(names)})")
            return False
        return True
    except (urllib.error.URLError, OSError, ValueError):
        return False


PROMPT = """You translate Markdown documents from English to Dutch (as spoken in the Netherlands).
Rules:
- Translate the text naturally and informally (use "je", not "u").
- Keep all Markdown exactly: headings (#), lists, tables, **bold**, *italic*, links, emoji.
- Keep every placeholder such as ⟦C0⟧, ⟦I3⟧ or ⟦U2⟧ exactly as it is, in the right place.
- Keep product names, commands and file names in English.
- Use correct Dutch articles and common Dutch computer words: "het installatieprogramma",
  "sneltoets" (shortcut), "tabbalk", "lettertype", "klembord", "het toetsenbord".
- Output only the translated Markdown, nothing else."""


def ask(text):
    data = json.dumps({
        "model": MODEL, "stream": False, "think": False,
        "options": {"temperature": 0.2, "num_ctx": 8192},
        "messages": [{"role": "system", "content": PROMPT}, {"role": "user", "content": text}],
    }).encode()
    req = urllib.request.Request(f"{OLLAMA}/api/chat", data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=600) as r:
        out = json.load(r)["message"]["content"]
    out = re.sub(r"<think>.*?</think>", "", out, flags=re.S).strip()
    out = re.sub(r"^```(?:markdown|md)?\n(.*)\n```$", r"\1", out, flags=re.S)   # model wrapped it
    return out


def protect(md):
    """Replace code blocks, inline code and link targets by placeholders."""
    keep = []

    def put(kind, s):
        keep.append(s)
        return f"⟦{kind}{len(keep) - 1}⟧"

    md = re.sub(r"(?ms)^(\s*)(```|~~~).*?^\s*\2[^\n]*$", lambda m: put("C", m.group(0)), md)
    md = re.sub(r"(?m)^(-{3,}|\*{3,})[ \t]*$", lambda m: put("C", m.group(0)), md)   # --- lines
    md = re.sub(r"(?s)\$\$.*?\$\$", lambda m: put("C", m.group(0)), md)              # $$ math $$
    md = re.sub(r"`[^`\n]+`", lambda m: put("I", m.group(0)), md)
    md = re.sub(r"(?<![\\\w$])\$[^$\n]+\$(?![\w$])", lambda m: put("I", m.group(0)), md)   # $math$
    md = re.sub(r"\]\(([^)\s]+)\)", lambda m: "](" + put("U", m.group(1)) + ")", md)
    return md, keep


def restore(md, keep):
    return re.sub(r"⟦[CIU](\d+)⟧", lambda m: keep[int(m.group(1))], md)


def chunks(md, size=1800):
    """Split before headings, into pieces of about `size` characters."""
    parts, cur = [], []
    for line in md.split("\n"):
        if line.startswith("#") and sum(len(l) + 1 for l in cur) > size:
            parts.append("\n".join(cur))
            cur = []
        cur.append(line)
    parts.append("\n".join(cur))
    return [p for p in parts if p.strip()] or [md]


def translate(md):
    text, keep = protect(md)
    out = []
    for i, part in enumerate(chunks(text), 1):
        want = sorted(re.findall(r"⟦[CIU]\d+⟧", part))
        result = None
        for attempt in (1, 2):
            t = ask(part)
            if sorted(re.findall(r"⟦[CIU]\d+⟧", t)) == want:
                result = t
                break
        if result is None:
            print(f"   ⚠️  part {i}: the AI changed the code/links, kept that part in English")
            result = part
        out.append(result)
        print(f"   translated part {i}")
    return restore("\n\n".join(out), keep)


def translate_line(s):
    if not s:
        return s
    t = ask(s).strip().split("\n")[0]
    return t.strip('"') or s


# ------------------------------------------------------------------ main
def sync(note, notes, local, use_ai):
    fm_lines, _ = split(open(note, encoding="utf-8").read())
    stub = fm_dict(fm_lines)
    url = unquote(stub["external"])
    rel = os.path.relpath(note, notes)
    try:
        text, repo, branch, path = fetch(url, local)
    except (urllib.error.URLError, OSError, ValueError) as e:
        print(f"⚠️  {rel}: could not get {url} ({e}); kept the current version")
        return False
    digest = hashlib.sha256(text.encode()).hexdigest()[:16]
    src_fm, body = split(text)
    src = fm_dict(src_fm)
    repo_url = f"https://github.com/{repo}"
    changed = False

    # --- the English note
    fields = {}
    for k, v in src.items():
        if k != "author":
            fields[k] = v
    for k in ("title", "date", "genre", "topic", "description"):
        if k not in fields and k in stub:
            fields[k] = stub[k]
    for k, v in stub.items():           # keys only the note has (aliases, ...)
        if k not in fields and k not in ("externalHash",):
            fields[k] = v
    fields["external"] = q(url)
    fields["externalHash"] = q(digest)
    body = absolute_links(body, repo, branch, path)
    en_body = (f"> 📦 *This page comes from my GitHub repository [{repo.split('/')[1]}]({repo_url}) "
               f"and is updated automatically when I change it there.*\n\n{body}")
    if unquote(stub.get("externalHash", "")) != digest:
        write_note(note, fields, en_body)
        print(f"✓ {rel}: updated from {url}")
        changed = True

    # --- the Dutch translation
    stem, ext = os.path.splitext(note)
    nl_path = stem + "_nl" + ext
    nl_hash = ""
    if os.path.exists(nl_path):
        nl_hash = unquote(fm_dict(split(open(nl_path, encoding="utf-8").read())[0]).get("externalHash", ""))
    if nl_hash == digest:
        return changed
    if not use_ai:
        print(f"⚠️  {os.path.relpath(nl_path, notes)}: the original changed, the Dutch version needs a new translation"
              " (it stays as it is; NOTES_AI_TRANSLATE=1 lets the local AI do it)")
        return changed
    print(f"… {os.path.relpath(nl_path, notes)}: translating with {MODEL}")
    try:
        nl_fields = dict(fields)
        nl_fields["title"] = q(translate_line(unquote(fields.get("title", ""))))
        if "description" in fields:
            nl_fields["description"] = q(translate_line(unquote(fields["description"])))
        nl_fields["translated_by_ai"] = "true"
        nl_fields["translated_from"] = '"en"'
        nl_fields["original"] = q(os.path.basename(note))
        nl_body = (f"> 🤖 *Deze pagina is met AI vertaald uit het Engels. "
                   f"[Lees het origineel in het Engels]({os.path.basename(note)}).*\n>\n"
                   f"> 📦 *Het origineel staat in mijn GitHub-repository [{repo.split('/')[1]}]({repo_url}) "
                   f"en wordt automatisch bijgewerkt.*\n\n" + translate(body))
    except (urllib.error.URLError, OSError, ValueError, KeyError) as e:
        print(f"⚠️  translation failed ({e}); the Dutch page stays as it was")
        return changed
    write_note(nl_path, nl_fields, nl_body)
    print(f"✓ {os.path.relpath(nl_path, notes)}: translated")
    return True


def main(argv):
    args = [a for a in argv if not a.startswith("--") and "=" not in a]
    if len(args) != 1:
        sys.exit(__doc__)
    notes = os.path.abspath(args[0])
    local = {}
    use_ai = ("--translate" in argv or os.environ.get("NOTES_AI_TRANSLATE") == "1") and "--no-translate" not in argv
    for i, a in enumerate(argv):
        if a == "--local" and i + 1 < len(argv):
            repo, _, d = argv[i + 1].partition("=")
            local[repo] = d
    found = []
    for root, dirs, files in os.walk(notes):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for f in files:
            if f.lower().endswith(".md") and not re.search(r"_nl\.md$", f, re.I):
                p = os.path.join(root, f)
                with open(p, encoding="utf-8", errors="replace") as fh:
                    head = fh.read(2000)
                if re.search(r"^external:\s*\S", head, re.M) and head.lstrip().startswith("---"):
                    found.append(p)
    if not found:
        return
    if use_ai and not ai_available():
        print(f"⚠️  local AI (Ollama at {OLLAMA}) not reachable: Dutch pages of external notes are not updated")
        use_ai = False
    changed = [p for p in sorted(found) if sync(p, notes, local, use_ai)]
    if changed:
        print(f"External notes changed in {notes}: commit them so GitHub has them too.")


if __name__ == "__main__":
    main(sys.argv[1:])
