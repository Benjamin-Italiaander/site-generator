#!/usr/bin/env bash
# fill_site.sh — publish ALL of My_Notes into this Hugo site.
#
#   ./fill_site.sh                 use ../My_Notes (your local working copy)
#   ./fill_site.sh /path/to/notes  use another notes folder
#   ./fill_site.sh --pull          git pull the notes first
#
# What it does:
#   * Markdown (.md / .MD)  -> content/en/<path>.md and content/nl/<path>.md
#       - the site has an English and a Dutch half (Dutch under /nl/);
#         lang_plan.py decides which file goes where: a note and its
#         translation (X.md + X_nl.md, en.md + nl.md, README.md + nl.md, ...)
#         get the same path in both halves, so Hugo links them
#       - a note without a translation is shown in both halves, with a notice
#       - README.md / en.md / nl.md become _index.md (the folder page)
#       - every folder without a README gets a generated _index.md
#       - front matter is added/repaired (title, '...' closer, dates, drafts)
#       - old URLs keep working (aliases); "read this in Dutch" lines are left
#         out (the site has a language switch)
#   * The overview indexes (recipes by dish, reminders by topic, quotes, Linux)
#     are regenerated on every run by the notes' own scripts (GENERATORS below),
#     on a copy of My_Notes, so the site is always up to date
#   * taxonomy.toml in the notes -> a page per topic and genre (/topic/..., /genre/...),
#     listing every note that has that topic: / genre: in its front matter
#   * notes with `external:` in their front matter are first refreshed from
#     GitHub and translated to Dutch with the local AI (sync_external.py)
#   * Every other file (images, pdf, mp4, html, ...) -> static_notes/<same path>
#       so it is served at /<same path>. The render hooks in
#       layouts/_markup/ rewrite relative image/link paths to those URLs.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"

PULL=0
NOTES=""
for arg in "$@"; do
    case "$arg" in
        --pull) PULL=1 ;;
        -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
        *) NOTES="$arg" ;;
    esac
done
NOTES="${NOTES:-../My_Notes}"
CONTENT="content"
STATIC="static_notes"
REPO="git@github.com:Benjamin-Italiaander/My_Notes.git"

# --- Get the notes ------------------------------------------------------------
if [ ! -d "$NOTES" ]; then
    echo "Notes folder '$NOTES' not found, cloning $REPO ..."
    git clone "$REPO" "$NOTES"
elif [ "$PULL" -eq 1 ] && [ -d "$NOTES/.git" ]; then
    git -C "$NOTES" pull --ff-only
fi
NOTES="$(readlink -f "$NOTES")"
echo "Source: $NOTES"

# --- External notes: fetch them from GitHub ---------------------------------
# A note with `external: <GitHub file URL>` in its front matter gets the text of
# that file (e.g. a repository README). You get a warning when its Dutch version
# is out of date (NOTES_AI_TRANSLATE=1 lets the local AI translate it).
# This updates My_Notes itself; commit it afterwards (see sync_external.py).
# To preview a repository before you push it:
#   EXTERNAL_LOCAL=OWNER/REPO=../repo ./fill_site.sh
./sync_external.py "$NOTES" ${EXTERNAL_LOCAL:+--local "$EXTERNAL_LOCAL"}

# --- Build into a staging folder ---------------------------------------------
# Everything is generated in a temp folder first and synced over at the end,
# so a running `hugo server` only sees the files that actually changed.
FINAL_CONTENT="content"
FINAL_STATIC="static_notes"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
CONTENT="$STAGE/content"
STATIC="$STAGE/static_notes"
mkdir -p "$CONTENT" "$STATIC"

