'use strict';

const els = {
  host: document.getElementById('host'),
  port: document.getElementById('port'),
  type: document.getElementById('type'),
  user: document.getElementById('user'),
  pass: document.getElementById('pass'),
  dot: document.getElementById('dot'),
  statusText: document.getElementById('statusText'),
  connectBtn: document.getElementById('connectBtn'),
  disconnectBtn: document.getElementById('disconnectBtn'),
  checkIpBtn: document.getElementById('checkIpBtn'),
  ipLine: document.getElementById('ipLine'),
};

function paint(vpn) {
  els.host.value = vpn.host || '';
  els.port.value = vpn.port || '';
  els.type.value = vpn.type || 'socks5';
  els.user.value = vpn.username || '';
  els.pass.value = vpn.password || '';
  const on = !!vpn.enabled && !!vpn.host && !!vpn.port;
  els.dot.classList.toggle('on', on);
  els.statusText.textContent = on
    ? `Включён · ${vpn.type}://${vpn.host}:${vpn.port}`
    : 'Выключен';
  els.connectBtn.textContent = on ? 'Обновить' : 'Включить';
}

function collect() {
  return {
    type: els.type.value,
    host: els.host.value.trim(),
    port: els.port.value.trim(),
    username: els.user.value,
    password: els.pass.value,
  };
}

async function refresh() {
  const vpn = await window.schaiVpn.get();
  paint(vpn);
}

els.connectBtn.addEventListener('click', async () => {
  const patch = { ...collect(), enabled: true };
  if (!patch.host || !patch.port) {
    els.ipLine.textContent = 'Укажите хост и порт прокси.';
    return;
  }
  const res = await window.schaiVpn.set(patch);
  paint(res.vpn || patch);
  els.ipLine.textContent = res.ok ? 'Прокси применён ко всем вкладкам.' : res.error || 'Ошибка';
});

els.disconnectBtn.addEventListener('click', async () => {
  const res = await window.schaiVpn.set({ ...collect(), enabled: false });
  paint(res.vpn || { ...collect(), enabled: false });
  els.ipLine.textContent = 'VPN выключен, трафик напрямую.';
});

els.checkIpBtn.addEventListener('click', async () => {
  els.ipLine.textContent = 'Проверяю IP…';
  const res = await window.schaiVpn.checkIp();
  els.ipLine.textContent = res.ok ? `Ваш IP: ${res.ip}` : res.error || 'Не удалось проверить IP';
});

document.getElementById('closeBtn')?.addEventListener('click', () => {
  window.close();
});

void refresh();
