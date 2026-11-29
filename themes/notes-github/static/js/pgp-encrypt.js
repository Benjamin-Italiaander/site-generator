// pgp-encrypt.js — encrypt a message (and files) to my public key, in your
// own browser, with OpenPGP.js. Nothing is sent anywhere: you copy the result
// and send it yourself.
//
// A note switches it on with `pgp_encrypt: true` in its front matter and marks
// the place with
//   <div class="pgp-encrypt" data-key="/contact/key.asc"
//        data-fingerprint="0DE0 7C49 ..."></div>
// The key is checked against data-fingerprint before anything is encrypted.
// data-email="..." is optional: with it there is an "Open email" button.
// The email address inside the key's user ID is never shown.
(() => {
  const nl = document.documentElement.lang === 'nl';
  const T = nl ? {
    loading: 'Sleutel laden…', ready: 'Klaar: sleutel geladen en gecontroleerd.',
    badfp: 'De geladen sleutel heeft NIET de verwachte vingerafdruk. Versleutel niets en neem contact op via een ander kanaal.',
    loadfail: 'De sleutel kon niet worden geladen.',
    message: 'Je bericht', placeholder: 'Typ hier je bericht. Het verlaat je computer pas versleuteld, als jij het zelf verstuurt.',
    files: 'Bestanden (optioneel)', filesHint: 'Elk bestand wordt apart versleuteld tot een .gpg-bestand dat je als bijlage meestuurt.',
    encrypt: 'Versleutelen', copy: 'Kopiëren', download: 'Download .asc', mail: 'E-mail openen', clear: 'Wissen',
    output: 'Versleuteld bericht', working: 'Bezig met versleutelen…',
    done: 'Versleuteld. Kopieer de tekst hieronder en stuur hem naar mij', copied: 'Gekopieerd naar het klembord.',
    nocopy: 'Kopiëren lukte niet; selecteer de tekst en kopieer hem zelf.', empty: 'Typ eerst een bericht of kies een bestand.',
    fileDone: 'versleuteld, download:', subject: 'Versleuteld bericht voor Benjamin', chars: 'tekens',
    keyinfo: 'Sleutel', fp: 'Vingerafdruk',
  } : {
    loading: 'Loading key…', ready: 'Ready: key loaded and checked.',
    badfp: 'The loaded key does NOT have the expected fingerprint. Do not encrypt anything; contact me another way.',
    loadfail: 'The key could not be loaded.',
    message: 'Your message', placeholder: 'Type your message here. It only leaves your computer encrypted, when you send it yourself.',
    files: 'Files (optional)', filesHint: 'Each file is encrypted separately into a .gpg file that you send along with your message.',
    encrypt: 'Encrypt', copy: 'Copy', download: 'Download .asc', mail: 'Open email', clear: 'Clear',
    output: 'Encrypted message', working: 'Encrypting…',
    done: 'Encrypted. Copy the text below and send it to me', copied: 'Copied to the clipboard.',
    nocopy: 'Copying did not work; select the text and copy it yourself.', empty: 'Type a message or choose a file first.',
    fileDone: 'encrypted, download:', subject: 'Encrypted message for Benjamin', chars: 'characters',
    keyinfo: 'Key', fp: 'Fingerprint',
  };

  const norm = (fp) => (fp || '').replace(/\s+/g, '').toUpperCase();
  const group = (fp) => norm(fp).replace(/(.{4})/g, '$1 ').trim();
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v);
    }
    for (const c of kids) e.append(c);
    return e;
  };

  function setup(root) {
    const keyUrl = root.dataset.key;
    const expected = norm(root.dataset.fingerprint);
    const email = root.dataset.email || '';

    const status = el('p', { class: 'nb-pgp-status', role: 'status', text: T.loading });
    const keyline = el('p', { class: 'nb-pgp-key text-small' });
    const msg = el('textarea', { class: 'form-control nb-pgp-text', rows: '8', placeholder: T.placeholder, 'aria-label': T.message, disabled: '' });
    const count = el('span', { class: 'text-small text-gray', text: `0 ${T.chars}` });
    const files = el('input', { type: 'file', multiple: '', class: 'nb-pgp-files', disabled: '' });
    const encryptBtn = el('button', { type: 'button', class: 'btn btn-primary', disabled: '', text: T.encrypt });
    const clearBtn = el('button', { type: 'button', class: 'btn', text: T.clear });
    const out = el('textarea', { class: 'form-control nb-pgp-out', rows: '8', readonly: '', 'aria-label': T.output });
    const copyBtn = el('button', { type: 'button', class: 'btn', disabled: '', text: T.copy });
    const dlBtn = el('button', { type: 'button', class: 'btn', disabled: '', text: T.download });
    const mailBtn = el('a', { class: 'btn', href: '#', 'aria-disabled': 'true', text: T.mail });
    if (!email) mailBtn.hidden = true;
    const fileOut = el('ul', { class: 'nb-pgp-filelist' });

    root.replaceChildren(
      status, keyline,
      el('label', { class: 'd-block text-bold mt-2', text: T.message }), msg,
      el('div', { class: 'd-flex flex-justify-between mt-1' }, el('span', {}, ''), count),
      el('label', { class: 'd-block text-bold mt-3', text: T.files }), files,
      el('p', { class: 'text-small text-gray mt-1', text: T.filesHint }),
      el('div', { class: 'nb-pgp-buttons mt-2' }, encryptBtn, clearBtn),
      el('label', { class: 'd-block text-bold mt-3', text: T.output }), out,
      el('div', { class: 'nb-pgp-buttons mt-2' }, copyBtn, dlBtn, mailBtn),
      fileOut,
    );

    const say = (text, cls = '') => { status.textContent = text; status.className = 'nb-pgp-status ' + cls; };
    let key = null;

    msg.addEventListener('input', () => { count.textContent = `${msg.value.length} ${T.chars}`; });

    (async () => {
      try {
        const armored = await (await fetch(keyUrl, { cache: 'no-cache' })).text();
        const k = await openpgp.readKey({ armoredKey: armored });
        const fp = norm(k.getFingerprint());
        // only the name: the email address in the user ID is left out
        const uid = ((k.users[0] && k.users[0].userID && k.users[0].userID.userID) || '').replace(/\s*<[^>]*>\s*/g, '').trim();
        keyline.replaceChildren(
          el('span', { text: `${T.keyinfo}: ${uid}` }), el('br'),
          el('span', { text: `${T.fp}: ` }), el('code', { text: group(fp) }));
        if (expected && fp !== expected) { say(T.badfp, 'nb-pgp-bad'); return; }
        await k.getEncryptionKey();          // throws when the key cannot encrypt (expired, revoked)
        key = k;
        msg.removeAttribute('disabled'); files.removeAttribute('disabled'); encryptBtn.removeAttribute('disabled');
        say(T.ready, 'nb-pgp-ok');
      } catch (e) {
        say(`${T.loadfail} (${e.message || e})`, 'nb-pgp-bad');
      }
    })();

    function download(name, data, type) {
      const url = URL.createObjectURL(new Blob([data], { type }));
      const a = el('a', { href: url, download: name, text: name });
      return a;
    }

    encryptBtn.addEventListener('click', async () => {
      if (!key) return;
      const text = msg.value;
      const chosen = [...files.files];
      if (!text.trim() && !chosen.length) { say(T.empty, 'nb-pgp-bad'); return; }
      say(T.working);
      encryptBtn.setAttribute('disabled', '');
      try {
        if (text.trim()) {
          out.value = await openpgp.encrypt({ message: await openpgp.createMessage({ text }), encryptionKeys: key });
          copyBtn.removeAttribute('disabled'); dlBtn.removeAttribute('disabled');
          mailBtn.setAttribute('aria-disabled', 'false');
          mailBtn.href = `mailto:${email}?subject=${encodeURIComponent(T.subject)}`;
        }
        fileOut.replaceChildren();
        for (const f of chosen) {
          const data = new Uint8Array(await f.arrayBuffer());
          const enc = await openpgp.encrypt({
            message: await openpgp.createMessage({ binary: data, filename: f.name }),
            encryptionKeys: key, format: 'binary',
          });
          fileOut.append(el('li', {}, `${f.name} ${T.fileDone} `, download(f.name + '.gpg', enc, 'application/pgp-encrypted')));
        }
        say(email ? `${T.done} (${email}).` : `${T.done}.`, 'nb-pgp-ok');
      } catch (e) {
        say(`${e.message || e}`, 'nb-pgp-bad');
      } finally {
        encryptBtn.removeAttribute('disabled');
      }
    });

    copyBtn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(out.value); say(T.copied, 'nb-pgp-ok'); }
      catch { out.select(); say(T.nocopy, 'nb-pgp-bad'); }
    });
    dlBtn.addEventListener('click', () => { download('message.asc', out.value, 'application/pgp-encrypted').click(); });
    mailBtn.addEventListener('click', (e) => { if (mailBtn.getAttribute('aria-disabled') === 'true') e.preventDefault(); });
    clearBtn.addEventListener('click', () => {
      msg.value = ''; out.value = ''; files.value = ''; fileOut.replaceChildren();
      count.textContent = `0 ${T.chars}`;
      copyBtn.setAttribute('disabled', ''); dlBtn.setAttribute('disabled', '');
      mailBtn.setAttribute('aria-disabled', 'true'); mailBtn.href = '#';
      if (key) say(T.ready, 'nb-pgp-ok');
    });
  }

  document.querySelectorAll('.pgp-encrypt').forEach(setup);
})();