# --- Indexes: run the notes' generator scripts on a copy ----------------------
# The overview pages (recipes by dish, reminders by topic, quotes, Linux) are
# generated from the notes' front matter. The scripts run on a copy of
# My_Notes, so the site always has fresh indexes, also when they were not run
# by hand; you get a warning when the copy in My_Notes is out of date.
GENERATORS=(
    "slices_of_life/culinary_notes_by_benjamin/recipes.sh"
    "slices_of_life/quotes_for_life/quotes.sh"
    "slices_of_life/reminders/reminders.sh"
    "make_index.py Linux"
)
mkdir -p "$STAGE/notes"
rsync -a --exclude .git "$NOTES/" "$STAGE/notes/"
for g in "${GENERATORS[@]}"; do
    read -r -a cmd <<< "$g"
    if [ -x "$STAGE/notes/${cmd[0]}" ]; then
        "$STAGE/notes/${cmd[0]}" "${cmd[@]:1}" >/dev/null
    else
        echo "⚠️  generator ${cmd[0]} not found in the notes" >&2
    fi
done
stale="$(diff -rq -x .git "$NOTES" "$STAGE/notes" 2>/dev/null | awk '{ print $2 }' | sed "s|^$NOTES/||" || true)"
if [ -n "$stale" ]; then
    echo "⚠️  Generated indexes in $NOTES are out of date (the site uses fresh ones)."
    echo "   Run the generator scripts there and commit, so GitHub shows them too:"
    printf '%s\n' "$stale" | sed 's/^/     /'
fi
NOTES="$STAGE/notes"

# Turn "my_dir-name" into "My Dir Name"
# (known abbreviations stay upper-case: Cli -> CLI, Ssh -> SSH, ...)
pretty() {
    printf '%s' "$1" | tr '_-' '  ' | sed 's/\b./\u&/g' \
        | sed -E 's/\b(Cli|Ssh|Ssl|Kvm|Gpg|Pgp|Otp|Pam|Piv|Css|Html|Rs232|Nl|En)\b/\U&/g'
}

# Skip: git data, hidden files, vim swap files
find_notes() {
    find "$NOTES" -name .git -prune -o -type f ! -name '.*' ! -name '*.swp' "$@" -print0
}

# --- Assets: everything that is not markdown ----------------------------------
n_assets=0
while IFS= read -r -d '' src; do
    rel="${src#"$NOTES/"}"
    mkdir -p "$STATIC/$(dirname "$rel")"
    cp "$src" "$STATIC/$rel"
    n_assets=$((n_assets + 1))
done < <(find_notes ! -iname '*.md' ! -name taxonomy.toml)

