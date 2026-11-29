'use strict';

(function () {
  const state = {
    items: [],
    open: false,
  };

  function parseMentions(text) {
    const out = [];
    const re = /@([\w./\\:-]+)/g;
    let m;
    while ((m = re.exec(String(text || ''))) ) {
      const token = m[1];
      if (/^git$/i.test(token)) out.push({ type: 'git', path: 'git' });
      else if (/^web:/i.test(token)) out.push({ type: 'web', url: token.slice(4) });
      else if (/^search:/i.test(token)) out.push({ type: 'search', query: token.slice(7) });
      else if (/[\\/]/.test(token) || /\.\w+$/.test(token)) out.push({ type: 'file', path: token });
      else out.push({ type: 'search', query: token });
    }
    return out;
  }

  async function enrichComposerPrompt(raw) {
    const mentions = parseMentions(raw);
    if (!mentions.length) return { text: raw, mentions };
    const resolved = await window.schaiSystem.contextResolve(mentions);
    const chunks = resolved.map((item, i) => {
      if (item?.content != null) {
        return `[@"${mentions[i].path}"]\n${String(item.content).slice(0, 6000)}`;
      }
      if (item?.hits) {
        return `[@search ${mentions[i].query || ''}]\n${(item.hits || [])
          .slice(0, 8)
          .map((h) => `${h.relative}: ${h.snippet || ''}`)
          .join('\n')}`;
      }
      if (item?.files) {
        return `[@git]\nbranch ${item.branch}\n${(item.files || [])
          .map((f) => `${f.code} ${f.path}`)
          .join('\n')}`;
      }
      if (item?.items) {
        return `[@folder ${item.path}]\n${(item.items || [])
          .map((x) => `${x.type} ${x.name}`)
          .join('\n')}`;
      }
      return `[@${mentions[i].type}] ${JSON.stringify(item).slice(0, 1500)}`;
    });
    return {
      text: `${raw}\n\n---\nКонтекст @:\n${chunks.join('\n\n')}`,
      mentions,
    };
  }

  function showPicker(anchorInput) {
    let popup = document.getElementById('mentionPopup');
    if (!popup) {
      popup = document.createElement('div');
      popup.id = 'mentionPopup';
      popup.className = 'mention-popup';
      document.body.appendChild(popup);
    }
    const suggestions = [
      { label: '@git', insert: '@git ' },
      { label: '@search:query', insert: '@search:' },
      { label: '@web:https://', insert: '@web:https://' },
      { label: '@file path', insert: '@' },
    ];
    popup.innerHTML = '';
    for (const s of suggestions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = s.label;
      btn.addEventListener('click', () => {
        const start = anchorInput.selectionStart || anchorInput.value.length;
        const before = anchorInput.value.slice(0, start);
        const after = anchorInput.value.slice(start);
        const at = before.lastIndexOf('@');
        const head = at >= 0 ? before.slice(0, at) : before;
        anchorInput.value = head + s.insert + after;
        popup.hidden = true;
        anchorInput.focus();
      });
      popup.appendChild(btn);
    }
    const rect = anchorInput.getBoundingClientRect();
    popup.style.left = `${Math.max(8, rect.left)}px`;
    popup.style.top = `${Math.max(8, rect.top - 8)}px`;
    popup.hidden = false;
    state.open = true;
  }

  function bindInput(input) {
    if (!input) return;
    input.addEventListener('keydown', (e) => {
      if (e.key === '@') {
        setTimeout(() => showPicker(input), 0);
      } else if (e.key === 'Escape') {
        const popup = document.getElementById('mentionPopup');
        if (popup) popup.hidden = true;
      }
    });
  }

  window.SchaiMentions = {
    parseMentions,
    enrichComposerPrompt,
    bindInput,
  };
})();
