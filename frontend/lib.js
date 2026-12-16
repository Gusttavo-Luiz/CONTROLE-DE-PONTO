// Utilitários: sessão, chamadas à API, relógio do servidor e criação de elementos.

// ---------- Sessão ----------
const KEY = 'ponto.token';
export const session = {
  token: localStorage.getItem(KEY),
  user: null,
  set(token, user) { this.token = token; this.user = user; localStorage.setItem(KEY, token); },
  clear() { this.token = null; this.user = null; localStorage.removeItem(KEY); },
};

// ---------- API ----------
export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
let onExpired = () => {};
export const setExpiredHandler = (fn) => { onExpired = fn; };

async function request(method, path, body) {
  const token = session.token;
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Sem conexão com o servidor.', 0);
  }
  if (res.ok) return res;
  const data = await res.json().catch(() => ({}));
  // Só derruba a sessão se o token recusado ainda for o atual.
  if (res.status === 401 && token && token === session.token) onExpired();
  throw new ApiError(data.error || 'Erro inesperado. Tente novamente.', res.status);
}
export const get = async (path) => (await request('GET', path)).json();
export const post = async (path, body = {}) => (await request('POST', path, body)).json();

export const put = async (path, body) => (await request('PUT', path, body)).json();
export const del = async (path) => (await request('DELETE', path)).json();
export const patch = async (path, body) => (await request('PATCH', path, body)).json();

// O nome do arquivo vem do servidor (Content-Disposition).
export async function download(path) {
  const res = await request('GET', path);
  const filename = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'espelho-ponto';
  const blob = await res.blob();
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- Relógio do servidor ----------
// Avança com performance.now(), então mudar a hora do aparelho não altera o que aparece na tela.
export const config = { company: '', timezone: 'America/Sao_Paulo' };
let base = null;
export function syncClock(iso) { base = { server: Date.parse(iso), mark: performance.now() }; }
export const serverNow = () => new Date(base ? base.server + (performance.now() - base.mark) : Date.now());

// ---------- Datas ----------
const fmt = (date, options, locale = 'pt-BR') =>
  new Intl.DateTimeFormat(locale, { timeZone: config.timezone, ...options }).format(date);

export const clockTime = (d) => fmt(d, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export const longDate = (d) => fmt(d, { weekday: 'long', day: 'numeric', month: 'long' });
export const dateTime = (iso) => fmt(new Date(iso), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const today = () => fmt(serverNow(), { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA'); // AAAA-MM-DD

const noonUtc = (ymd) => new Date(`${ymd}T12:00:00Z`);
export const dateBR = (ymd) => ymd.split('-').reverse().join('/');
export const weekday = (ymd) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'short' }).format(noonUtc(ymd)).replace('.', '');
export function addDays(ymd, n) {
  const d = noonUtc(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function monthRange(offset = 0) {
  const t = today();
  const first = `${t.slice(0, 8)}01`;
  if (offset === 0) return { from: first, to: t };
  const to = addDays(first, -1);
  return { from: `${to.slice(0, 8)}01`, to };
}
export const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export const signed = (min) => (min > 0 ? `+${hhmm(min)}` : min < 0 ? `−${hhmm(-min)}` : '00:00');

// ---------- DOM ----------
// Texto sempre entra como nó de texto (nunca innerHTML), então dados do usuário não viram HTML.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

// No celular o CSS transforma a tabela em blocos, e aí o navegador deixa de anunciá-la como tabela.
// Os papéis explícitos mantêm linhas e cabeçalhos para leitores de tela.
export function table(caption, columns, rows) {
  const t = h('table', { class: 'stack' },
    h('caption', { class: 'sr' }, caption),
    h('thead', {}, h('tr', {}, columns.map((c) => h('th', { scope: 'col' }, c)))),
    h('tbody', {}, rows));
  const roles = { table: 'table', 'thead, tbody': 'rowgroup', tr: 'row', 'thead th': 'columnheader', 'tbody th': 'rowheader', td: 'cell' };
  for (const [selector, role] of Object.entries(roles)) {
    for (const el of selector === 'table' ? [t] : t.querySelectorAll(selector)) el.setAttribute('role', role);
  }
  // Região focável: permite rolar a tabela pelo teclado quando ela não cabe na tela.
  return h('div', { class: 'table-wrap', role: 'region', 'aria-label': caption, tabindex: '0' }, t);
}

// Logo: um "C" que é também um relógio, com o ponto no vão. O traço usa a cor do texto em volta
// e o ponto usa --logo-dot. Os arquivos para uso fora do app estão em /icons.
export function logoMark(className = 'mark') {
  const svg = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const line = { fill: 'none', stroke: 'currentColor' };
  const mark = svg('svg', { viewBox: '0 0 64 64', class: className, 'aria-hidden': 'true' });
  mark.append(
    svg('path', { d: 'M53.9 30.1A22 22 0 1 1 33.9 10.1', 'stroke-width': 8, ...line }),
    svg('path', { d: 'M32 21v11l8 6', 'stroke-width': 5, ...line }),
    svg('circle', { cx: 47.6, cy: 16.4, r: 6.5, class: 'mark-dot' }),
  );
  return mark;
}

let toastTimer;
export function toast(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = isError ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 5000);
}

// Desabilita o botão enquanto a ação roda (evita clique duplo) e mostra o erro, se houver.
export async function busy(button, fn, onError = (e) => toast(e.message, true)) {
  if (button.disabled) return;
  button.disabled = true;
  try { await fn(); } catch (e) {
    if (!(e instanceof ApiError)) console.error(e);
    onError(e);
  } finally { button.disabled = false; }
}

// Abre um <dialog> e o remove da página ao fechar.
export function openDialog(className, ...children) {
  const d = h('dialog', { class: className }, ...children);
  d.addEventListener('close', () => d.remove());
  const title = d.querySelector('h2');
  if (title) { title.id = 'dialog-title'; d.setAttribute('aria-labelledby', title.id); }
  document.body.append(d);
  d.showModal();
  return d;
}