# --- Markdown -----------------------------------------------------------------
# awk program that normalises a note into Hugo-ready markdown:
#   - existing YAML front matter: '...' closer -> '---', add missing title,
#     zero-pad dates (2022-9-7 -> 2022-09-07), year-only dates -> YYYY-01-01,
#     draft: true -> false (everything gets published)
#   - no front matter: create one, title = first '# heading' or the filename
read -r -d '' AWK_FM <<'AWK' || true
function fixdate(line,   v, q, a, n) {
    v = line; sub(/^date:[ \t]*/, "", v)
    q = ""; if (v ~ /^["']/) { q = substr(v, 1, 1); v = substr(v, 2, length(v) - 2) }
    if (v ~ /^[0-9][0-9][0-9][0-9]$/) v = v "-01-01"
    if (v ~ /^[0-9]+-[0-9]+-[0-9]+$/) {
        n = split(v, a, "-")
        v = sprintf("%04d-%02d-%02d", a[1], a[2], a[3])
    }
    return "date: " q v q
}
{ sub(/\r$/, ""); L[++n] = $0 }
# key of a top-level YAML line ("title: x" -> "title"), "" for continuation lines
function key(line) { return (line ~ /^[A-Za-z_][A-Za-z0-9_-]*:/) ? substr(line, 1, index(line, ":") - 1) : "" }
# read a front matter block starting at line i (a "---"); store it as block b
function readblock(i, b,   k, cur) {
    cnt[b] = 0
    for (i++; i <= n && L[i] != "---" && L[i] != "..."; i++) {
        k = key(L[i]); if (k != "") cur = k
        cnt[b]++; FL[b, cnt[b]] = L[i]; FK[b, cnt[b]] = cur
        if (k != "") has[b, k] = 1
    }
    return i + 1            # first line after the closing ---
}
END {
    if (n >= 1 && L[1] == "---") {
        start = readblock(1, 1); nblk = 1
        # A second front matter block right after the first (blank lines
        # allowed) is merged in; its keys win over the first block's.
        j = start; while (j <= n && L[j] ~ /^[ \t]*$/) j++
        if (j <= n && L[j] == "---") {
            m = j + 1; while (m <= n && L[m] ~ /^[ \t]*$/) m++
            if (m <= n && key(L[m]) != "") { start = readblock(j, 2); nblk = 2 }
        }
        print "---"
        for (b = 1; b <= nblk; b++)
            for (i = 1; i <= cnt[b]; i++) {
                k = FK[b, i]
                if (b == 1 && nblk == 2 && has[2, k]) continue
                line = FL[b, i]
                if (line ~ /^title:/) hastitle = 1
                if (line ~ /^linkTitle:/) haslink = 1
                if (line ~ /^date:/) line = fixdate(line)
                if (line ~ /^draft:[ \t]*true/) line = "draft: false"
                print line
            }
        if (!hastitle) printf "title: \"%s\"\n", deftitle
        if (linktitle != "" && !haslink) printf "linkTitle: \"%s\"\n", linktitle
        print "---"
        for (i = start; i <= n; i++) print L[i]
    } else {
        # No front matter: create one; title = first "# heading" or filename
        t = deftitle
        for (i = 1; i <= n; i++) if (L[i] ~ /^# /) { t = substr(L[i], 3); break }
        gsub(/"/, "\\\"", t)
        printf "---\ntitle: \"%s\"\n", t
        if (linktitle != "") printf "linkTitle: \"%s\"\n", linktitle
        printf "---\n\n"
        for (i = 1; i <= n; i++) print L[i]
    }
}
AWK

# Second pass: language specific changes to a note
#   - front matter gets sourcePath (where the note lives in My_Notes),
#     sourceFile (its file name without .md, used for old URLs),
#     sortKey for folder pages (folders are listed in folder-name order),
#     an alias for its old URL and, for a copy, fallbackLang
#   - left out: lines that only link to the other language
#     ("*🇳🇱 [Lees deze pagina in het Nederlands](x_nl.md)*")
#   - a copy of a note in the other language starts with a notice
read -r -d '' AWK_LANG <<'AWK' || true
NR == 1 && $0 == "---" { fm = 1; print; next }
fm && $0 == "---" {
    printf "sourcePath: \"%s\"\n", sp
    printf "sourceFile: \"%s\"\n", sf
    if (sortkey != "") printf "sortKey: \"%s\"\n", sortkey
    if (alias != "" && !hasalias) printf "aliases: [\"%s\"]\n", alias
    if (fallback != "") printf "fallbackLang: \"%s\"\n", fallback
    print; fm = 0
    if (notice != "") printf "\n> %s\n", notice
    next
}
fm && /^(sourcePath|sourceFile|sortKey):/ { next }
fm && /^aliases:/ {
    hasalias = 1
    if (alias != "") { sub(/\][ \t]*$/, ""); $0 = $0 ", \"" alias "\"]" }
    print; next
}
fm { print; next }
/^\*(🇬🇧|🇳🇱) \[[^]]*\]\([^)]*\)\*[ \t]*$/ { next }
{ print }
AWK

# URL of a content path (content-relative, .md): dir/_index.md -> /dir/
page_url() {
    local r="${1%.md}"
    case "$r" in _index) r="" ;; */_index) r="${r%/_index}" ;; esac
    r="/$r/"; r="${r//\/\//\/}"; printf '%s' "${r// /-}"
}

