'use strict';

/**
 * Safe markdown → DOM for agent chat.
 * Model HTML/script is never interpreted. Links open as browser tabs.
 */

function isHttpUrl(value) {
  try {
    const protocol = new URL(String(value || '')).protocol;
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

function isHttpsUrl(value) {
  try {
    return new URL(String(value || '')).protocol === 'https:';
  } catch {
    return false;
  }
}

function openSafeUrl(url) {
  if (!isHttpUrl(url)) return;
  if (window.schaiSystem?.openInBrowser) void window.schaiSystem.openInBrowser({ url });
  else if (window.schai?.createTab) void window.schai.createTab(url);
}

function stripTrailingPunct(url) {
  const clean = String(url || '').replace(/[.,;:!?)]+$/, '');
  return { url: clean, trail: String(url || '').slice(clean.length) };
}

function appendHttpLink(parent, url, linkText) {
  const a = document.createElement('a');
  a.href = url;
  a.textContent = linkText || url;
  a.className = 'msg-link';
  a.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openSafeUrl(url);
  });
  parent.appendChild(a);
}

function appendMediaIfAny(parent, url) {
  const lower = url.toLowerCase();
  const isVideo =
    /\.(mp4|webm|mov)(\?|$)/i.test(lower) || /skills-videos|skills-vid/i.test(lower);
  const isImage =
    !isVideo &&
    (/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(lower) ||
      /article-images|skills-ima/i.test(lower));
  if (isVideo) {
    const video = document.createElement('video');
    video.src = url;
    video.controls = true;
    video.playsInline = true;
    video.className = 'msg-media';
    parent.appendChild(video);
    return true;
  }
  if (isImage) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Сгенерировано';
    img.className = 'msg-media';
    img.loading = 'lazy';
    parent.appendChild(img);
    return true;
  }
  return false;
}