PLAN="$STAGE/plan.tsv"
./lang_plan.py "$NOTES" > "$PLAN"
n_pages=0
while IFS=$'\t' read -r rel lang dest fallback role; do
    [ "$fallback" = "-" ] && fallback=""
    src="$NOTES/$rel"
    dir="$(dirname "$dest")"
    if [ "$(basename "$dest")" = "_index.md" ]; then
        if [ "$dir" = "." ]; then deftitle="Home"; else deftitle="$(pretty "$(basename "$dir")")"; fi
    else
        deftitle="$(pretty "$(basename "${dest%.md}")")"
    fi
    # a folder README is listed under the folder name; a folder that holds one
    # note in two languages (recipes, quotes, ...) under that note's own title
    linktitle=""
    [ "$(basename "$dest")" = "_index.md" ] && [ "$dir" != "." ] && [ "$role" = "readme" ] && linktitle="$deftitle"

    # where the note lives in My_Notes, and its URL before the site had two languages
    srcdir="$(dirname "$rel")"; srcbase="$(basename "$rel")"
    case "${srcbase,,}" in
        readme.md) sp="/$srcdir"; old="$srcdir/_index.md" ;;
        *)         sp="/$srcdir/${srcbase%.*}"; old="$srcdir/${srcbase%.*}.md" ;;
    esac
    sp="${sp/#\/./}"; sp="${sp:-/}"; old="${old#./}"
    alias=""
    if [ -z "$fallback" ]; then
        o="$(page_url "$old")"; n="$(page_url "$dest")"
        [ "$lang" = "en" ] || n="/$lang$n"
        [ "$o" = "$n" ] || alias="$o"
    fi
    notice=""
    case "$lang:$fallback" in
        en:nl) notice="🇳🇱 *This page is only available in Dutch.*" ;;
        nl:en) notice="🇬🇧 *Deze pagina is alleen in het Engels beschikbaar.*" ;;
    esac

    sortkey=""
    [ "$(basename "$dest")" = "_index.md" ] && [ "$dir" != "." ] && sortkey="$(basename "$dir")" && sortkey="${sortkey,,}"
    out="$CONTENT/$lang/$dest"
    mkdir -p "$(dirname "$out")"
    awk -v deftitle="$deftitle" -v linktitle="$linktitle" "$AWK_FM" "$src" \
        | awk -v sp="$sp" -v sf="${srcbase%.*}" -v sortkey="$sortkey" -v alias="$alias" -v fallback="$fallback" -v notice="$notice" "$AWK_LANG" > "$out"
    n_pages=$((n_pages + 1))
done < "$PLAN"

# --- Folder pages, merging and lifting: done for each language half ----------
ALL_CONTENT="$CONTENT"
for LANG in en nl; do
CONTENT="$ALL_CONTENT/$LANG"
# Hugo does not put /nl/ in front of aliases, so the Dutch half does it itself
URLPREFIX=""; [ "$LANG" = "en" ] || URLPREFIX="/$LANG"
mkdir -p "$CONTENT"

# --- Section pages for folders without a README -------------------------------
# (Hugo only treats a folder as a browsable section when it has _index.md)
while IFS= read -r -d '' d; do
    [ -e "$d/_index.md" ] && continue
    # only folders that (somewhere below) contain markdown
    [ -n "$(find "$d" -name '*.md' -print -quit)" ] || continue
    k="$(basename "$d")"
    printf -- '---\ntitle: "%s"\nsortKey: "%s"\ngenerated: true\n---\n' "$(pretty "$k")" "${k,,}" > "$d/_index.md"
done < <(find "$CONTENT" -type d -print0)
[ -e "$CONTENT/_index.md" ] || printf -- '---\ntitle: "Home"\n---\n' > "$CONTENT/_index.md"

# --- Folders with exactly one note: show that note on the folder page -------
# Linux/benchmark/benchmark_writespeed.md  ->  shown at /Linux/benchmark/
#   * no README:   the note becomes the folder page
#   * with README: the README text comes first, the note follows below it
# The note's old URL keeps working (Hugo alias = redirect to the folder).
# (Both language halves have the same folders, so they are merged the same way.)
fm_get() {
    awk -v k="$2" 'NR == 1 { next } $0 == "---" { exit }
        index($0, k ":") == 1 { v = substr($0, length(k) + 2); sub(/^[ \t]+/, "", v); print v; exit }' "$1"
}
fm_set() {  # FILE KEY YAML-VALUE  (replace or add a front matter key)
    awk -v k="$2" -v v="$3" '
        NR == 1 { print; next }
        !done && $0 == "---" { if (!set) print k ": " v; print; done = 1; next }
        !done && index($0, k ":") == 1 { print k ": " v; set = 1; next }
        { print }' "$1" > "$1.tmp" && mv "$1.tmp" "$1"
}
fm_body() { awk 'NR == 1 { next } !d && $0 == "---" { d = 1; next } d' "$1"; }
fm_with() {  # FILE ALIAS LINKTITLE [SOURCEPATH [ALIASES]]: front matter of FILE + alias/collapsed/linkTitle
    awk -v alias="$2" -v lt="$3" -v extra="${4:-}" -v more="${5:-}" '
        NR == 1 { print; next }
        !done && $0 == "---" {
            if (!haslt) printf "linkTitle: \"%s\"\n", lt
            if (more != "") alias = alias "\", " more; sub(/"$/, "", alias)   # more = "a", "b" (from the merged note)
            if (old != "") { sub(/\][ \t]*$/, "", old); printf "aliases: %s, \"%s\"]\n", old, alias }
            else printf "aliases: [\"%s\"]\n", alias
            printf "collapsed: true\n"
            if (!hassp) { sp = alias; sub(/\/$/, "", sp); printf "sourcePath: \"%s\"\n", sp }
            if (extra != "") printf "sourcePaths: [\"%s\"]\n", extra   # the merged note
            print; done = 1; next
        }
        !done && /^linkTitle:/ { haslt = 1 }
        !done && /^sourcePath:/ { hassp = 1 }
        !done && /^aliases:/ { old = $0; sub(/^aliases:[ \t]*/, "", old); next }
        !done && /^generated:/ { next }
        !done { print }
    ' "$1"
}
n_collapsed=0
while IFS= read -r -d '' d; do
    [ "$d" = "$CONTENT" ] && continue
    [ -z "$(find "$d" -mindepth 2 -name '*.md' -print -quit)" ] || continue   # has subfolders
    mapfile -d '' notes < <(find "$d" -maxdepth 1 -type f -name '*.md' ! -name '_index.md' -print0)
    [ "${#notes[@]}" -eq 1 ] || continue
    note="${notes[0]}"; idx="$d/_index.md"
    rel="${note#"$CONTENT/"}"; alias="$URLPREFIX/${rel%.md}/"; alias="${alias// /-}"
    lt="$(pretty "$(basename "$d")")"
    if grep -q '^generated: true$' "$idx"; then
        { fm_with "$note" "$alias" "$lt"; fm_body "$note"; } > "$idx.new"
    else
        more="$(fm_get "$note" aliases | sed 's/^\[//; s/\][[:space:]]*$//')"   # the note's old URLs
        { fm_with "$idx" "$alias" "$lt" "$(fm_get "$note" sourcePath | tr -d '"')" "$more"; fm_body "$idx"; printf '\n\n---\n\n'; fm_body "$note"; } > "$idx.new"
    fi
    mv "$idx.new" "$idx"; rm "$note"
    k="$(basename "$d")"; fm_set "$idx" sortKey "\"${k,,}\""   # folder lists sort by folder name
    n_collapsed=$((n_collapsed + 1))
done < <(find "$CONTENT" -depth -type d -print0)
echo "[$LANG] Merged $n_collapsed single-note folders into their folder page"

# --- Folders that only contain one subfolder absorb it ------------------------
# Linux/backup/tape/*.md  ->  Linux/backup/*.md   (chains are flattened fully)
# Every moved page keeps working: its old URL redirects (alias), relative
# images/links resolve from its original folder (sourceDir), and other notes
# linking to it are still found (sourcePath). A parent folder with its own
# README text is left alone.
n_lifted=0
while IFS= read -r -d '' p; do
    [ -d "$p" ] && [ "$p" != "$CONTENT" ] || continue
    [ -z "$(find "$p" -maxdepth 1 -type f -name '*.md' ! -name '_index.md' -print -quit)" ] || continue
    mapfile -d '' subs < <(find "$p" -mindepth 1 -maxdepth 1 -type d -print0)
    [ "${#subs[@]}" -eq 1 ] && [ -f "${subs[0]}/_index.md" ] || continue
    [ -z "$(fm_body "$p/_index.md" | tr -d '[:space:]')" ] || continue
    c="${subs[0]}"
    while IFS= read -r -d '' f; do
        rel="${f#"$CONTENT/"}"
        [ -n "$(fm_get "$f" sourceDir)" ] || fm_set "$f" sourceDir "\"/$(dirname "$rel")/\""
        if [ -z "$(fm_get "$f" sourcePath)" ]; then
            case "$rel" in */_index.md) sp="/$(dirname "$rel")" ;; *) sp="/${rel%.md}" ;; esac
            fm_set "$f" sourcePath "\"$sp\""
        fi
        new="\"$URLPREFIX$(page_url "$rel")\""
        # the old site lifted translations too, under their own file name
        # (x_nl.md -> /parent/x_nl/, en.md -> /parent/en/): keep those URLs
        sf="$(fm_get "$f" sourceFile | tr -d '"')"; stem="$(basename "${rel%.md}")"
        if [ -n "$sf" ] && [ "${sf,,}" != "readme" ] && [ "$sf" != "$stem" ]; then
            nrel="${p#"$CONTENT/"}/${f#"$c/"}"
            o="/$(dirname "$nrel")/$sf/"; new="$new, \"${o// /-}\""
        fi
        cur="$(fm_get "$f" aliases)"
        if [ -z "$cur" ]; then fm_set "$f" aliases "[$new]"
        else fm_set "$f" aliases "${cur%]}, $new]"; fi
    done < <(find "$c" -name '*.md' -print0)
    fm_set "$c/_index.md" linkTitle "\"$(pretty "$(basename "$p")")\""
    k="$(basename "$p")"; fm_set "$c/_index.md" sortKey "\"${k,,}\""
    mv "$c/_index.md" "$p/_index.md"
    find "$c" -mindepth 1 -maxdepth 1 -exec mv -t "$p" {} +
    rmdir "$c"
    n_lifted=$((n_lifted + 1))
done < <(find "$CONTENT" -depth -type d -print0)
echo "[$LANG] Lifted $n_lifted single-subfolder folders into their parent"

# --- Site index page ---------------------------------------------------------
if [ -x ./gen_site_index.sh ]; then
    ./gen_site_index.sh "$CONTENT" "$LANG" >/dev/null
fi
done   # for LANG
CONTENT="$ALL_CONTENT"

# --- Redirects (aliases) must not clash between the two halves -------------
./fix_aliases.py "$CONTENT"

# --- Topic and genre pages (from taxonomy.toml in the notes) ---------------
./taxonomy_pages.py "$NOTES" "$CONTENT"

# --- Sync staging -> real folders (only changed files are touched) ------------
mkdir -p "$FINAL_CONTENT" "$FINAL_STATIC"
# Smaller WebP copies of large photos (served by render-image.html)
python3 ./optimize_images.py "$STATIC" "$FINAL_STATIC"

rsync -a --delete --checksum "$CONTENT/" "$FINAL_CONTENT/"
rsync -a --delete --checksum "$STATIC/" "$FINAL_STATIC/"

echo "Published $n_pages notes to $FINAL_CONTENT/ and $n_assets files to $FINAL_STATIC/"