function renderInline(parent, text) {
  const raw = String(text || '');
  const re =
    /(`+)([^`]+?)\1|\*\*(.+?)\*\*|(?<!\*)\*(?!\*)([^*\n]+?)\*(?!\*)|\[([^\]]+)\]\((https:\/\/[^)\s]+)\)|(https?:\/\/[^\s<>"']+)/g;
  let last = 0;
  let match;
  while ((match = re.exec(raw))) {
    if (match.index > last) {
      parent.appendChild(document.createTextNode(raw.slice(last, match.index)));
    }
    if (match[2] != null) {
      const code = document.createElement('code');
      code.textContent = match[2];
      parent.appendChild(code);
    } else if (match[3] != null) {
      const strong = document.createElement('strong');
      renderInline(strong, match[3]);
      parent.appendChild(strong);
    } else if (match[4] != null) {
      const em = document.createElement('em');
      renderInline(em, match[4]);
      parent.appendChild(em);
    } else if (match[5] != null && match[6]) {
      if (isHttpsUrl(match[6])) {
        appendMediaIfAny(parent, match[6]);
        appendHttpLink(parent, match[6], match[5]);
      } else {
        parent.appendChild(document.createTextNode(match[0]));
      }
    } else if (match[7]) {
      const { url, trail } = stripTrailingPunct(match[7]);
      if (isHttpUrl(url)) {
        appendMediaIfAny(parent, url);
        appendHttpLink(parent, url);
        if (trail) parent.appendChild(document.createTextNode(trail));
      } else {
        parent.appendChild(document.createTextNode(match[0]));
      }
    }
    last = match.index + match[0].length;
  }
  if (last < raw.length) parent.appendChild(document.createTextNode(raw.slice(last)));
}

function splitFences(text, streaming) {
  const parts = [];
  const src = String(text || '');
  const re = /```([^\n`]*)\n?([\s\S]*?)```/g;
  let last = 0;
  let match;
  while ((match = re.exec(src))) {
    if (match.index > last) parts.push({ type: 'text', text: src.slice(last, match.index) });
    parts.push({
      type: 'code',
      lang: String(match[1] || '').trim(),
      code: match[2].replace(/\n$/, ''),
    });
    last = match.index + match[0].length;
  }
  const rest = src.slice(last);
  const open = /^```([^\n`]*)\n?([\s\S]*)$/.exec(rest);
  if (streaming && open) {
    parts.push({
      type: 'code',
      lang: String(open[1] || '').trim(),
      code: open[2],
      pending: true,
    });
  } else if (rest) {
    parts.push({ type: 'text', text: rest });
  }
  return parts;
}

function appendCode(parent, lang, code) {
  const pre = document.createElement('pre');
  const el = document.createElement('code');
  if (lang) el.setAttribute('data-lang', lang);
  el.textContent = code;
  pre.appendChild(el);
  parent.appendChild(pre);
}

function flushParagraph(parent, lines) {
  if (!lines.length) return;
  const p = document.createElement('p');
  renderInline(p, lines.join('\n'));
  parent.appendChild(p);
  lines.length = 0;
}

// Таблицы GFM (17.10.2026): ответы ИИ и Делегата с «| a | b |» раньше показывались строками с чёрточками.
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitTableRow(line) {
  let row = String(line || '').trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let k = 0; k < row.length; k += 1) {
    const ch = row[k];
    if (ch === '\\' && row[k + 1] === '|') {
      cur += '|';
      k += 1;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function isTableStart(lines, i) {
  const head = lines[i];
  const sep = lines[i + 1];
  if (!head || sep == null || !head.includes('|') || !TABLE_SEP.test(sep) || !sep.includes('-')) return false;
  // Строка разделителя без «|» допустима только для таблицы из одной колонки с «|» в шапке.
  return splitTableRow(head).length >= 1 && (sep.includes('|') || splitTableRow(head).length === 1);
}

function appendTable(parent, lines, start) {
  const header = splitTableRow(lines[start]);
  const aligns = splitTableRow(lines[start + 1]).map((c) => {
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    return left && right ? 'center' : right ? 'right' : left ? 'left' : '';
  });
  const wrap = document.createElement('div');
  wrap.className = 'md-table-wrap';
  const table = document.createElement('table');
  table.className = 'md-table';
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  header.forEach((cell, c) => {
    const th = document.createElement('th');
    if (aligns[c]) th.style.textAlign = aligns[c];
    renderInline(th, cell);
    htr.appendChild(th);
  });
  thead.appendChild(htr);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  let i = start + 2;
  while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
    const cells = splitTableRow(lines[i]);
    const tr = document.createElement('tr');
    for (let c = 0; c < Math.max(header.length, 1); c += 1) {
      const td = document.createElement('td');
      if (aligns[c]) td.style.textAlign = aligns[c];
      // Лишние ячейки (больше, чем в шапке) склеиваем в последнюю, чтобы не терять текст.
      const value = c === header.length - 1 && cells.length > header.length ? cells.slice(c).join(' | ') : cells[c] || '';
      renderInline(td, value);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
    i += 1;
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  parent.appendChild(wrap);
  return i;
}

function renderBlocks(parent, text) {
  const lines = String(text || '').split('\n');
  let i = 0;
  const para = [];
  while (i < lines.length) {
    const line = lines[i];
    if (isTableStart(lines, i)) {
      flushParagraph(parent, para);
      i = appendTable(parent, lines, i);
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line) && !para.length) {
      parent.appendChild(document.createElement('hr'));
      i += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    const ul = /^\s*[-*+]\s+(.+)$/.exec(line);
    const ol = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph(parent, para);
      const node = document.createElement(`h${Math.min(heading[1].length, 4)}`);
      renderInline(node, heading[2]);
      parent.appendChild(node);
      i += 1;
      continue;
    }
    if (quote) {
      flushParagraph(parent, para);
      const block = document.createElement('blockquote');
      const quoted = [];
      while (i < lines.length) {
        const next = /^>\s?(.*)$/.exec(lines[i]);
        if (!next) break;
        quoted.push(next[1]);
        i += 1;
      }
      renderBlocks(block, quoted.join('\n'));
      parent.appendChild(block);
      continue;
    }
    if (ul || ol) {
      flushParagraph(parent, para);
      const ordered = !!ol;
      const list = document.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const item = ordered
          ? /^\s*\d+\.\s+(.+)$/.exec(lines[i])
          : /^\s*[-*+]\s+(.+)$/.exec(lines[i]);
        if (!item) break;
        const li = document.createElement('li');
        renderInline(li, item[1]);
        list.appendChild(li);
        i += 1;
      }
      parent.appendChild(list);
      continue;
    }
    if (!String(line).trim()) {
      flushParagraph(parent, para);
      i += 1;
      continue;
    }
    para.push(line);
    i += 1;
  }
  flushParagraph(parent, para);
}

function render(el, text, { streaming = false } = {}) {
  if (!el) return;
  el.textContent = '';
  el.classList.add('md', 'msg-md');
  const raw = String(text || '');
  if (!raw) return;
  for (const part of splitFences(raw, streaming)) {
    if (part.type === 'code') appendCode(el, part.lang, part.code);
    else renderBlocks(el, part.text);
  }
}

function usageFooter(usage, model) {
  if (!usage) return 'токены: —';
  const name = model?.label || 'Schai GPT';
  const price = model?.priceLabel || '';
  const classic = !model || model.id === 'schai-gpt';
  if (!usage.authed && (!usage.mode || usage.mode === 'unknown')) {
    return usage.label || 'Токены: войдите на schai.ru';
  }
  if (usage.mode === 'unlimited') {
    return classic ? `${name}: безлимит` : price ? `${name}: ${price}` : name;
  }
  if (usage.mode === 'empty') {
    return `${name}: токены закончились — пополните на schai.ru`;
  }
  const head = price ? `${name}: ${price}` : name;
  const rem = usage.remaining;
  if (rem != null && Number.isFinite(Number(rem))) {
    const n = Number(rem).toLocaleString('ru-RU');
    const until = String(usage.label || '').match(/до\s+(\S+)/)?.[1];
    if (usage.mode === 'paid') {
      return until ? `${head} · ${n} ток. до ${until}` : `${head} · ${n} ток.`;
    }
    return `${head} · осталось ${n} ток.`;
  }
  const rest = String(usage.label || '')
    .replace(/^Schai GPT:\s*/i, '')
    .replace(/^Токены:\s*/i, '');
  return rest && rest !== usage.label ? `${name}: ${rest}` : head;
}

window.SchaiMarkdown = { render, usageFooter, openSafeUrl };
