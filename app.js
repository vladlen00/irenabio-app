// irenabio-app: чекаут + возврат после оплаты (экран пароля) + заглушка доступа.
// WayForPay (основная кнопка): create-checkout -> {ok:true, invoiceUrl} -> редирект на оплату.
//   person создаётся внутри create-checkout, отдельный register-person не нужен.
// Lava (ссылка "другой способ"): пока заглушка register-person -> экран "аккаунт создан".
// Возврат с оплаты (?paid=1&order=): resolve-paid-order -> пароль -> signUp/signIn ->
//   attach-web-identity -> verify-access-web (с ретраями) -> "Доступ открыт".
// Чекаут на чистом fetch; supabase-js (CDN) только для auth-экранов (пароль+гейт).

// Метка сборки. Печатается в консоль при загрузке, чтобы можно было убедиться,
// что браузер взял свежий app.js, а не кэш. Поднимать вместе с ?v= в index.html.
const APP_BUILD = "2026-11-03 третий путь sb-ru, сборка #14";
try {
  console.info("app.js build:", APP_BUILD);
  document.documentElement.setAttribute("data-build", APP_BUILD);
} catch (e) {}

const SUPABASE_URL = "https://kjzxrpwqyyjcykwbqskn.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_pOloEHMZ5QjMhnbfhygqmA_CQPSP1hU";
const CREATE_CHECKOUT_URL = SUPABASE_URL + "/functions/v1/create-checkout";
const CREATE_LAVA_INVOICE_URL = SUPABASE_URL + "/functions/v1/create-lava-invoice";
const CREATE_TRIBUTE_ORDER_URL = SUPABASE_URL + "/functions/v1/create-tribute-order";   // Tribute (11.10.2026)
const RESOLVE_ORDER_URL = SUPABASE_URL + "/functions/v1/resolve-paid-order";
const RESET_PASSWORD_URL = SUPABASE_URL + "/functions/v1/reset-password";   // ссылка на пароль по почте (02.12.2026)
const CLAIM_ACCOUNT_URL = SUPABASE_URL + "/functions/v1/claim-account";     // ПЕРВЫЙ пароль по номеру заказа (нет auth-аккаунта)
const ATTACH_IDENTITY_URL = SUPABASE_URL + "/functions/v1/attach-web-identity";
const VERIFY_ACCESS_URL = SUPABASE_URL + "/functions/v1/verify-access-web";
const GET_HOME_URL = SUPABASE_URL + "/functions/v1/get-home";
const GET_DAY_URL = SUPABASE_URL + "/functions/v1/get-day";
const GET_PUBLIC_URL = SUPABASE_URL + "/functions/v1/get-public";   // витрина: без авторизации
const GET_FILE_URL = SUPABASE_URL + "/functions/v1/get-file";
const PROMISED_OFFER_URL = SUPABASE_URL + "/functions/v1/promised-offer";   // ссылка письма ?offer= (03.12.2026)       // файлы справочников: ссылка на час после проверки подписки
const MARK_DAY_DONE_URL = SUPABASE_URL + "/functions/v1/mark-day-done";
const SET_CURRENT_SPRINT_URL = SUPABASE_URL + "/functions/v1/set-current-sprint";   // ЯВНЫЙ выбор спринта
const PROJECT_REF = "kjzxrpwqyyjcykwbqskn";
// Таймаут одной сетевой попытки. Объявлен здесь (а не в блоке sbFetch ниже), потому что
// его использует sbAuthFetch, который создаётся раньше по файлу.
// 8с: p95 сервера 185 мс (замер 25.07), запас сорокакратный. Весь цикл из 3 попыток
// с паузами 1с+2с укладывается в ~27с вместо 48с.
const SB_TIMEOUT_MS = 8000;

// ===================== МАРШРУТ ДО БЭКЕНДА =====================
// Зачем: у части подписчиц (РФ, РБ) прямой путь к supabase.co ложится, и ложится НЕ
// навсегда, а полосами. Замер с одного телефона 26.07: в 16:54 прямой путь мёртв, через
// минуту жив, при этом запасной маршрут отвечал в оба прогона (297-1670 мс). Поэтому
// маршрут не константа, а состояние: определяется, запоминается, умеет переключиться
// посреди сессии.
//
// Запасной маршрут - ОТДЕЛЬНЫЙ проект ir-sb-web (rewrite -> supabase.co), не та дверь,
// через которую ходят телеграм-мини-аппы: иначе авария или лимит на одном адресе положат
// сразу обе ветки. Проксируются только functions/v1 и auth/v1, остальное отдаёт 404.
// Origin запросов при этом НЕ меняется (браузер ставит туда адрес страницы), поэтому
// allow-list'ы edge-функций остаются довольны: проверено курлом на всех 14 функциях 26.07.
const SB_PROXY_BASE = "https://ir-sb-web.vercel.app/sb";
const ROUTE_KEY = "irenabio_route";
const ROUTE_TTL_MS = 24 * 60 * 60 * 1000;   // сутки, потом дешёвая перепроверка прямого пути
const ROUTE_PROBE_MS = 4000;                // первый заход без памяти: не ждём все 8 секунд
const ROUTE_RECHECK_MS = 2500;              // раз в сутки пробуем вернуться на прямой путь

// Третий путь (03.11.2026): российский сервер ir-sb-ru-nsk (Timeweb, Новосибирск), Caddy
// пропускает ровно те же /sb/functions/v1/* и /sb/auth/v1/*, что ir-sb-web. Нужен тем, у кого
// молчат и supabase.co, и Vercel (мобильный РФ, замеры 02-03.11). Берётся ТОЛЬКО когда прямой
// путь не ответил, а ir-sb-web не ответил или не успел (см. pickFallback).
// ⚠️ Auth видит здесь один IP сервера на всех: X-Forwarded-For он не учитывает (docs Rate limits).
const SB_RU_BASE = "https://sb-ru.irenabio.com/sb";
// sb-ru ответил, а ir-sb-web ещё молчит: ждём его не дольше этого и берём sb-ru. Живой Vercel
// отвечает за 0.3-1.7 с (замер 26.07), в РФ на мобильном он висит до таймаута (02.11).
const ROUTE_RU_GRACE_MS = 1000;
const ROUTE_BASES = { proxy: SB_PROXY_BASE, ru: SB_RU_BASE };
// Только явные два значения: голый ROUTE_BASES[x] пропустил бы "toString" и "__proto__" из адреса.
function isFallbackRoute(r) { return r === "proxy" || r === "ru"; }

// Память маршрута. Пишем ТОЛЬКО "proxy" или "ru": отсутствие записи и есть "прямой путь".
// Старый app.js (откат) запись "ru" не узнаёт и просто начинает с прямого пути.
function readRoute() {
  try {
    const j = JSON.parse(localStorage.getItem(ROUTE_KEY) || "null");
    if (!j || !isFallbackRoute(j.route)) return null;
    const ts = j.ts || 0;
    return { route: j.route, ts, reason: j.reason || "", stale: (Date.now() - ts) > ROUTE_TTL_MS };
  } catch (e) { return null; }
}
function writeRoute(route, reason) {
  try { localStorage.setItem(ROUTE_KEY, JSON.stringify({ route, ts: Date.now(), reason: reason || "" })); } catch (e) {}
}
function clearRoute() { try { localStorage.removeItem(ROUTE_KEY); } catch (e) {} }

// Индикатор на время определения маршрута: проба занимает до 12 секунд (4 прямой плюс
// до 8 запасной), без надписи человек смотрит в пустой каркас. Пишем в тот же элемент,
// что и homeProgress. try/catch: на прогреве может быть вызвана до инициализации homeEls.
function routeProbeStatus(text) {
  try {
    if (!homeEls || !homeEls.loading) return;
    // ⚠️ Пишем ТОЛЬКО когда каркас дома реально на экране. Иначе текст оседает в
    // скрытом узле и всплывает позже, на другом экране: гостья, вернувшаяся стрелкой
    // из бесплатного дня, читала «Проверяем доступ…», хотя ничего не проверялось.
    if (!els || !els.viewHome || els.viewHome.hidden) return;
    homeEls.loading.textContent = text;
  } catch (e) {}
}

// Одна попытка достучаться, со своим таймаутом и без повторов. Любой ОТВЕТ сервера
// (health отдаёт 401 без ключа) = путь живой; нам нужен факт ответа, а не тело.
// Отказ fetch = путь мёртвый, причём и таймаут, и мгновенный обрыв: в замере 26.07
// первая попытка падала за 1576 мс, то есть соединение рвут активно, а не тянут до конца.
async function routeAlive(base, timeoutMs) {
  const url = base + "/auth/v1/health?_=" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), timeoutMs);
  // apikey добавлен 21.09: без него health отвечает 401 и браузер печатает красным,
  // хотя это штатный ответ. Логику не меняет - живым путь считается по ЛЮБОМУ ответу,
  // а ключ анонимный и всё равно лежит в бандле.
  try { await fetch(url, { method: "GET", cache: "no-store", signal: ctrl.signal, headers: { apikey: PUBLISHABLE_KEY } }); return true; }
  catch (e) { return false; }
  finally { clearTimeout(tm); }
}

let sbRoute = null;          // "direct" | "proxy" - решение на текущую загрузку страницы
let sbRoutePromise = null;   // чтобы не пробивать путь по разу на каждый запрос

// Запрос упал. Если он шёл ПО ПРОКСИ, память больше ничего не доказывает: она означает
// "прокси работал", а не "прокси навсегда". Стираем её и пробиваем оба пути заново.
// Без этого при аварии прокси человек заперт на нём до истечения суток - и заперт вместе
// со ВСЕМИ, кто переключился, потому что прокси у них общий: одна точка отказа меняется
// на другую, и худшую (у прямого пути хотя бы полосы, а тут глухие сутки).
// Одна лишняя проба дешевле суток без доступа, поэтому стираем даже на разовом обрыве.
function routeFailed(usedRoute) {
  if (isFallbackRoute(usedRoute)) clearRoute();   // proxy и ru: оба общие на всех, правило одно
  sbRoute = null;
}

// Прямой путь молчит: пробуем ir-sb-web и sb-ru ОДНОВРЕМЕННО, но ir-sb-web главнее.
//   ir-sb-web ответил (когда угодно, пока решение не принято) -> "proxy", как было до sb-ru;
//   sb-ru ответил первым -> ждём ir-sb-web ещё ROUTE_RU_GRACE_MS, не ответил -> "ru";
//   ir-sb-web отказал -> "ru", если sb-ru жив; молчат оба -> null.
// Проигравшая проба доживает до своего таймаута сама и ни на что не влияет.
function pickFallback() {
  return new Promise((resolve) => {
    let proxyOk = null, ruOk = null, grace = null, done = false;
    const finish = (v) => { if (done) return; done = true; if (grace) clearTimeout(grace); resolve(v); };
    const decide = () => {
      if (proxyOk === true) return finish("proxy");
      if (proxyOk === false) { if (ruOk !== null) finish(ruOk ? "ru" : null); return; }
      if (ruOk === true && !grace) grace = setTimeout(() => finish("ru"), ROUTE_RU_GRACE_MS);
    };
    routeAlive(SB_PROXY_BASE, SB_TIMEOUT_MS).then((ok) => { proxyOk = ok; decide(); });
    routeAlive(SB_RU_BASE, SB_TIMEOUT_MS).then((ok) => { ruOk = ok; decide(); });
  });
}

// Решаем маршрут ДО отправки. Это принципиально: signUp и signInWithPassword повторять
// нельзя (см. комментарий у sbAuthFetch), а схема "отправить и переслать на другой
// маршрут" именно это и делает - оборванный запрос мог дойти до сервера.
// force=true (решаем заново после падения) ОБЯЗАН пробивать пути, а не отвечать из памяти:
// иначе получается залипание на мёртвом прокси.
async function ensureRoute(force) {
  if (sbRoute && !force) return sbRoute;
  if (sbRoutePromise && !force) return sbRoutePromise;
  sbRoutePromise = (async () => {
    const mem = readRoute();
    if (mem && !mem.stale && !force) return (sbRoute = mem.route);   // память свежая: проб нет
    routeProbeStatus("Проверяем доступ…");
    // Прямой путь пробуем ВСЕГДА, когда решаем заново. Если память была - проба дешёвая.
    if (await routeAlive(SUPABASE_URL, mem ? ROUTE_RECHECK_MS : ROUTE_PROBE_MS)) {
      clearRoute();
      return (sbRoute = "direct");
    }
    // прямой молчит -> проверяем запасные ПЕРЕД тем, как что-то на них посылать
    const fb = await pickFallback();
    if (fb) {
      writeRoute(fb, "direct_unreachable");
      return (sbRoute = fb);
    }
    // Молчат все три. Запоминать нечего, память СТИРАЕМ - чтобы не залипнуть на мёртвом прокси.
    // Запрос отдаст unreachable, человек увидит экран связи, следующая попытка пробьёт заново.
    clearRoute();
    return (sbRoute = "direct");
  })();
  try { return await sbRoutePromise; } finally { sbRoutePromise = null; }
}

// Подмена базы. SUPABASE_URL НЕ меняется: supabase-js держит сессию под ключом
// sb-<PROJECT_REF>-auth-token (см. hasStoredSession), он от хоста не зависит, поэтому
// смена маршрута не выкидывает из аккаунта.
function routeUrl(url) {
  const s = String(url);
  if (!isFallbackRoute(sbRoute)) return s;
  const base = ROUTE_BASES[sbRoute];
  return s.indexOf(SUPABASE_URL) === 0 ? base + s.slice(SUPABASE_URL.length) : s;
}
function routeInput(input) {
  if (typeof input === "string") return routeUrl(input);
  if (typeof URL !== "undefined" && input instanceof URL) return routeUrl(String(input));
  if (input && typeof input.url === "string") return new Request(routeUrl(input.url), input);
  return input;
}

// Ручной тумблер для поддержки, по образцу неприметного переключателя хранилища:
//   ?route=proxy  - принудительно запасной маршрут (запоминается на сутки)
//   ?route=ru     - принудительно российский сервер (запоминается на сутки)
//   ?route=direct - принудительно прямой (память стирается)
// На экране ничего не рисуем: это инструмент поддержки, а не настройка для подписчицы.
(function applyRouteOverride() {
  try {
    const p = new URLSearchParams(location.search).get("route");
    if (isFallbackRoute(p)) { writeRoute(p, "manual"); sbRoute = p; }
    else if (p === "direct") { clearRoute(); sbRoute = "direct"; }
  } catch (e) {}
})();

// Сохраняем order_reference (=invoice.id) в localStorage при уходе на Lava: адрес возврата Lava
// номера заказа не несёт, и мост "Я оплатила" скармливает его в поток resolve-paid-order -> пароль.
const LAVA_RETURN_KEY = "irenabio_lava_return";
const LAVA_RETURN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // мост живёт 7 дней
// Обе платёжки уходят на оплату в ЭТОЙ вкладке. Stash пишет ТОЛЬКО Lava: её адреса возврата
// (?lava=ok|fail|cancel, create-lava-invoice, 06.10.2026) не несут номера заказа, он берётся из stash.
// Если адрес возврата не сработал, остаётся ручной возврат: бут видит свежий stash -> ожидание.
// WFP чистит stash и возвращается сам по своему returnUrl.
function stashLavaReturn(order, email, method) {
  try { localStorage.setItem(LAVA_RETURN_KEY, JSON.stringify({ order, email, method: method || "lava", ts: Date.now() })); } catch {}
}
function readLavaReturn() {
  try {
    const j = JSON.parse(localStorage.getItem(LAVA_RETURN_KEY) || "null");
    if (!j || !j.order || (Date.now() - (j.ts || 0)) > LAVA_RETURN_TTL_MS) return null;
    return j;
  } catch { return null; }
}
function clearLavaReturn() { try { localStorage.removeItem(LAVA_RETURN_KEY); } catch {} }

// НЕУДАЧНАЯ ПОПЫТКА ОПЛАТЫ (26.11.2026). Метка на устройстве: способ (wfp | tribute | lava),
// причина и время, у ухода на платёжку ещё номер заказа и почта. Ставится при уходе на оплату
// (why "left"), при ошибке открытия оплаты ("pay_error"), при возврате с отказом ("tribute_fail",
// "lava_fail", "wfp_unpaid"). Снимается подтверждённой оплатой (экран пароля, дом) и сама через 7 дней.
// По ней applyCountryPay в поясах вне "rub" и "by" меняет кассу: после WayForPay первой кнопкой
// идёт Tribute, и показывается «Резервный способ оплаты» (Lava). Stash Lava тут ни при чём: его
// showCheckout чистит, а эта метка должна пережить возврат на кассу.
const PAY_TRY_KEY = "irenabio_pay_try";
const PAY_TRY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// failed - какие способы уже не прошли за время жизни метки: после WayForPay и Tribute вместе
// касса добавляет «Резервный способ оплаты».
function markPayTry(method, why, extra) {
  const prev = readPayTry();
  const failed = new Set(prev ? (Array.isArray(prev.failed) ? prev.failed : [prev.method]) : []);
  failed.add(method);
  // Её прежняя цена (02.12.2026): возврат с оплаты грузит страницу заново, и касса «Оплата не прошла» без
  // метки показала бы текущую. Берём действующую, иначе прежнюю метку той же почты. Сумму к оплате всё равно
  // назначает сервер (shown_amount, price_changed).
  const ex = extra || {};
  const kept = keptPriceOv || (prev && prev.kept && (!ex.email || !prev.email || prev.email === ex.email) ? prev.kept : null);
  try { localStorage.setItem(PAY_TRY_KEY, JSON.stringify(Object.assign({ method, why, ts: Date.now(), failed: [...failed] }, kept ? { kept } : {}, ex))); } catch {}
}
function readPayTry() {
  try {
    const j = JSON.parse(localStorage.getItem(PAY_TRY_KEY) || "null");
    if (!j || !j.method || (Date.now() - (j.ts || 0)) > PAY_TRY_TTL_MS) return null;
    return j;
  } catch { return null; }
}
function clearPayTry() { try { localStorage.removeItem(PAY_TRY_KEY); } catch {} }
// СОСТОЯНИЕ «ОПЛАТА НЕ ПРОШЛА» (26.11.2026). null - обычная касса. "rub" с 03.12.2026: только свежая неудача
// Tribute (rubSbpFailHint), одна кнопка Tribute «Оплатить картой» (rub: true).
// next - единственная кнопка: после WayForPay - Tribute, после Tribute - WayForPay; после Lava
// (резервный) - тот из двух, что ещё не пробовали. both - не прошли оба, тогда «Резервный способ оплаты».
// Беларусь ("by", 26.11.2026): обычная касса - одна Lava EUR; после неудачи Lava - Tribute «Оплатить
// другой картой», после неудачи Tribute - снова Lava «Оплатить в евро». Резервного способа нет (both false).
// «Назад» в этом состоянии (coFailDismissed) возвращает обычную кассу до перезагрузки страницы.
let coFailDismissed = false;
// Экран «Страница оплаты не открылась»: ответа не было (no_page) или касса не создала оплату (pay_error).
function coNotOpened(f) { return !!f && (!!f.noPage || f.t.why === "pay_error"); }
function coFailState() {
  const region = payRegion();
  if (coFailDismissed) return null;
  const t = readPayTry();
  if (!t) return null;
  if (region === "rub") return rubSbpFailHint() ? { t, next: "tribute", both: false, rub: true } : null;
  if (region === "by") return { t, next: t.method === "tribute" ? "lava" : "tribute", both: false, by: true };
  const failed = new Set(Array.isArray(t.failed) ? t.failed : [t.method]);
  const both = failed.has("wfp") && failed.has("tribute");
  // Европа (03.12.2026, разбор 02.12: после неудачи европейки потом платят только через WayForPay): отказ
  // WayForPay (банк отказал или ушла с формы) - первой «Попробовать ещё раз» тем же WayForPay, Tribute второй
  // с обводкой (retry). Отказ 1135 (blocked: WayForPay не принимает страну банка карты) и ошибка открытия
  // оплаты (pay_error) - как раньше, первой Tribute.
  if (t.method === "wfp" && !t.blocked && (t.why === "wfp_unpaid" || t.why === "left")) {
    return { t, next: "wfp", both, retry: true };
  }
  // Страница оплаты не открылась, ответа не было (30.12.2026): до оплаты она не дошла, первой снова WayForPay.
  if (t.method === "wfp" && t.why === "no_page") return { t, next: "wfp", both, retry: true, noPage: true };
  const next = t.method === "wfp" ? "tribute" : t.method === "tribute" ? "wfp"
    : (failed.has("wfp") && !failed.has("tribute") ? "tribute" : "wfp");
  return { t, next, both };
}
// Ручной возврат без входа ведём на ожидание, только пока счёт Lava ещё жив (~24 ч),
// иначе брошенная неделю назад попытка подменяла бы витрину экраном ожидания.
function freshLavaReturn() {
  const r = readLavaReturn();
  return r && (Date.now() - (r.ts || 0)) < 24 * 60 * 60 * 1000 ? r : null;
}
const LAVA_FAIL_MSG = "Оплата не прошла: банк её не подтвердил. Попробуй ещё раз или другой картой.";
const LAVA_CANCEL_MSG = "Оплата отменена. Можно попробовать ещё раз.";
const TRIBUTE_FAIL_MSG = "Оплата не прошла. Попробуй ещё раз, другой картой или по СБП.";
// Пояс "rub" после неудачи Tribute (28.11.2026). С 03.12.2026 это экран «Оплата не прошла», как у Европы
// (coFailState rub): «Попробуй ещё раз картой», эта строка над кнопкой Tribute «Оплатить картой». Причину (qr_expired и т.п.) касса не знает: Tribute
// возвращает только ?tribute=fail, а ушедшая со страницы не возвращается вовсе. Поэтому признак -
// свежая метка Tribute "left" или "tribute_fail" (за 24-28.11 у "rub" это почти всегда qr_expired / без ответа).
const RUB_SBP_FAIL_HINT = "Страница СБП сейчас у многих не открывается. На странице оплаты оставь «Карта», так проходит.";
const RUB_SBP_FAIL_FRESH_MS = 12 * 60 * 60 * 1000;
function rubSbpFailHint() {
  if (payRegion() !== "rub") return false;
  const t = readPayTry();
  return !!t && t.method === "tribute" && (t.why === "left" || t.why === "tribute_fail")
    && (Date.now() - (t.ts || 0)) < RUB_SBP_FAIL_FRESH_MS;
}

// ===== СЧЁТЧИК ВОРОНКИ (05.10.2026) =====
// Маяк в Cloudflare Worker ir-funnel (biohack/tools/funnel-worker), НЕ в нашу базу: он не
// нагружает NANO и считает, даже когда база лежит. Без IP и без почты: sid случайный и
// меняется раз в сутки. Источник: ?src= из ссылки (первый в сессии), иначе по браузеру.
// Пустой FUNNEL_URL = счётчик выключен. Сбой маяка ни на что не влияет.
const FUNNEL_URL = "https://ir-funnel.diastazzz.workers.dev/e";
const OFFER_IN_URL = (function () { try { return !!new URLSearchParams(location.search).get("offer"); } catch (e) { return false; } })();
// Уход на страницу оплаты и возврат с неё (17.12.2026). Отметка ухода живёт в этой вкладке: вернулась - pay_return
// один раз, d = "<способ>:<как>" (ok | fail | cancel - по адресу возврата, site - WayForPay без исхода, back - кнопкой «назад»).
const PAY_OUT_KEY = "irenabio_pay_out";
function payLeave(method, d) {
  coLeft = true;
  track("pay_redirect", d || method);
  try { sessionStorage.setItem(PAY_OUT_KEY, method); } catch (e) {}
}
function payReturned(method, how) {
  let out = "";
  try { out = sessionStorage.getItem(PAY_OUT_KEY) || ""; sessionStorage.removeItem(PAY_OUT_KEY); } catch (e) {}
  if (out || method) track("pay_return", (method || out) + ":" + how);
}
// Оплата подтверждена сервером (17.12.2026), d = способ. Только по метке попытки с ЭТОГО устройства: старая ссылка
// возврата и ссылки ручного доступа не считаются. Номер заказа и почту не шлём.
function trackPaid(method) { const m = method || (readPayTry() || {}).method; if (m) track("paid_ok", m, true); }
const trackOnce = new Set();
function funnelSid() {
  const day = new Date().toISOString().slice(0, 10);
  try {
    const j = JSON.parse(localStorage.getItem("irenabio_sid") || "null");
    if (j && j.day === day && j.id) return j.id;
    const e = window.__irSid;   // номер раннего маяка этого же захода (index.html)
    if (e && e.day === day && e.id) { localStorage.setItem("irenabio_sid", JSON.stringify(e)); return e.id; }
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("irenabio_sid", JSON.stringify({ id, day }));
    return id;
  } catch (e) { return "nostore00"; }
}
function funnelSrc() {
  try {
    const q = new URLSearchParams(location.search).get("src");
    if (q) { sessionStorage.setItem("irenabio_src", q.slice(0, 40)); return q.slice(0, 40); }
    const saved = sessionStorage.getItem("irenabio_src");
    if (saved) return saved;
  } catch (e) {}
  const ua = navigator.userAgent || "";
  if (/Instagram/.test(ua)) return "ig";
  if (/Telegram/.test(ua)) return "tg";
  try { if (document.referrer) { const h = new URL(document.referrer).hostname; if (h && h !== location.hostname) return "ref:" + h; } } catch (e) {}
  return "direct";
}
// Постоянный номер устройства (27.10.2026): случайный, живёт в localStorage, без почты и IP.
// dn - сколько суток (UTC) прошло с первого захода: 0 первый день, 1 вернулась на 2-й, 6 на 7-й.
// Сводка в людях за сутки по-прежнему считает по sid, этот номер нужен только для возвратов.
// ⚠️ Safari стирает localStorage сайта, на который не заходили 7 дней (ITP): поздние возвраты
// с iPhone недосчитаются, вернувшаяся после перерыва посчитается новой.
function funnelDevice() {
  const today = new Date().toISOString().slice(0, 10);
  try {
    let j = JSON.parse(localStorage.getItem("irenabio_did") || "null");
    if (!j || !j.id || !/^\d{4}-\d{2}-\d{2}$/.test(j.first || "")) {
      j = window.__irDev || { id: Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join(""), first: today };
      localStorage.setItem("irenabio_did", JSON.stringify(j));
    }
    return { did: j.id, dn: Math.max(0, Math.round((Date.parse(today) - Date.parse(j.first)) / 86400000)) };
  } catch (e) { return { did: "", dn: 0 }; }
}
// Первый источник устройства (10.11.2026): src0 и день первого захода, пишутся ОДИН раз и не
// перезаписываются. Едет в каждой точке полем s0 рядом с текущим src. Устройство, которое
// заходило до 10.11 (irenabio_did старше сегодняшнего дня), получает s0 = "unk": его первый
// источник мы не знаем, и выдавать за первый нынешний src было бы неправдой.
// ⚠️ Копия чтения/записи этого ключа есть в oneday-demo/index.html (funnelSrc0): менять вместе.
const FUNNEL_SRC0_KEY = "irenabio_src0";
function funnelSrc0(src) {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const j = JSON.parse(localStorage.getItem(FUNNEL_SRC0_KEY) || "null");
    if (j && j.s) return j.s;
    let first = "";
    try { const d = JSON.parse(localStorage.getItem("irenabio_did") || "null"); first = (d && d.first) || ""; } catch (e) {}
    const old = /^\d{4}-\d{2}-\d{2}$/.test(first) && first < today;
    const s = old ? "unk" : String(src || "direct").slice(0, 40);
    localStorage.setItem(FUNNEL_SRC0_KEY, JSON.stringify({ s, day: old ? first : today }));
    return s;
  } catch (e) { return ""; }
}
// Наши устройства (27.10.2026): один раз открыть app.irenabio.com/?internal=1, и устройство
// навсегда помечено как наше (i=1), сводка его не считает. ?internal=0 снимает отметку.
// Метку убираем из адреса, чтобы она не уехала дальше при пересылке ссылки.
const FUNNEL_INTERNAL_KEY = "irenabio_internal";
(function funnelInternalMark() {
  try {
    const u = new URL(location.href);
    const v = u.searchParams.get("internal");
    if (v === null) return;
    if (v === "0") localStorage.removeItem(FUNNEL_INTERNAL_KEY); else localStorage.setItem(FUNNEL_INTERNAL_KEY, "1");
    u.searchParams.delete("internal");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    setTimeout(() => alert(v === "0" ? "Отметка снята: счётчик снова считает это устройство."
                                     : "Готово: это устройство отмечено как наше, счётчик его больше не считает."), 300);
  } catch (e) {}
})();
function funnelInternal() {
  try { return localStorage.getItem(FUNNEL_INTERNAL_KEY) === "1"; } catch (e) { return false; }
}
// Метка источника и номер устройства для заказа (17.12.2026): по ним сводка считает оплаты из базы.
// Почты и имени здесь нет. Наши устройства (?internal=1) метку не шлют. Любой сбой = пусто, оплату не держим.
// Касса открыта из окна «Оплата не прошла» или его карточки (28.12.2026): заказ получает src=okno_oplata, воронка - прежний
// источник. Живёт час в этой вкладке, чтобы пережить уход на страницу кассы. «Назад» с кассы и другой вход в неё снимают.
const ORDER_SRC_KEY = "irenabio_order_src";
function setOrderSrc(src) {
  try { if (src) sessionStorage.setItem(ORDER_SRC_KEY, JSON.stringify({ src, t: Date.now() })); else sessionStorage.removeItem(ORDER_SRC_KEY); } catch (e) {}
}
function orderSrc() {
  try { const j = JSON.parse(sessionStorage.getItem(ORDER_SRC_KEY) || "null"); return j && Date.now() - j.t < 3600000 ? j.src : ""; } catch (e) { return ""; }
}
function orderMark() {
  try {
    if (funnelInternal()) return {};
    const src = orderSrc() || funnelSrc(), did = funnelDevice().did;
    return Object.assign({}, src ? { src } : {}, did ? { did } : {});
  } catch (e) { return {}; }
}
// once=true: событие уходит один раз за загрузку страницы (витрина, касса перерисовываются часто).
// Сервер (ir-funnel) сам делит события на гостей, наших (i), автоматику (w, браузер робота) и
// тестовые прогоны (?src=test...). Наша автоматика ВСЕГДА открывает сайт с ?src=test.
// Часовой пояс устройства (25.11.2026): рублёвый пояс по нему, а не по стране IP (VPN врёт).
function funnelTz() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; } }
function track(ev, d, once) {
  if (!FUNNEL_URL) return;
  // Уход с кассы для замера (01.12.2026). «Назад» в состоянии «Оплата не прошла» оставляет на кассе.
  if (typeof coMeasureEnd === "function") {
    if (ev === "pay_redirect") coMeasureEnd("pay");
    else if (ev === "co_login") coMeasureEnd("login");
    else if (ev === "co_back" && d !== "fail") coMeasureEnd("back");
  }
  const key = ev + "|" + (d || "");
  if (once) { if (trackOnce.has(key)) return; trackOnce.add(key); }
  try {
    const src = funnelSrc();
    const s0 = funnelSrc0(src);   // ДО funnelDevice: тот создаёт irenabio_did, и новое устройство сочлось бы старым
    const dev = funnelDevice();
    const body = JSON.stringify({ sid: funnelSid(), ev, src, s0, d: d || "", did: dev.did, dn: dev.dn,
                                  i: funnelInternal() ? 1 : 0, w: navigator.webdriver ? 1 : 0, tz: funnelTz() });
    if (!(navigator.sendBeacon && navigator.sendBeacon(FUNNEL_URL, body))) {
      fetch(FUNNEL_URL, { method: "POST", body, keepalive: true, mode: "no-cors" }).catch(() => {});
    }
  } catch (e) {}
}

// ===== ПЛАШКА «НА ЭКРАН ДОМОЙ» (07.10.2026) =====
// Места: витрина (sc), дом подписчицы (home) - слоты .a2hs-slot. На «Оплата прошла» её нет
// (12.10.2026, решение владельца): отвлекала от пароля.
// Не показываем: сайт уже открыт с экрана Домой (standalone), компьютер, приложение уже
// установлено (appinstalled или getInstalledRelatedApps). Варианты:
//   android - есть beforeinstallprompt: настоящая кнопка «Установить»;
//   android_menu - Android без него (Firefox, старые браузеры): шаги через меню браузера;
//   ios - «Поделиться» -> «На экран Домой»;
//   ig / tg - встроенный браузер Инстаграма или Телеграма: сначала открыть сайт в браузере.
// Крестик прячет плашку на 3 дня. Первый дом сразу после пароля - исключение: плашка там
// и после крестика на витрине (a2hsAfterPw), это лучший момент; её собственный крестик
// исключение снимает. Воронка: a2hs_show, a2hs_click, a2hs_close, a2hs_installed,
// d = "<вариант>:<место>".
const A2HS_KEY = "irenabio_a2hs";
const A2HS_PAUSE_MS = 3 * 24 * 3600 * 1000;
let a2hsPrompt = null;
let a2hsAfterPw = false;   // пароль только что задан: на доме показать и в паузе (до крестика)
let a2hsInstalled = false;
function a2hsRead() { try { return JSON.parse(localStorage.getItem(A2HS_KEY) || "{}") || {}; } catch (e) { return {}; } }
function a2hsWrite(o) { try { localStorage.setItem(A2HS_KEY, JSON.stringify(Object.assign(a2hsRead(), o))); } catch (e) {} }
function a2hsStandalone() {
  try { if (window.matchMedia("(display-mode: standalone)").matches) return true; } catch (e) {}
  return window.navigator.standalone === true;
}
// Встроенный браузер приложения (18.10.2026): "" | ig | threads | fb | tg | tiktok | vk | other.
// Признаки сверены с edge_logs 18.10: Инстаграм iOS 26 пишет в конце «Safari/604.1» (общий
// признак его не поймал бы, ловим по названию), Телеграм Android - «Telegram-Android/» без «; wv)».
// Тредс («Barcelona»), Фейсбук, ТикТок, ВК в логах не встречались - признаки общеизвестные.
// Общие признаки: iPhone без «Safari/» и не Chrome/Firefox/Edge; Android с «; wv)». Окно
// с экрана Домой на iPhone тоже без «Safari/» - его отсекает a2hsStandalone.
function inAppKind() {
  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  if ((!ios && !android) || a2hsStandalone()) return "";
  if (/Barcelona/.test(ua)) return "threads";
  if (/Instagram/.test(ua)) return "ig";
  if (/FBAN|FBAV|FB_IAB|FB4A/.test(ua)) return "fb";
  // TelegramWebviewProxy: встроенный браузер Телеграма не всегда пишет себя в UA.
  if (/Telegram/.test(ua) || window.TelegramWebviewProxy) return "tg";
  if (/musical_ly|BytedanceWebview|TikTok/i.test(ua)) return "tiktok";
  if (/VKClient|VKAndroidApp/i.test(ua)) return "vk";
  if (ios && !/Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua)) return "other";
  if (android && /; wv\)/.test(ua)) return "other";
  return "";
}
const IN_APP_NAMES = { ig: "Инстаграма", threads: "Тредса", fb: "Фейсбука", tg: "Телеграма", tiktok: "ТикТока", vk: "ВК" };
const isInAppV = (v) => !!v && (v === "other" || v in IN_APP_NAMES);
function a2hsVariant() {
  const ua = navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  if (!ios && !android) return "";
  const k = inAppKind();
  if (k) return k;
  if (ios) return "ios";
  if (a2hsPrompt) return "android";
  // Chromium без beforeinstallprompt почти всегда значит «уже установлено» или «не дорос»:
  // шаги через меню там только раздражали бы. Меню - для браузеров, где события нет вовсе.
  return /Firefox\//.test(ua) ? "android_menu" : "";
}
const A2HS_SVG = {
  compass: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/></svg>',
  dotsH: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  dotsV: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
};
const a2hsGlyph = (k) => '<span class="a2hs-glyph">' + A2HS_SVG[k] + "</span>";
function a2hsSteps(v) {
  const iosLike = /iPhone|iPad|iPod/.test(navigator.userAgent || "") ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const iosSteps = ["Нажми " + a2hsGlyph("share") + " «Поделиться»",
                    "Выбери " + a2hsGlyph("plus") + " «На экран Домой»"];
  const menuSteps = ["Нажми " + a2hsGlyph("dotsV") + " в углу браузера",
                     "Выбери «Добавить на главный экран» или «Установить»"];
  if (v === "ios") return iosSteps;
  if (v === "android_menu") return menuSteps;
  // ig / tg: встроенный браузер сам на экран Домой не добавляет.
  const open = "Нажми " + a2hsGlyph(iosLike ? "dotsH" : "dotsV") + " вверху справа, затем «Открыть в браузере»";
  return [open].concat(iosLike ? iosSteps : menuSteps);
}
// ===== ВЫХОД ИЗ ВСТРОЕННОГО БРАУЗЕРА (18.10.2026) =====
// Купившая во встроенном браузере Инстаграма остаётся там: адреса не видит, сессия живёт
// только внутри Инстаграма, плашка «На экран Домой» там не работает. Кнопка открывает
// сайт в обычном браузере сразу на экране входа (?login=1, бут снимает метку): сессию
// туда не перенести, вход той же почтой и паролем.
//   Android: intent:// в Chrome; нет Chrome - откроется здесь же по запасному адресу.
//   iPhone: кнопки НЕТ. x-safari-https:// Инстаграм не пускает (живая проверка 18.10.2026,
//   нажатие ничего не делало). Только шаги через меню ··· и «Скопировать адрес». Меню
//   открывает в Safari ТЕКУЩИЙ адрес, поэтому «Готово» ставит в строку ?login=1.
const APP_LOGIN_URL = "https://app.irenabio.com/?login=1";
function inAppIos() { return !!inAppKind() && !/Android/.test(navigator.userAgent || ""); }
// Для «Ты сейчас внутри ...»: название в родительном падеже, неизвестное - «приложения».
function inAppName() {
  const k = inAppKind();
  return k ? (IN_APP_NAMES[k] || "приложения") : "";
}
// Только Android: на iPhone кнопки нет.
function openInBrowser() {
  location.href = "intent://app.irenabio.com/?login=1#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=" +
    encodeURIComponent(APP_LOGIN_URL) + ";end";
}
// Точное название пункта - только где проверено живьём (18.10.2026): Инстаграм на iPhone
// (меню ···) и Телеграм на iPhone (компас внизу справа у его браузера). Остальным общий шаг.
function inAppSteps() {
  if (inAppKind() === "ig" && inAppIos()) {
    return ["Нажми " + a2hsGlyph("dotsH") + " вверху справа",
            "Выбери «Открыть в стороннем браузере»"];
  }
  if (inAppKind() === "tg" && inAppIos()) {
    return ["Нажми значок компаса " + a2hsGlyph("compass") + " внизу справа"];
  }
  return ["Найди в меню приложения (обычно " + a2hsGlyph("dotsH") + " или " + a2hsGlyph("dotsV") +
          " вверху справа) пункт «Открыть в браузере»"];
}
// Квадрат со стрелкой ↗ («открыть снаружи»), в стиле стрелки на «Готово».
const EXT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
// Safari предлагает сохранить пароль, когда после отправки формы меняется адрес или форма с
// паролем уходит со страницы (18.10.2026). Делаем оба: новая запись истории (pushState) и
// форма снимается из DOM, на её место - метка. Экран при следующем показе возвращает её
// formBack. Ссылки els.* и обработчики живут на самом элементе и не теряются.
function formDone(form, url) {
  try { history.pushState(history.state, "", url || location.pathname + location.search + "#in"); } catch (e) {}
  if (form && form.parentNode) {
    const mark = document.createComment(form.id);
    form.parentNode.replaceChild(mark, form);
    form._mark = mark;
  }
}
function formBack(form) {
  if (form && form._mark && form._mark.parentNode) { form._mark.parentNode.replaceChild(form, form._mark); form._mark = null; }
}
// «Скопировать адрес»: запасной путь, работает в любом встроенном браузере.
async function copyLoginUrl(btn) {
  track("a2hs_click", (a2hsVariant() || "desktop") + ":copy");
  try { await navigator.clipboard.writeText(APP_LOGIN_URL); }
  catch { window.prompt("Скопируй адрес:", APP_LOGIN_URL); }
  btn.textContent = "Скопировано";
  setTimeout(() => { btn.textContent = "Скопировать адрес"; }, 1600);
}
// ===== ВИТРИНА ВНУТРИ ИНСТАГРАМА И ФЕЙСБУКА (24.11.2026) =====
// Анонс бесплатной части в Инстаграме: ссылка приходит в директ и открывается во встроенном
// браузере. «Поделиться» и «На экран Домой» там нет, поэтому сначала выход в обычный браузер.
// iPhone: только ручные шаги (никаких x-safari-https и прочих схем). Android: главная кнопка
// intent: (браузер по умолчанию), под ней те же шаги вручную. Адрес - текущий, со всеми метками
// (?src= и т.д.): в браузере откроется эта же страница, и там уже обычная карточка.
// Дом подписчицы (slot home) не трогаем: там свой вариант с входом (?login=1).
// События (имена из белого списка ir-funnel, новых не заводим): a2hs_show «ig:sc» (как и раньше),
// a2hs_click «ig:sc:copy» и «ig:sc:intent»; для Фейсбука fb вместо ig.
const isIgFb = (v) => v === "ig" || v === "fb";
function inAppHereUrl() { return location.pathname + location.search; }
// Шаги «открыть в обычном браузере» для Инстаграма и Фейсбука: карточка витрины и касса "rub" (28.11.2026).
function igFbSteps() {
  return /Android/.test(navigator.userAgent || "")
    ? ["Нажми " + a2hsGlyph("dotsV") + " вверху справа", "Выбери «Открыть в браузере» или «Открыть в Chrome»"]
    : ["Нажми " + a2hsGlyph("dotsH") + " вверху справа", "Выбери «Открыть в стороннем браузере»"];
}
function inAppCard(v) {
  const android = /Android/.test(navigator.userAgent || "");
  const steps = igFbSteps();
  const intent = "intent:https://app.irenabio.com" + inAppHereUrl() + "#Intent;end";
  return '<div class="a2hs a2hs-inapp">' +
    '<button type="button" class="a2hs-x" aria-label="Закрыть"><i class="ti ti-x"></i></button>' +
    '<div class="a2hs-head"><img class="a2hs-ic" src="icon-192.png?v=3" alt="" width="44" height="44">' +
    '<div class="a2hs-txt"><b>Добавь на экран Домой</b><span>Сначала открой приложение в обычном браузере, внутри ' +
    inAppName() + " так сделать нельзя</span></div></div>" +
    (android ? '<a class="btn btn-primary a2hs-intent" href="' + escapeHtml(intent) + '">Открыть в браузере</a>' +
               '<p class="a2hs-or">Если кнопка не сработала:</p>' : "") +
    '<ol class="a2hs-steps">' + steps.map((t) => "<li>" + t + "</li>").join("") + "</ol>" +
    '<p class="a2hs-note">Там откроется эта же страница, и я покажу, как добавить иконку на рабочий стол твоего телефона</p>' +
    '<button type="button" class="btn btn-ghost a2hs-linkcopy">Скопировать ссылку</button>' +
    '<p class="a2hs-url" hidden></p></div>';
}
// Ссылка на кассу для другого браузера (28.11.2026): чистый https://app.irenabio.com/?buy=1 и из текущего адреса
// только src и utm_*. Служебные метки (tribute, order, paid, lava, login, plan, internal...) и #хвост не переносим.
function coCleanBuyUrl() {
  const u = new URL("https://app.irenabio.com/?buy=1");
  try {
    new URLSearchParams(location.search).forEach((val, key) => {
      if ((key === "src" || /^utm_[a-z0-9_]+$/i.test(key)) && val) u.searchParams.set(key, val);
    });
  } catch (e) {}
  return u.href;
}
// «Скопировать ссылку»: текущий адрес целиком. Не вышло - показываем адрес текстом для выделения.
async function copyHereUrl(btn, box, d, urlOverride) {
  track("a2hs_click", d);
  const url = urlOverride || location.href;
  let ok = false;
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(url); ok = true; } } catch (e) {}
  if (!ok) {
    try {
      const ta = document.createElement("textarea");
      ta.value = url; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, url.length);
      ok = document.execCommand("copy");
      ta.remove();
    } catch (e) {}
  }
  if (ok) {
    btn.textContent = "Ссылка скопирована";
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.textContent = "Скопировать ссылку"; }, 2000);
    return;
  }
  const p = box.querySelector(".a2hs-url");
  if (p) { p.textContent = url; p.hidden = false; }
}
function a2hsCard(v, slot) {
  if (slot !== "home" && isIgFb(v)) return inAppCard(v);
  // Дом во встроенном браузере (18.10.2026): звать на экран Домой рано, сначала в обычный браузер.
  // iPhone: кнопки нет (не работает), шаги видны сразу. Android: кнопка intent://, шаги по нажатию.
  // «Скопировать адрес» - во всех встроенных браузерах.
  if (slot === "home" && isInAppV(v)) {
    const ios = inAppIos();
    const where = v === "other" ? "Здесь приложение легко потерять" : "Внутри " + inAppName() + " приложение легко потерять";
    return '<div class="a2hs">' +
      '<button type="button" class="a2hs-x" aria-label="Закрыть"><i class="ti ti-x"></i></button>' +
      '<div class="a2hs-head"><span class="a2hs-ic a2hs-ext" aria-hidden="true">' + EXT_SVG + '</span>' +
      '<div class="a2hs-txt"><b>Открой в браузере</b><span>' + where + '</span></div></div>' +
      (ios ? "" : '<button type="button" class="btn btn-primary a2hs-go">Открыть в браузере</button>') +
      '<ol class="a2hs-steps' + (inAppSteps().length === 1 ? " single" : "") + '"' + (ios ? "" : " hidden") + ">" +
      inAppSteps().map((t) => "<li>" + t + "</li>").join("") + "</ol>" +
      '<p class="a2hs-or">или скопируй адрес и вставь в Safari или Chrome</p>' +
      '<button type="button" class="btn btn-ghost a2hs-copy">Скопировать адрес</button>' +
      '<p class="a2hs-note">В браузере войди той же почтой и паролем.</p></div>';
  }
  const android = v === "android";
  const steps = android ? "" :
    '<ol class="a2hs-steps" hidden>' + a2hsSteps(v).map((t) => "<li>" + t + "</li>").join("") + "</ol>";
  // На доме она уже вошла, пароль у неё есть: напомнить, что в браузере вход тот же.
  const note = slot === "home" && (v === "ig" || v === "tg")
    ? '<p class="a2hs-note">В браузере войди той же почтой и паролем.</p>' : "";
  return '<div class="a2hs">' +
    '<button type="button" class="a2hs-x" aria-label="Закрыть"><i class="ti ti-x"></i></button>' +
    '<div class="a2hs-head"><img class="a2hs-ic" src="icon-192.png?v=3" alt="" width="44" height="44">' +
    '<div class="a2hs-txt"><b>Добавь на экран Домой</b><span>Приложение будет открываться одним касанием, прямо с экрана телефона</span></div></div>' +
    note +
    '<button type="button" class="btn ' + (android ? "btn-primary" : "btn-ghost") + ' a2hs-go">' +
    (android ? "Установить" : "Как добавить") + "</button>" + steps + "</div>";
}
// Рисует плашку в слоте или прячет его. Зовут: showShowcase, renderHome, экран пароля.
function a2hsShow(slot) {
  const box = document.querySelector('.a2hs-slot[data-a2hs="' + slot + '"]');
  if (!box) return;
  const st = a2hsRead();
  const v = (a2hsStandalone() || a2hsInstalled || st.installed) ? "" : a2hsVariant();
  const paused = !(slot === "home" && a2hsAfterPw) && st.closed && Date.now() - st.closed < A2HS_PAUSE_MS;
  if (!v || paused) { box.hidden = true; box.innerHTML = ""; return; }
  if (box.dataset.v === v && !box.hidden) return;   // уже нарисована та же
  box.dataset.v = v;
  box.innerHTML = a2hsCard(v, slot);
  box.hidden = false;
  track("a2hs_show", v + ":" + slot, true);
  box.querySelector(".a2hs-x").addEventListener("click", () => {
    track("a2hs_close", v + ":" + slot);
    a2hsWrite({ closed: Date.now() });
    a2hsAfterPw = false;
    document.querySelectorAll(".a2hs-slot").forEach((b) => {
      b.hidden = true; b.innerHTML = ""; delete b.dataset.v;
    });
  });
  const copyBtn = box.querySelector(".a2hs-copy");
  if (copyBtn) copyBtn.addEventListener("click", () => copyLoginUrl(copyBtn));
  const linkCopy = box.querySelector(".a2hs-linkcopy");   // витрина внутри Инстаграма и Фейсбука
  if (linkCopy) linkCopy.addEventListener("click", () => copyHereUrl(linkCopy, box, v + ":" + slot + ":copy"));
  const intentA = box.querySelector(".a2hs-intent");     // только Android, ссылка intent: сама уводит
  if (intentA) intentA.addEventListener("click", () => track("a2hs_click", v + ":" + slot + ":intent"));
  const goBtn = box.querySelector(".a2hs-go");   // на iPhone во встроенном браузере кнопки нет
  if (goBtn) goBtn.addEventListener("click", async () => {
    track("a2hs_click", v + ":" + slot);
    if (v !== "android") {
      const ol = box.querySelector(".a2hs-steps");
      if (slot === "home" && isInAppV(v)) {
        if (ol) ol.hidden = false;   // кнопка могла не сработать: шаги остаются на экране
        openInBrowser();
        return;
      }
      if (ol) ol.hidden = !ol.hidden;
      return;
    }
    const p = a2hsPrompt;
    if (!p) return;
    a2hsPrompt = null;   // событие одноразовое: второй prompt() бросит исключение
    try { p.prompt(); await p.userChoice; } catch (e) {}
    a2hsRefresh();
  });
}
// Перерисовать видимые слоты: вариант поменялся (пришёл beforeinstallprompt) или поставили.
function a2hsRefresh() {
  document.querySelectorAll(".a2hs-slot").forEach((b) => {
    const view = b.closest("section");
    if (view && !view.hidden) { delete b.dataset.v; a2hsShow(b.dataset.a2hs); }
  });
}
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); a2hsPrompt = e; a2hsRefresh(); });
window.addEventListener("appinstalled", () => {
  a2hsPrompt = null; a2hsInstalled = true; a2hsWrite({ installed: Date.now() });
  track("a2hs_installed", a2hsVariant() || "android", true);
  a2hsRefresh();
});
// Android Chrome: установлено ли уже (нужен related_applications в манифесте).
try {
  if (navigator.getInstalledRelatedApps) {
    navigator.getInstalledRelatedApps().then((list) => {
      if (list && list.length) { a2hsInstalled = true; a2hsRefresh(); }
    }).catch(() => {});
  }
} catch (e) {}

// Контакты поддержки - ЕДИНЫЙ источник. Переиспользовать на будущих экранах
// (оплата не прошла, продление, вопросы по подписке). Меняешь тут - меняется везде.
const SUPPORT = {
  email: "support@irenabio.com",
  tg: "biohack_support", // https://t.me/biohack_support
};
// Кликабельные контакты поддержки (HTML, вставлять через innerHTML).
// color:inherit - чтобы ссылки совпадали с цветом окружающего текста (в т.ч. красной ошибки).
// Отдельные хелперы под email/telegram - чтобы вставлять кастомный текст между ними.
const SUPPORT_LINK_STYLE = 'style="color:inherit;text-decoration:underline"';
function supportEmailHtml() {
  return '<a href="mailto:' + SUPPORT.email + '" ' + SUPPORT_LINK_STYLE + '>' + SUPPORT.email + '</a>';
}
function supportTgHtml() {
  return '<a href="https://t.me/' + SUPPORT.tg + '" target="_blank" rel="noopener" ' + SUPPORT_LINK_STYLE + '>@' + SUPPORT.tg + '</a>';
}
// Оба контакта через "или" - для общих экранов.
function supportContactsHtml() {
  return supportEmailHtml() + ' или ' + supportTgHtml();
}

// hidden: тариф снят с продажи, но НЕ удалён (31.08.2026, до живого платежа на всех
// четырёх сочетаниях WayForPay и Lava на 6m/12m). Скрытый тариф не рисуется, не
// выбирается и не поднимается из адреса. Зеркала на сервере: PLAN_CATALOG.available
// в create-checkout и PLAN_MAP.available в create-lava-invoice.
const PLANS = {
  // renews: тариф продлевается сам у ОБЕИХ платёжек. Флаг кормит строку про автопродление
  // на чекауте (updateRecurrentNote). У 6m и 12m флага НЕТ намеренно: у WayForPay они
  // разовые, у Lava продляемые, одной строкой это не описать. При возврате тарифов текст
  // решать отдельно, иначе экран оплаты соврёт.
  "1m":  { months: 1,  eur: 11, label: "1 месяц", renews: true },
  "6m":  { months: 6,  eur: 55, label: "6 месяцев",  hidden: true },
  "12m": { months: 12, eur: 99, label: "12 месяцев", hidden: true },
};

// Состояние. plan и method переживут шаг оплаты (plan дублируем в URL).
const state = {
  plan: "1m",
  method: "wayforpay", // wayforpay | lava
  email: "",
  lavaCurrency: "RUB", // RUB | EUR (экран 2)
};

const els = {
  form: document.getElementById("checkout-form"),
  plans: document.getElementById("plans"),
  email: document.getElementById("email"),
  emailError: document.getElementById("email-error"),
  formError: document.getElementById("form-error"),
  btnPay: document.getElementById("btn-pay"),
  viewCheckout: document.getElementById("view-checkout"),
  viewHome: document.getElementById("view-home"),
  viewLavaReturn: document.getElementById("view-lava-return"), // удалён из DOM -> null, использования под if()
  viewLavaCurrency: document.getElementById("view-lava-currency"),
  viewPayWait: document.getElementById("view-pay-wait"),
  viewPayTabReturn: document.getElementById("view-pay-tab-return"),
  // экран пароля после оплаты
  viewPassword: document.getElementById("view-password"),
  viewAccess: document.getElementById("view-access"),
  pwForm: document.getElementById("pw-form"),
  pwEmail: document.getElementById("pw-email"),
  password: document.getElementById("password"),
  password2: document.getElementById("password2"),
  pwEye: document.getElementById("pw-eye"),
  pwError: document.getElementById("pw-error"),
  pwLoading: document.getElementById("pw-loading"),
  pwSuccess: document.getElementById("pw-success"),
  pwResolveError: document.getElementById("pw-resolve-error"),
  btnEnter: document.getElementById("btn-enter"),
  btnRetry: document.getElementById("btn-retry"),
  accessUntil: document.getElementById("access-until"),
};

// supabase-js клиент (только auth-экраны). Гард: если CDN не загрузился, чекаут не ломаем.
// global.fetch с таймаутом: supabase-js ходит в сеть своим fetch (мимо sbFetch), и без
// таймаута зависший refresh токена держит экран бесконечно. Только таймаут, БЕЗ повтора -
// повторять signUp/signInWithPassword нельзя.
// Маршрут выбираем ЗДЕСЬ и ДО отправки, поэтому пересылать ничего не нужно.
async function sbAuthFetch(input, init) {
  const used = await ensureRoute();
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), SB_TIMEOUT_MS);
  try {
    return await fetch(routeInput(input), Object.assign({}, init || {}, { signal: ctrl.signal }));
  } catch (e) {
    // Запрос НЕ пересылаем. Сбрасываем решение (а если падали ПО ПРОКСИ - и память),
    // чтобы СЛЕДУЮЩИЙ запрос, включая авто-обновление токена, пробил пути заново.
    routeFailed(used);
    throw e;
  } finally {
    clearTimeout(tm);
  }
}
const sb = (window.supabase && window.supabase.createClient)
  ? window.supabase.createClient(SUPABASE_URL, PUBLISHABLE_KEY, { global: { fetch: sbAuthFetch } })
  : null;

// --- URL <-> state (тариф переживает перезагрузку, пригодится шагу оплаты) ---
function readPlanFromUrl() {
  const p = new URLSearchParams(location.search).get("plan");
  // Скрытый тариф из адреса НЕ поднимаем: ссылки ?plan=6m разошлись по каналу и по
  // истории браузеров, и без этой проверки они воскрешали бы снятый тариф. Молча
  // остаёмся на тарифе по умолчанию, writePlanToUrl следом перепишет адрес.
  if (p && PLANS[p] && !PLANS[p].hidden) {
    state.plan = p;
    const radio = els.plans.querySelector(`input[value="${p}"]`);
    if (radio) radio.checked = true;
  }
}
function writePlanToUrl() {
  const url = new URL(location.href);
  url.searchParams.set("plan", state.plan);
  history.replaceState(null, "", url);
}

// --- подсветка выбранной карточки (дубль к :has для старых WebView) ---
function paintSelected() {
  els.plans.querySelectorAll(".plan").forEach((label) => {
    const input = label.querySelector("input");
    label.classList.toggle("selected", input.checked);
  });
  updateRecurrentNote();
}

// Строка про автопродление на чекауте: показываем только там, где оно есть у ОБЕИХ
// платёжек. Нет флага - нет строки: молчание лучше неверного обещания на экране оплаты.
// 03.12.2026: абзацев «Оплата безопасна» и «Списывается только ...» на кассе больше нет, осталась строка
// под главной кнопкой: видна только у тарифов с renews:true.
function updateRecurrentNote() {
  const plan = PLANS[state.plan];
  const cancel = document.getElementById("pay-cancel-note");
  if (cancel) cancel.hidden = !(plan && plan.renews);
  checkoutFillPrice();
  checkoutFillPrograms();
}
// «Полный доступ: 10 программ, ...» (26.11.2026): число из тех же данных, что витрина (scSprints:
// живой ответ, нарисованное или снимок). Цифрой в разметке не пишется. Пусто - «все программы».
function checkoutFillPrograms() {
  const el = document.getElementById("co-programs");
  if (!el) return;
  const n = scSprints().length;
  el.textContent = n > 0 ? plurPrograms(n) : "все программы";
}
// Главная кнопка в Европе - «Оплатить картой» (17.12.2026, было «Оплатить 13 €»): цена стоит в карточке
// прямо над ней, при прежней цене надпись та же.
function payBtnLabel() {
  const f = coFailState();
  if (f && f.retry) return "Попробовать ещё раз";   // Европа после отказа WayForPay (03.12.2026)
  const w = coShort() ? coWallet() : "";
  return "Оплатить картой" + (w ? " или " + w : "");
}
// Цена на кассе ТОЛЬКО с сервера (get-public, priceNow), руками не пишется (24.11.2026):
//   карточка тарифа «11 €/мес» - пока ответа нет, место под цену пустое (is-empty, 26.11.2026):
//     строка держит свою высоту, и карточка не прыгает, когда цена приезжает. В снимке витрины
//     цены нет намеренно (readShowcaseSnapshot), поэтому первый кадр без живого ответа пустой;
//   главная кнопка «Оплатить картой» - payBtnLabel, пока кнопка ждёт оплату, меняется только label;
//   абзаца «Списывается только ...» с 03.12.2026 нет.
function checkoutFillPrice() {
  const price = priceLive().replace(" ", "\u00A0");   // «11 €» не рвётся строкой
  const card = document.getElementById("plan-price-1m");
  if (card) {
    card.textContent = price || "\u00A0";
    if (price) { const s = document.createElement("span"); s.textContent = "/мес"; card.appendChild(s); }
    card.classList.toggle("is-empty", !price);
    card.hidden = false;
  }
  coFillRub();
  coBarPaint();
  coStepFill();   // цена могла приехать, когда шаг почты уже открыт
  coShortFill();
  const btn = els.btnPay;
  if (btn) {
    btn.dataset.label = payBtnLabel();
    if (!btn.disabled) btn.textContent = btn.dataset.label;
  }
  coFillCancelNote();
  const coNote = document.getElementById("co-price-notice");
  if (coNote) {
    // Прежняя цена (01.12.2026): вместо плашки подорожания - «Для тебя сохраняется 11 €».
    const nt = keptPriceOv ? "✓ Для тебя сохраняется прежняя цена: " + scPrice(keptPriceOv)
                           : priceNoticeText(publicData && publicData.price_notice);
    coNote.classList.toggle("is-kept", !!keptPriceOv);   // спокойная зелёная, не красная (01.12.2026)
    coNote.textContent = nt;
    coNote.hidden = !nt;
  }
}

// «≈ 1 230 ₽» под ценой (16.12.2026, короче с 17.12), ТОЛЬКО пояс "rub" на обычной кассе. Сумму под каждую
// цену (новую и прежнюю) считает сервер: get-public, price_rub {"13": 1220, "11": 1040}. Нет суммы - строки нет.
function coRubSum() {   // «1 220» или "": под ценой и в строке про Tribute одно число
  const p = keptPriceOv || (publicData && publicData.price);
  const n = p && publicData && publicData.price_rub ? Number(publicData.price_rub[String(Number(p.amount))]) : 0;
  return n > 0 ? String(n).replace(/\B(?=(\d{3})+$)/g, "\u00A0") : "";
}
function coFillRub() {
  const el = document.getElementById("plan-rub-1m");
  if (!el) return;
  const n = coRubSum();
  el.hidden = !n || payRegion() !== "rub" || !!coFailState();
  el.textContent = n ? "≈\u00A0" + n + "\u00A0₽" : "";
}

// Строка под первой кнопкой. В состоянии «Оплата не прошла» короче и с ценой (priceLive):
// «11 € в месяц · отключить можно в любой момент».
const CANCEL_NOTE = "Отключить автопродление можно в один клик";
function coFillCancelNote() {
  const el = document.getElementById("pay-cancel-note");
  if (!el) return;
  const f = coFailState();
  if (!f) { el.textContent = CANCEL_NOTE; return; }
  const price = priceLive().replace(" ", "\u00A0");
  if (coNotOpened(f)) { el.textContent = price ? price + " в месяц" : ""; return; }   // 02.01.2027: одна строка, только цена
  el.textContent = price ? price + " в месяц \u00B7 отключить можно в любой момент" : "Отключить можно в любой момент";
}
// Почта, которую она уже вводила перед неудачной попыткой: ставим в поле шага «Куда прислать доступ?» сразу.
function coPrefillEmail() {
  if (els.email.readOnly || normalizeEmail(els.email.value)) return;
  const e = [lastEmail(), (readPayTry() || {}).email].map(normalizeEmail).find(emailValid);
  if (e) { els.email.value = e; coEmailSync(); }
}

// ===== ШАГ «КУДА ПРИСЛАТЬ ДОСТУП?» (17.12.2026) =====
// Почту просим ПОСЛЕ нажатия кнопки оплаты: на кассе со сторис 100 из 115 увидевших её поля не коснулись.
// Кнопка способа открывает шаг на своём месте, заказ создаётся только по «Перейти к оплате» (coStepGo).
// m: wfp | tribute | lava (Минск, сразу счёт в евро) | lava_other («Резервный способ оплаты», дальше выбор валюты).
let coStep = "", coStepLast = "", coStepPushed = false, coStepSkipPop = false;
const coStepName = (m) => (m === "lava_other" ? "lava" : m);   // имя способа для счётчика
// Что она увидит на странице оплаты, одной строкой (19.12.2026). WayForPay показывает «13 EUR (637.65 UAH)», Tribute -
// евро; рубли Tribute до конца формы НЕ показывает, поэтому «спишут», а не «покажут».
function coStepNote(m) {
  if (m === "wfp") {
    const p = priceLive().replace(" ", "\u00A0");
    return "Сумма будет в гривнах" + (p ? ", банк спишет около\u00A0" + p : "");
  }
  if (m !== "tribute") return "";
  const r = payRegion();
  if (r === "") return "Откроется Tribute: подходят карты любых стран, можно платить в рублях.";
  if (r === "by") return "Откроется Tribute. Нажми «Добавить карту» и выбери страну своего банка.";   // карты не рублёвые
  const n = coRubSum();
  return "Сумма будет в евро, спишут " + (n ? "около\u00A0" + n + "\u00A0₽" : "в рублях");
}
function coStepFill() {
  const el = document.getElementById("co-step-note");
  if (!el || !coStep) return;
  const t = coStepNote(coStep);
  el.textContent = t; el.hidden = !t;
  // Подсказка про VPN под «Перейти к оплате» (22.12.2026): только Tribute в рублёвых поясах. Европа и Минск без неё.
  const v = document.getElementById("co-step-vpn");
  if (v) v.hidden = !(coStep === "tribute" && payRegion() === "rub");
  const k = document.getElementById("co-step-kept");
  if (k) { k.textContent = keptPriceOv ? "Твоя цена сохраняется: " + priceLive().replace(" ", "\u00A0") + "\u00A0/мес" : ""; k.hidden = !keptPriceOv; }
}
// Вошедшая платит без шага почты (28.12.2026): в счётчик уходит "<способ>:direct", строка «Шаг почты» таких не считает.
const coLocked = () => !!els.email && els.email.readOnly && emailValid(normalizeEmail(els.email.value));
const coD = (m) => m + (coLocked() ? ":direct" : "");
// via: "main" | "bar" - основная или нижняя кнопка (для счётчика), у других способов пусто.
const coVia = (m, via) => coD(coStepName(m)) + (via ? ":" + via : "");
function coStepOpen(m, quiet, via) {
  const box = document.getElementById("co-step"), view = els.viewCheckout;
  if (!box || !view) return;
  if (!quiet) track("pay_try", coVia(m, via));
  const was = !!coStep;
  coStep = coStepLast = m;
  clearErrors();
  coPrefillEmail(); coEmailSync(); coStepFill(); coGoFree();
  view.classList.add("co-step-on"); box.hidden = false;
  // Кадр истории: «назад» браузера и свайп закрывают шаг, а не всю кассу.
  if (!was) { try { history.pushState({ sc: "checkout", step: 1 }, "", location.href); coStepPushed = true; } catch (e) {} }
  // Фокус строго внутри нажатия, иначе iPhone не откроет клавиатуру. Почту сессии не правят - клавиатура не нужна.
  if (!els.email.readOnly) els.email.focus({ preventScroll: true });
  box.scrollIntoView({ block: "start" });
  coBarWatch();
}
// keepHistory: кадр шага уже снят («назад» браузера) или касса перерисовывается целиком.
function coStepClose(keepHistory) {
  if (!coStep) return;
  coStep = "";
  const box = document.getElementById("co-step"), view = els.viewCheckout;
  if (box) box.hidden = true;
  if (view) view.classList.remove("co-step-on");
  const hint = document.getElementById("pay-by-hint"); if (hint) hint.hidden = true;
  coGoFree();
  if (coStepPushed && !keepHistory) { coStepSkipPop = true; try { history.back(); } catch (e) { coStepSkipPop = false; } }
  coStepPushed = false;
  coBarWatch();
}
// К кнопкам: ссылка «Назад к выбору оплаты», «назад» браузера, новая цена, оплата не открылась.
function coStepBack(fromPop) {
  if (coWait && !fromPop) return;   // ждём кассу: к другому способу нельзя, вышло бы два заказа
  coStepClose(fromPop); clearErrors();
  if (coFailState()) { window.scrollTo(0, 0); return; }
  if (coLocked()) return;   // шага не было, она и так у кнопок
  const p = document.getElementById("plans"); if (p) p.scrollIntoView({ block: "center" });
}
function coGoBusy(text) { const b = coPay ? coPayBtn : document.getElementById("btn-go"); if (b) { b.disabled = true; b.textContent = text; } }
// Ждём ссылку на оплату от WayForPay (30.12.2026): касса бывает отвечает дольше 8 с. Все кнопки оплаты заняты до ответа,
// через 8 с под кнопкой строка, что надо подождать.
const WFP_ORDER_TIMEOUT_MS = 30000, CO_SLOW_MS = 8000;
let coWait = false, coSlowTm = null;
// Номер попытки: пока ответа с ссылкой не было, повторное нажатие шлёт тот же номер, и сервер открывает уже созданный заказ.
const CO_TRY_KEY = "irenabio_co_try";
let coTryMem = null;
function coTryId(email) {
  let t = coTryMem;
  try { t = JSON.parse(sessionStorage.getItem(CO_TRY_KEY) || "null") || t; } catch (e) {}
  if (!t || t.email !== email) t = { email, id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("") };
  coTryMem = t;
  try { sessionStorage.setItem(CO_TRY_KEY, JSON.stringify(t)); } catch (e) {}
  return t.id;
}
function coTryDone() { coTryMem = null; try { sessionStorage.removeItem(CO_TRY_KEY); } catch (e) {} }
function coWaitOn() {
  coWait = true;
  coPayBtns().forEach((x) => { x.disabled = true; });
  coSlowTm = setTimeout(() => {
    const b = coPay ? coPayBtn : document.getElementById("btn-go");
    if (!b) return;
    const p = document.createElement("p");
    p.id = "co-slow"; p.className = "pay-hint"; p.setAttribute("role", "status");
    p.textContent = "Касса отвечает дольше обычного, подожди немного";
    b.after(p);
  }, CO_SLOW_MS);
}
function coWaitOff() {
  coWait = false; clearTimeout(coSlowTm);
  const p = document.getElementById("co-slow"); if (p) p.remove();
}
function coGoFree() {
  if (coWait) return;
  if (coPay || coPayBtns().some((x) => x.disabled)) {
    coPay = ""; coPayBtn = null;
    coPayBtns().forEach((x) => { x.disabled = false; x.textContent = x.dataset.label; });
  }
  const b = document.getElementById("btn-go");
  if (!b) return;
  b.disabled = false; b.textContent = b.dataset.label;
  // WayForPay на айфоне и айпаде: вторая строка внутри кнопки (19.12.2026).
  if (coStep === "wfp" && isAppleMobile()) { const s = document.createElement("small"); s.textContent = "картой или Apple Pay"; b.append(" ", s); }
}
// Айпад с «сайтом для компьютера» называет себя маком: выдают касания.
function isAppleMobile() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent || "") || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
function coStepGo(via) {
  const b = document.getElementById("btn-go");
  if (!coStep || (b && b.disabled)) return;   // уже ждём заказ: второй клик дал бы второй заказ
  track("co_go", coVia(coStep, via || "main"));
  ({ wfp: goCheckoutSubmit, tribute: goTribute, lava: goLavaEuro, lava_other: goLavaCurrency })[coStep]();
}

// ОПЛАТА БЕЗ ШАГА ПОЧТЫ (28.12.2026). Вошедшая: почта из сессии, заказ создаём сразу. Гостья: прежний шаг почты.
// coPay - способ, пока ждём заказ: второе нажатие любой кнопки оплаты дало бы второй заказ.
let coPay = "", coPayBtn = null, coLeft = false;
const coPayBtns = () => ["btn-pay", "btn-pay-rub", "to-lava-currency"].map((id) => document.getElementById(id)).filter((b) => b && b.dataset.label);
async function coPress(m, via) {
  if (coPay || coWait) return;
  if (!sb || !hasStoredSession()) { coStepOpen(m, false, via); return; }
  coLeft = false; coPay = m;
  coPayBtn = m === "lava_other" ? null : document.getElementById(m === "wfp" ? "btn-pay" : m === "tribute" && !via ? "to-lava-currency" : "btn-pay-rub");
  coPayBtns().forEach((b) => { b.disabled = true; });
  if (!coLocked()) lockCheckoutEmail(await sessionEmail());   // нажала раньше, чем подставилась почта
  if (!coLocked()) { coGoFree(); coStepOpen(m, false, via); return; }   // вход протух: как гостья
  track("pay_try", coVia(m, via));
  try { await ({ wfp: goCheckoutSubmit, tribute: goTribute, lava: goLavaEuro, lava_other: goLavaCurrency })[m](); } catch (e) { showFormError(CO_FAIL_MSG); }
  if (coLeft) return;   // уходим на страницу оплаты, кнопка остаётся занятой
  coGoFree();
  if (els.viewCheckout.hidden) return;
  const err = els.formError.hidden ? "" : els.formError.textContent;
  applyCountryPay();
  if (!err) return;
  showFormError(err);
  const r = els.formError.getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) els.formError.scrollIntoView({ block: "center" });
}
// Основная кнопка кассы: "" - WayForPay (после неудачи бывает Tribute), "rub" - Tribute, "by" - Lava EUR (после неудачи Lava - Tribute).
function coMainMethod() {
  const f = coFailState(), r = payRegion();
  if (r === "") return f && f.next === "tribute" ? "tribute" : "wfp";
  return r !== "by" || (f && f.next === "tribute") ? "tribute" : "lava";
}
function coMainPay(via) {
  if (payRegion() === "") { coPress("wfp", via); return; }
  coRubPay(via);
}
function coRubPay(via) { coPress(coRubMethod(), via); }
function coRubMethod() { return payRegion() === "" ? "tribute" : coMainMethod(); }

// КОРОТКАЯ КАССА (28.12.2026): вошла, и подписка у неё уже была (дом открылся, экран «Подписка» или ответ «закончилась»).
// Гостьи и новенькие видят прежнюю кассу.
let coMember = false;
// Платила ли она картой с автопродлением: от этого зависит «Введи карту заново». Подарок, ручной доступ, разовая оплата и
// перенесённые из старого клуба без тарифа - нет. Пока ответа web-subscription нет (false) - нейтральный текст, он верен для всех.
let coCard = false;
function coPaidByCard(sub) { return !!sub && ["wayforpay", "lava", "tribute"].includes(sub.source) && sub.pay_mode !== "once" && !!sub.plan; }
function coShort() { return coMember && hasStoredSession(); }
function coWallet() { return isAppleMobile() ? "Apple\u00A0Pay" : /Android/i.test(navigator.userAgent || "") ? "Google\u00A0Pay" : ""; }
function coShortFill() {
  const view = els.viewCheckout, sub = document.getElementById("co-short-sub"), sum = document.getElementById("co-sum-note"), vpn = document.getElementById("co-vpn-note");
  if (!view || !sub || !sum || !vpn) return;
  const short = coShort(), region = payRegion(), w = coWallet(), m = coMainMethod(), direct = coLocked() && !coStep;
  view.classList.toggle("co-short", short);
  sub.hidden = !short || region !== "";
  sub.textContent = (coCard ? "Введи карту заново, той же или другой." : "Оплатить можно любой картой.") + (w ? " С\u00A0" + w + " вводить ничего не нужно." : "");
  // «Ты вошла как ...» - мелко в самый низ, на обычной кассе на прежнем месте.
  const who = document.getElementById("checkout-session"), at = short ? document.querySelector("#view-checkout .pay-docs") : document.getElementById("plans");
  if (who && at && at.nextElementSibling !== who) at.after(who);
  const first = document.getElementById(m === "wfp" ? "btn-pay" : "btn-pay-rub");
  // «Страница оплаты не открылась» (02.01.2027): под кнопкой одна строка. Про гривны, а без неё - цена (coFillCancelNote).
  const nop = coNotOpened(coFailState());
  sum.textContent = direct && (!nop || m === "wfp") ? coStepNote(m) : "";
  sum.hidden = !sum.textContent;
  view.classList.toggle("co-nopage", nop); view.classList.toggle("co-nopage-sum", nop && !sum.hidden);
  if (!sum.hidden && first.nextElementSibling !== sum) first.after(sum);
  vpn.hidden = !(direct && m === "tribute" && region === "rub");
  const last = ["co-inapp-note", "pay-sbp-note", "pay-cancel-note"].map((id) => document.getElementById(id)).find((e) => e && !e.hidden);
  if (!vpn.hidden && last && last.nextElementSibling !== vpn) last.after(vpn);
}

// ===== НИЖНЯЯ КНОПКА КАССЫ (19.12.2026) =====
// Видна, когда основной кнопки (на шаге почты - «Перейти к оплате») нет на экране целиком. Следит IntersectionObserver,
// без него нижней кнопки просто нет. Текст и «занята» повторяет за основной.
const coBar = { io: null, mo: null, main: null, off: false, busy: false, used: false, kb: 0 };   // off: основная точно не на экране
function coBarWatch() {
  if (coBar.io) coBar.io.disconnect();
  if (coBar.mo) { if (coBar.mo.takeRecords().length) coBarMirror(); coBar.mo.disconnect(); }
  coBar.off = false; coBar.busy = false; coBar.used = false;
  coBar.main = document.getElementById(coStep ? "btn-go" : payRegion() === "" ? "btn-pay" : "btn-pay-rub");
  coBarPaint(); coBarSync();
  if (!coBar.main || typeof IntersectionObserver !== "function") return;
  coBar.io = new IntersectionObserver((es) => {
    const e = es[es.length - 1];
    coBar.off = e.boundingClientRect.height > 0 && e.intersectionRatio < 0.99;   // высота 0 - кнопка спрятана, а не за краем
    coBarSync();
  }, { threshold: [0, 0.99, 1] });
  coBar.io.observe(coBar.main);
  coBar.mo = new MutationObserver(coBarMirror);
  coBar.mo.observe(coBar.main, { childList: true, attributes: true, attributeFilter: ["disabled"] });
}
function coBarMirror() {
  const was = coBar.busy;
  coBar.busy = coBar.main.disabled;
  coBarPaint();
  // Нажала внизу, а оплата не открылась: ошибка и новая цена стоят у поля, показываем их.
  if (was && !coBar.busy && coBar.used && coStep) { coBar.used = false; document.getElementById("co-step").scrollIntoView({ block: "start" }); }
}
function coBarPaint() {
  const b = document.getElementById("co-bar-btn"), m = coBar.main;
  if (!b || !m) return;
  b.disabled = m.disabled;
  b.replaceChildren(...[...m.childNodes].map((n) => n.cloneNode(true)));
  // Цена - только у кнопок способа. В рублёвых поясах «13 €» рядом с «в рублях» сбивала бы.
  const price = !coStep && !m.disabled && payRegion() !== "rub" ? priceLive().replace(" ", "\u00A0") : "";
  if (price) b.append(" \u00B7 " + price);
}
// Клавиатура открыта = поле почты в фокусе на телефоне. Андроид умеет убрать клавиатуру, не снимая фокус: тогда
// окно вернулось к полной высоте, и кнопка снова нужна (coBar.kb: 1 - клавиатура была видна, 2 - её убрали).
function coKeyboard() {
  return document.activeElement === els.email && !els.email.readOnly && coBar.kb !== 2
    && !!window.matchMedia && matchMedia("(pointer: coarse)").matches;
}
function coBarSync() {
  const el = document.getElementById("co-bar"), view = els.viewCheckout;
  if (!el || !view) return;
  const on = coBar.off && !view.hidden && !view.classList.contains("co-fail") && !coKeyboard();
  el.classList.toggle("is-on", on);
  if (on) track("co_bar_show", "", true);
}
(function coBarWire() {
  const b = document.getElementById("co-bar-btn");
  if (!b) return;
  b.addEventListener("click", () => {
    if (!document.getElementById("co-bar").classList.contains("is-on")) return;   // уже гаснет: второе касание подряд
    if (coStep) { coBar.used = true; coStepGo("bar"); } else coMainPay("bar");
  });
  els.email.addEventListener("focus", () => { coBar.kb = 0; coBarSync(); });
  els.email.addEventListener("blur", coBarSync);
  const vv = window.visualViewport;
  if (!vv) return;
  let full = 0, width = 0;
  vv.addEventListener("resize", () => {
    if (vv.width !== width) { width = vv.width; full = 0; }   // повернула телефон
    full = Math.max(full, vv.height, coBar.kb ? 0 : window.innerHeight);
    if (vv.height < full - 120) coBar.kb = 1; else if (coBar.kb === 1) coBar.kb = 2;
    coBarSync();
  });
})();

// --- email ---
// Пробелов в адресе не бывает, в том числе невидимых из вставленного текста: убираем сами, без ошибки (19.12.2026).
const EMAIL_SPACES = /[\s\u200B-\u200D\u2060\uFEFF]+/g;
function normalizeEmail(raw) {
  return String(raw || "").replace(EMAIL_SPACES, "").toLowerCase();
}
// Последняя почта, введённая на этом устройстве (касса, вход): касса подставит её сама. Выход из аккаунта стирает.
const LAST_EMAIL_KEY = "irenabio_last_email";
function rememberEmail(raw) {
  const e = normalizeEmail(raw);
  try { if (emailValid(e)) localStorage.setItem(LAST_EMAIL_KEY, e); } catch (x) {}
}
function forgetEmail() { try { localStorage.removeItem(LAST_EMAIL_KEY); } catch (x) {} }
function lastEmail() { try { return localStorage.getItem(LAST_EMAIL_KEY) || ""; } catch (x) { return ""; } }
// ASCII-подмножество. Прежний /^[^\s@]+@[^\s@]+\.[^\s@]+$/ пропускал КИРИЛЛИЦУ, а Lava такой
// адрес отбивает (400 "does not match email format") - женщина доходила до экрана оплаты и
// упиралась в тупик. WayForPay при этом тот же адрес принимает, то есть платёжки расходились.
// Разрешены НАМЕРЕННО: плюс-адресация (anna+irena@), поддомены, дефисы в домене, точки в
// локальной части. Правил про подряд идущие точки СОЗНАТЕЛЬНО нет: лишний отказ на экране
// оплаты дороже пропущенного адреса. Зеркала - normalizeEmail в create-lava-invoice и
// create-checkout; расходиться им нельзя, иначе сервер снова окажется слабее клиента.
function emailValid(email) {
  return email.length >= 6 && email.length <= 254
    && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(email);
}

// Почта на чекауте вводится ОДИН раз. Возвращает нормализованный адрес или null (с показанной
// ошибкой). Защита от опечатки в домене - coTypoFor. Не срезать её, не заменив равноценной:
// почта это единственный ключ к аккаунту (коммент у #co-typo).
// Счётчик: pay_try - нажата кнопка оплаты (coStepOpen), co_go - «Перейти к оплате», отказ проверки почты -
// email_bad, pay_click - «Перейти к оплате» с верной почтой.
function readCheckoutEmail(method) {
  const email = normalizeEmail(els.email.value);
  if (els.email.value.toLowerCase() !== email) els.email.value = email;
  if (!emailValid(email)) {
    const why = emailBadWhy(email);
    if (method) track("email_bad", method + ":" + why);
    coTypoPaint(coTypoFor(els.email.value));   // «anna@gmail»: рядом с ошибкой сразу и подсказка
    showEmailError(why === "empty" ? CO_EMAIL_EMPTY : CO_EMAIL_HINT);
    const r = els.email.getBoundingClientRect();   // с нижней кнопки поле бывает далеко за краем
    if (r.top < 0 || r.bottom > window.innerHeight) document.getElementById("co-step").scrollIntoView({ block: "start" });
    els.email.focus(); return null;
  }
  rememberEmail(email);
  return email;
}
// Причина отказа для счётчика (17.12.2026), d = способ:причина. Сам адрес не отправляем.
// bad_input: браузер не отдаёт значение поля type=email, для нас оно выглядит пустым.
function emailBadWhy(e) {
  if (!e) return els.email.validity && els.email.validity.badInput ? "bad_input" : "empty";
  if (/\s/.test(e)) return "space";
  if (/[^\x21-\x7e]/.test(e)) return "nonlatin";
  if (!e.includes("@")) return "no_at";
  return /@.+\.[a-z]{2,}$/.test(e) ? "other" : "domain";
}

// ОПЕЧАТКА В ДОМЕНЕ (19.12.2026, вместо крупного повтора адреса): «Может, gmail.com? Исправить» под полем.
const CO_DOMAINS = ["gmail.com", "mail.ru", "yandex.ru", "ya.ru", "icloud.com", "ukr.net", "outlook.com", "hotmail.com",
  "yahoo.com", "rambler.ru", "bk.ru", "inbox.ru", "list.ru", "i.ua", "meta.ua"];
// Настоящие почты, похожие на частые: о них молчим.
const CO_DOMAINS_OK = new Set(["mail.com", "email.com", "ymail.com", "gmx.com", "mail.ua", "mail.by", "mail.kz", "mail.de", "mail.ee",
  "email.ua", "inbox.lv", "inbox.lt", "inbox.eu", "inbox.com", "yandex.com", "yandex.by", "yandex.kz", "yandex.ua", "yandex.eu", "rambler.ua"]);
// Сколько правок между строками: замена, пропуск, лишняя буква, две соседние местами.
function editDist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    const c = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
// Домен, который она, похоже, имела в виду, или "". Адрес сессии не правят, там опечатки нет.
function coTypoFor(raw) {
  const e = normalizeEmail(raw), at = e.lastIndexOf("@"), dom = e.slice(at + 1);
  if (at < 1 || !dom || els.email.readOnly || CO_DOMAINS.includes(dom) || CO_DOMAINS_OK.has(dom)) return "";
  const dot = dom.indexOf("."), name = dot < 0 ? dom : dom.slice(0, dot), tld = dot < 0 ? "" : dom.slice(dot + 1);
  let best = "", bestN = 9;
  for (const x of CO_DOMAINS) {
    const [xn, xt] = x.split(".");
    let n;
    if (name === xn) {
      // Имя верное, хвост нет. У gmail и icloud хвост один на весь мир; у yahoo, outlook и других есть свои в разных странах.
      n = !tld || xn === "gmail" || xn === "icloud" ? 0 : editDist(tld, xt);
      if (n > 1) continue;
    } else {
      n = editDist(dom, x);
      if (n > (x.length < 7 ? 0 : x.length < 9 ? 1 : 2)) continue;   // короткие (ya.ru, i.ua) похожи на слишком многое
    }
    if (n < bestN) { best = x; bestN = n; }
  }
  return best;
}
let coTypoTimer = 0;
function coTypoPaint(dom) {
  clearTimeout(coTypoTimer);
  const el = document.getElementById("co-typo"), b = document.getElementById("co-typo-dom");
  if (!el || !b) return;
  const show = !!dom && !!coStep;
  b.textContent = show ? dom : ""; el.hidden = !show;
  coHintSync();
  if (show) track("co_typo", coStepName(coStep), true);   // ни адреса, ни домена в счётчик не шлём
}
// Пока печатает, ждём паузу: иначе подсказка мигала бы на каждой букве. «gmail.co» - начало «gmail.com», ждём дольше.
function coTypoTyping(e) {
  const dom = coTypoFor(els.email.value), b = document.getElementById("co-typo-dom");
  if (b && dom && b.textContent === dom) { clearTimeout(coTypoTimer); return; }
  coTypoPaint("");
  if (!dom) return;
  const typed = /^(insertText|insertCompositionText|delete)/.test((e && e.inputType) || "");
  if (!typed) { coTypoPaint(dom); return; }   // вставила или подставил браузер
  const v = normalizeEmail(els.email.value), part = v.slice(v.lastIndexOf("@") + 1);
  coTypoTimer = setTimeout(() => coTypoPaint(coTypoFor(els.email.value)), CO_DOMAINS.some((x) => x.startsWith(part)) ? 1500 : 400);
}
function coTypoFix() {
  const dom = coTypoFor(els.email.value), v = els.email.value.replace(EMAIL_SPACES, "");
  if (!dom) { coTypoPaint(""); return; }
  els.email.value = v.slice(0, v.lastIndexOf("@") + 1) + dom;
  track("co_typo_fix", coStepName(coStep), true);
  showEmailError(""); coTypoPaint("");
  if (emailValid(normalizeEmail(els.email.value))) track("co_email", "", true);
}
// Почту поставил код, а не она: сверить сразу.
function coEmailSync() { coTypoPaint(coTypoFor(els.email.value)); }
// «На неё придёт доступ» видна, пока адреса нет и под полем нет другой строки о нём. У «Оплатить картой» и
// рублей под полем одна строка, про сумму.
function coHintSync() {
  const hint = document.getElementById("email-hint"), typo = document.getElementById("co-typo");
  if (!hint) return;
  const ok = emailValid(normalizeEmail(els.email.value)) && !els.email.readOnly;
  const oneLine = coStep === "wfp" || (coStep === "tribute" && payRegion() === "rub");
  hint.hidden = oneLine || ok || !els.emailError.hidden || !!(typo && !typo.hidden);
}

// --- сообщения об ошибке ---
function showEmailError(msg) {
  // Почта из сессии, поправить её здесь нельзя: ошибка стоит под кнопками (28.12.2026).
  if (msg && coLocked()) { showFormError("Платёжная система не приняла твою почту. Напиши нам: " + SUPPORT.email + ", поможем оплатить."); return; }
  // Ошибка почты, а шаг закрыт (Lava вернула на кассу): открываем шаг, иначе ошибку не к чему приложить.
  if (msg && !coStep) coStepOpen(coStepLast || "lava_other", true);
  els.emailError.textContent = msg || "";
  els.emailError.hidden = !msg;
  coHintSync();
}
function showFormError(msg) {
  els.formError.textContent = msg || "";
  els.formError.hidden = !msg;
}
function clearErrors() {
  showEmailError("");
  showFormError("");
}
const EMAIL_HINT = "Проверьте адрес почты. Пример: ваша@почта.com";
const RATE_MSG = "Слишком много попыток. Подождите минуту и попробуйте снова.";
// Касса на «ты» (26.11.2026). Экраны входа, сброса и остальное пока на «вы», их строки выше не трогаем.
const CO_EMAIL_HINT = "Проверь адрес почты. Пример: твоя@почта.com";
const CO_EMAIL_EMPTY = "Впиши свою почту, на неё придёт доступ";   // поле пустое (17.12.2026)
const CO_EMAIL_PAY_HINT = "Проверь адрес почты - платёжная система его не приняла. Пример: твоя@почта.com";
const CO_RATE_MSG = "Слишком много попыток. Подожди минуту и попробуй снова.";
const CO_FAIL_MSG = "Не удалось открыть оплату. Попробуй ещё раз.";
const CO_NET_MSG = "Не удалось связаться с сервером. Проверь интернет и попробуй ещё раз.";
const CO_SRV_MSG = "Что-то сломалось на нашей стороне. Попробуй через минуту, а если повторится - напиши нам.";
function coNetMsg(r) { return netMsg(r) === SRV_MSG ? CO_SRV_MSG : CO_NET_MSG; }
const NET_MSG = "Не удалось связаться с сервером. Проверьте интернет и попробуйте ещё раз.";
// 5xx - это НЕ обрыв связи: сервер ответил, просто сломался на нашей стороне. Совет "проверьте
// интернет" в этом случае отправляет женщину чинить исправный вайфай, а на экране оплаты ещё и
// прячет настоящую причину (28.08: отказ Lava по почте приехал 502 и прочитался как проблема
// со связью). Различаем по reason, который sbFetch кладёт рядом со state.
// ⚠️ isConnectionReason НЕ ТРОГАЕМ: на нём висят ретраи и пересмотр маршрута, и 5xx там
// действительно ретраибелен. Здесь меняется ТОЛЬКО текст для человека.
const SRV_MSG = "Что-то сломалось на нашей стороне. Попробуйте через минуту, а если повторится - напишите нам.";
function netMsg(r) {
  return (r && typeof r.reason === "string" && r.reason.indexOf("error_5") === 0) ? SRV_MSG : NET_MSG;
}

// ===================== СЕТЕВОЙ СЛОЙ: sbFetch =====================
// Единая обёртка над ВСЕМИ обращениями к Supabase. Логика перенесена из мини-аппов
// (Desktop/biohack/public/tg-auth.js): isConnectionReason + RETRY_DELAYS_MS.
// Зачем: доступность Supabase из РФ/РБ плавает. Раньше обрыв связи был неотличим от
// "подписки нет" -> платящая подписчица видела чекаут и могла заплатить второй раз.
//
// Состояния результата (СЕТЕВЫХ - три, как в задаче):
//   ok          - сервер ответил 2xx
//   denied      - сервер ответил 401/403: доступа реально нет, повтор не поможет
//   unreachable - вердикта НЕ было: таймаут, отказ fetch, DNS/TLS, 5xx
// Плюс четвёртая корзина, НЕ сетевая:
//   error       - сервер ответил, но это бизнес-ошибка (400 валидация, 429 лимит).
//                 Нужна, иначе 429 пришлось бы объявить либо denied (ложное "доступа
//                 нет"), либо unreachable (ложный экран связи) - оба варианта врут.
const SB_MAX_ATTEMPTS = 3;
const SB_RETRY_DELAYS_MS = [1000, 2000];   // паузы перед попытками 2 и 3 (как в tg-auth.js)

function sbSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Перенесено из tg-auth.js без изменений. "network_error" и любой "error_5xx" для
// человека одно и то же: сервер не дал вердикта, совет одинаковый.
function isConnectionReason(reason) {
  if (reason === "network_error") return true;
  // error_500 / error_502 / error_503 ... - сервер жив, но сломался.
  if (typeof reason === "string" && reason.indexOf("error_5") === 0) return true;
  return false;
}

// Одна попытка с таймаутом. Отдаёт {res, data} либо бросает строку-причину.
// timeoutMs - свой срок для заведомо долгих вызовов (счёт СБП у Lava ~7 с), иначе SB_TIMEOUT_MS.
async function sbFetchOnce(url, options, timeoutMs) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), timeoutMs || SB_TIMEOUT_MS);
  try {
    const res = await fetch(url, Object.assign({}, options || {}, { signal: ctrl.signal }));
    if (res.status >= 500) throw "error_" + res.status;   // вердикта нет -> ретраибельно
    let data = {};
    try { data = await res.json(); } catch { data = {}; }
    return { res, data };
  } catch (e) {
    if (typeof e === "string") throw e;   // уже классифицировано выше
    throw "network_error";                // abort по таймауту, отказ fetch, DNS, TLS
  } finally {
    clearTimeout(tm);
  }
}

// Главная обёртка. Никогда не бросает - всегда возвращает объект с полем state.
// opts.retry=true разрешён ТОЛЬКО для чтения и идемпотентного (см. список в шапке коммита).
async function sbFetch(url, options, opts) {
  await ensureRoute();
  const attempts = (opts && opts.retry) ? SB_MAX_ATTEMPTS : 1;
  const onAttempt = opts && opts.onAttempt;
  const timeoutMs = opts && opts.timeoutMs;
  let lastReason = "network_error";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (onAttempt) { try { onAttempt(attempt, attempts); } catch (e) {} }
    try {
      const r = await sbFetchOnce(routeUrl(url), options, timeoutMs);
      if (r.res.ok) return { state: "ok", res: r.res, data: r.data, status: r.res.status };
      if (r.res.status === 401 || r.res.status === 403) {
        return { state: "denied", res: r.res, data: r.data, status: r.res.status };
      }
      return { state: "error", res: r.res, data: r.data, status: r.res.status };
    } catch (reason) {
      lastReason = reason;
      if (!isConnectionReason(reason)) return { state: "error", data: {}, status: 0, reason };
      if (attempt < attempts) await sbSleep(SB_RETRY_DELAYS_MS[attempt - 1]);
    }
  }
  console.warn("sbFetch unreachable:", url, lastReason);
  // Маршрут пересматриваем ВСЕГДА: следующие вызовы уйдут по живому пути.
  // А сам запрос повторяем на новом маршруте ТОЛЬКО если вызов уже объявлен идемпотентным
  // (opts.retry) и маршрут реально сменился. Ровно один раз: во вложенном вызове retry:false,
  // поэтому второй пересылки быть не может. Для неидемпотентных вызовов (создание оплаты)
  // пересылки нет ни в одном сценарии.
  const usedRoute = sbRoute;
  routeFailed(usedRoute);                     // память значит "работал", а не "навсегда"
  const routeAfter = await ensureRoute(true);
  if (routeAfter !== usedRoute && opts && opts.retry) {
    return sbFetch(url, options, { retry: false, onAttempt: onAttempt, timeoutMs: timeoutMs });
  }
  return { state: "unreachable", data: {}, status: 0, reason: lastReason };
}

// supabase-js на обрыве связи часто НЕ бросает, а ВОЗВРАЩАЕТ error (AuthRetryableFetchError,
// status 0/5xx). Без этой проверки обрыв на входе выглядел бы как "неверная почта или пароль" -
// то есть человека отправляли бы менять правильный пароль.
function isAuthNetworkError(err) {
  if (!err) return false;
  if (typeof err.status === "number" && err.status >= 500) return true;
  if (typeof err.status === "number" && err.status !== 0) return false;
  const n = String(err.name || "");
  const m = String(err.message || "");
  if (n.indexOf("AuthRetryableFetchError") === 0) return true;
  return /fetch|network|aborted|abort|timeout/i.test(m);
}

// Сессия supabase-js с той же классификацией. getSession обычно читает localStorage
// БЕЗ сети; в сеть он идёт только когда токен протух и нужен refresh - вот там и
// возможен обрыв. Отличаем "сессии нет" от "не смогли обновить".
//   ok          - сессия есть, token отдан
//   denied      - сохранённой сессии нет вовсе (человек не залогинен)
//   unreachable - сессия сохранена, но обновить её не вышло из-за связи
function hasStoredSession() {
  try { return !!localStorage.getItem("sb-" + PROJECT_REF + "-auth-token"); } catch (e) { return false; }
}
// Почта из входа - сразу при загрузке: протухший вход supabase-js стирает сам, и касса осталась бы без её адреса.
try { rememberEmail(JSON.parse(localStorage.getItem("sb-" + PROJECT_REF + "-auth-token")).user.email); } catch (e) {}
// Гонка промиса с таймером. Промис не отменяется (его некому отменять), но ждать
// его дольше срока мы перестаём.
const SESSION_TIMEOUT_MS = 8000;
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("session_timeout")), ms)),
  ]);
}

async function getSessionState(opts) {
  if (!sb) return { state: "denied", token: null };
  const stored = hasStoredSession();
  const attempts = (opts && opts.retry) ? SB_MAX_ATTEMPTS : 1;
  const onAttempt = opts && opts.onAttempt;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (onAttempt) { try { onAttempt(attempt, attempts); } catch (e) {} }
    try {
      // ⚠ ТАЙМАУТ ОБЯЗАТЕЛЕН. У sb.auth.getSession() своего таймаута НЕТ, и после
      // возврата Назад из другой вкладки (bfcache) он умеет не резолвиться вовсе:
      // страницу восстановили, запрос обновления токена был оборван, внутренний
      // замок supabase-js остался занятым. Без гонки с таймером женщина навсегда
      // застывала на "Проверяем доступ, попытка 1 из 3" - найдено 21.09.2026.
      // Промах таймера трактуем как обрыв связи: дальше сработает ретрай, а после
      // последней попытки - экран связи (у подписчицы) или витрина (у гостьи).
      const { data, error } = await withTimeout(sb.auth.getSession(), SESSION_TIMEOUT_MS);
      const token = data && data.session ? data.session.access_token : null;
      if (token) return { state: "ok", token };
      // токена нет: либо человек не залогинен, либо refresh не дошёл до сервера
      if (!stored) return { state: "denied", token: null };
      if (error) {
        if (attempt < attempts) { await sbSleep(SB_RETRY_DELAYS_MS[attempt - 1]); continue; }
        return { state: "unreachable", token: null };
      }
      // сохранённый токен есть, ошибки нет, сессии нет -> она честно истекла
      return { state: "denied", token: null };
    } catch (e) {
      if (!stored) return { state: "denied", token: null };
      if (attempt < attempts) { await sbSleep(SB_RETRY_DELAYS_MS[attempt - 1]); continue; }
      return { state: "unreachable", token: null };
    }
  }
  return { state: "unreachable", token: null };
}

// Видимый статус на каркасе дома, пока идут попытки. Без него человек смотрит в пустой
// каркас до ~27 секунд и уходит раньше, чем отработает ретрай.
function homeProgress(attempt, total) {
  if (homeEls && homeEls.loading) {
    homeEls.loading.textContent = "Проверяем доступ, попытка " + attempt + " из " + total;
  }
}

// ===================== ЭКРАН «НЕ ПОЛУЧИЛОСЬ ПОДКЛЮЧИТЬСЯ» =====================
// Показывается там, где раньше молча уходили в чекаут или в общий catch.
// Кнопка «Повторить» вызывает то действие, которое не прошло.
let connRetryFn = null;
// Подсказка про VPN - ВТОРЫМ шагом: главный текст остаётся нейтральным, а совет
// появляется только после того, как «Повторить» уже не помогло. Флаг сбрасывается
// перезагрузкой страницы (по факту - удачным входом, дальше экран не показывается).
let connRetryUsed = false;
function showConnection(retryFn) {
  payBackClose();
  track("conn_screen");
  connRetryFn = typeof retryFn === "function" ? retryFn : null;
  hidePayFlowExtra();
  hideEntryViews();
  hideContentViews();
  if (siteHeader) siteHeader.hidden = false;
  if (siteFooter) siteFooter.hidden = false;
  els.viewCheckout.hidden = true;
  els.viewPassword.hidden = true;
  els.viewAccess.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
  const btn = document.getElementById("conn-retry");
  if (btn) { btn.disabled = false; btn.textContent = "Повторить"; }
  // Контакты из единой константы SUPPORT, как на остальных экранах.
  const support = document.getElementById("conn-support");
  if (support) support.innerHTML = "Не проходит совсем? Напишите нам: " + supportContactsHtml();
  const vpn = document.getElementById("conn-vpn");
  if (vpn) vpn.hidden = !connRetryUsed;
  const v = document.getElementById("view-connection");
  if (v) v.hidden = false;
  window.scrollTo(0, 0);
}
function hideConnection() {
  const v = document.getElementById("view-connection");
  if (v) v.hidden = true;
}
(function wireConnection() {
  const btn = document.getElementById("conn-retry");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true; btn.textContent = "Пробуем...";
    connRetryUsed = true;   // следующий показ экрана уже с подсказкой про VPN
    const fn = connRetryFn;
    hideConnection();
    if (fn) await fn();
    else await routeHomeOrCheckout();
  });
})();

// ===================== НОВЫЙ ПОТОК ОПЛАТЫ (экраны 2/3/4 + заглушка вкладки + опрос) =====================
let payPollTimer = null, payPollStart = 0;
const PAY_POLL_INTERVAL_MS = 4000;
const PAY_POLL_MAX_MS = 15 * 60 * 1000;

// Спрятать экраны 2/3/4 + заглушку вкладки оплаты + остановить опрос.
function hidePayFlowExtra() {
  if (els.viewLavaCurrency) els.viewLavaCurrency.hidden = true;
  if (els.viewPayWait) els.viewPayWait.hidden = true;
  if (els.viewPayTabReturn) els.viewPayTabReturn.hidden = true;
  // Экран подписки гасился ТОЛЬКО через hideContentViews, а его не зовут ни showStart,
  // ни showCheckout, ни showHomeShell, ни экраны оплаты. Из-за этого подписка оставалась
  // видимой ПОД ними и экраны накладывались друг на друга (поймано аудитом переходов).
  // Здесь - самая широкая точка: hidePayFlowExtra зовут все переходы входа и оплаты.
  const vsub = document.getElementById("view-subscription"); if (vsub) vsub.hidden = true;
  hideProfile();
  stopPayPoll();
}
// Базовое состояние экранов "колонки" (шапка/футер видны, контентные экраны скрыты).
function hideCoreViews() {
  hideEntryViews();
  // Шапку СКРЫВАЕМ: hideCoreViews обслуживает только экраны платёжного пути (валюта,
  // уход в платёжку, ожидание оплаты). Раньше она здесь показывалась, и шапка от старого
  // дизайна возвращалась ровно там, где её быть не должно.
  if (siteHeader) siteHeader.hidden = true;
  if (siteFooter) siteFooter.hidden = true;
  els.viewCheckout.hidden = true;
  if (els.viewHome) els.viewHome.hidden = true;
  els.viewPassword.hidden = true;
  els.viewAccess.hidden = true;
}

// --- экран 1 -> WFP: своя returnUrl -> редирект в ЭТОЙ вкладке, БЕЗ экрана 3 и новой вкладки.
// WFP вернётся по returnUrl -> ?paid=1&order= -> enterPaymentReturn (пароль). ---
async function goCheckoutSubmit() {
  clearErrors();
  const email = readCheckoutEmail("wfp");
  if (!email) return;
  state.method = "wayforpay";
  state.email = email;
  track("pay_click", coD("wfp"));
  clearLavaReturn();   // WFP не использует stash; чистим, чтобы бут на возврате не ушёл в заглушку
  coGoBusy("Открываем оплату...");
  coWaitOn();
  // БЕЗ автоповтора: повтор создаст второй заказ. Повторяет человек кнопкой.
  const r = await sbFetch(CREATE_CHECKOUT_URL, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, plan: state.plan, method: "wayforpay", shown_amount: shownAmount(), try_id: coTryId(email), ...orderMark() }),
  }, { timeoutMs: WFP_ORDER_TIMEOUT_MS });
  coWaitOff();
  const data = r.data || {};
  if (r.state !== "unreachable") coTryDone();
  // Первый счёт она уже оплатила по письму кассы: второй раз платить не даём, открываем как возврат с оплаты.
  if (data.error === "already_paid" && data.orderReference) {
    window.location.href = location.pathname + "?paid=1&order=" + encodeURIComponent(data.orderReference); return;
  }
  if (els.viewCheckout.hidden) { coGoFree(); return; }   // ушла с кассы, пока ждали: на оплату не уводим
  if (r.state === "ok" && data.ok && data.invoiceUrl) {
    markPayTry("wfp", "left", { order: data.orderReference || "", email });
    payLeave("wfp"); window.location.href = data.invoiceUrl; return;
  }
  coGoFree();
  if (onPriceChanged(data)) return;
  track("pay_error", r.state === "unreachable" ? "net" : String(data.error || r.status || "x"));
  // Ошибка почты - не неудача способа оплаты: её исправляют в поле, кнопки не меняем.
  const emailIssue = data.error === "invalid_email_domain" || (r.status === 400 && data.error !== "payment_init_failed") || data.error === "invalid_email";
  // Не открылась оплата: назад к кнопкам, первой там может стать другой способ. Ошибка почты и 429 - остаёмся на шаге.
  if (!emailIssue && r.status !== 429) { markPayTry("wfp", r.state === "unreachable" ? "no_page" : "pay_error", { email }); coStepBack(); }
  // Вне рублёвых поясов и Минска всё сказано в заголовке «Страница оплаты не открылась».
  if (r.state === "unreachable") { if (payRegion() !== "") showFormError(coNetMsg(r)); }
  else if (r.status === 429) showFormError(CO_RATE_MSG);
  // Домен не принимает почту (проверка MX на сервере) - это почти всегда опечатка в домене.
  else if (data.error === "invalid_email_domain") showEmailError("Проверь адрес: домен не принимает почту. Опечатка?");
  // payment_init_failed разбираем ДО общего 400: отказ платёжки приезжает как 400 (был 502),
  // и без этой строки женщина увидела бы "проверьте почту" на проблему с подписью мерчанта.
  else if (data.error === "payment_init_failed") showFormError(CO_FAIL_MSG);
  else if (r.status === 400 || data.error === "invalid_email") showEmailError(CO_EMAIL_HINT);
  else showFormError(CO_FAIL_MSG);
  applyCountryPay();   // после pay_error первой кнопкой может стать Tribute, подписи обновит она же
}
// Беларусь (05.10.2026): у WayForPay карты Беларуси заблокированы (отказ 1135).
// Страну берём по часовому поясу устройства: до edge-функций заголовок страны не доходит
// (проверено 05.10, приходит только IP), а пояс не меняется ни от VPN, ни от нашего прокси.
// Europe/Minsk (08.10.2026, ответ поддержки Lava): в рублях Lava принимает ТОЛЬКО карты «Мир» и
// СБП, Visa и Mastercard других стран в рублях не проходят (отказы 11.09 - белорусские Visa,
// 28.09 - казахстанские). Поэтому Беларуси одна кнопка «Оплатить в евро»: сразу счёт Lava в EUR,
// без экрана выбора, со строкой «Карты Беларуси: оплата в евро». WayForPay не показываем (1135),
// рубли тоже. Любой другой пояс -> касса как была.
// Пояса, где обычно платят рублёвыми картами (07.10.2026): так же рубли первыми, но «в рублях
// или по СБП» и без строки про карты. Повод: 06.10 две женщины нажали главную «Оплатить»
// (WayForPay) и ушли с формы, не введя карту (1124), одна потом пошла в СБП.
// Название страны в текстах не пишем.
const RUB_FIRST_TIMEZONES = new Set([
  "Europe/Kaliningrad", "Europe/Moscow", "Europe/Simferopol", "Europe/Kirov", "Europe/Volgograd",
  "Europe/Astrakhan", "Europe/Saratov", "Europe/Ulyanovsk", "Europe/Samara",
  "Asia/Yekaterinburg", "Asia/Omsk", "Asia/Novosibirsk", "Asia/Barnaul", "Asia/Tomsk",
  "Asia/Novokuznetsk", "Asia/Krasnoyarsk", "Asia/Irkutsk", "Asia/Chita", "Asia/Yakutsk",
  "Asia/Khandyga", "Asia/Vladivostok", "Asia/Ust-Nera", "Asia/Magadan", "Asia/Sakhalin",
  "Asia/Srednekolymsk", "Asia/Kamchatka", "Asia/Anadyr", "W-SU",
]);
// "by" | "rub" | "" - только для порядка и состава кнопок кассы.
function payRegion() {
  let tz = "";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; }
  if (tz === "Europe/Minsk") return "by";
  return RUB_FIRST_TIMEZONES.has(tz) ? "rub" : "";
}
// TRIBUTE (11.10.2026, решение владельца): рубли и СБП с автопродлением теперь через Tribute.
//   "rub": первой «Оплатить картой в рублях» (Tribute), WayForPay не показываем. Ссылки на Lava
//          нет (18.10.2026): в рублях Lava за всё время не провела ни одной настоящей оплаты.
//   "":    первой WayForPay, второй «Другой способ оплаты» (Tribute), Lava тихой ссылкой.
//   "by":  как было: одна кнопка «Оплатить в евро» сразу в Lava EUR (перевод на Tribute после
//          живой оплаты белорусской картой).
// 26.11.2026, остальные пояса после неудачной попытки - отдельное состояние «Оплата не прошла»
// (coFailState): «Назад», заголовок, «Попробуй другим способом», почта, ОДНА кнопка (после WayForPay -
// Tribute «Оплатить картой или по СБП», после Tribute - WayForPay «Оплатить картой»), под ней
// цена и «отключить можно в любой момент», внизу «Оферта · Возврат», а когда не прошли оба
// способа, ещё «Резервный способ оплаты» в той же строке. "rub" и "by" метка не меняет.
// Европа, экран «Оплата не прошла» (03.12.2026, тексты владельца). Дело в стране банка, выпустившего карту, а не в
// стране женщины (карта ether.fi из Европы, банк в Пуэрто-Рико).
const EU_BLOCKED_NOTE = "Эту карту выпустил банк из страны, с которой этот способ оплаты не работает. Оплати по-другому:";
const EU_TRIBUTE_LABEL = "Оплатить картой через другой сервис";
// Заголовок кассы (04.12.2026): в отсрочке (status grace) она не «открывает» приложение, а продлевает
// подписку. Признак берётся из web-subscription (экран подписки, loadKeptPrice) и из ?renew=1 в grace.
// Гостья и обычная покупательница видят обычное «Открой доступ к приложению» (16.12.2026).
let coSubGrace = false;
function coTitleText(fail) {
  const f = fail && coFailState();
  return coNotOpened(f) ? "Страница оплаты не открылась" : fail ? "Оплата не прошла" : coSubGrace || coShort() ? "Продли подписку" : "Открой доступ к приложению";
}
function setCoSubGrace(on) {
  coSubGrace = !!on;
  const view = els.viewCheckout, title = document.getElementById("co-title");
  if (title && view && !view.hidden) title.textContent = coTitleText(view.classList.contains("co-fail"));
}
function applyCountryPay() {
  const region = payRegion();
  const rubFirst = region !== "";
  const fail = coFailState();
  // Прежняя цена из метки попытки (02.12.2026): гостья после возврата с оплаты. Вошедшей её перезапишет
  // loadKeptPrice по ответу сервера.
  if (fail && fail.t.kept && !keptPriceOv) { setKeptPrice(fail.t.kept); checkoutFillPrice(); }
  const view = els.viewCheckout;
  const wasFail = !!view && view.classList.contains("co-fail");
  if (view) view.classList.toggle("co-fail", !!fail);
  // Европа (03.12.2026): retry - WayForPay ещё раз первой, Tribute второй с обводкой; blocked - отказ 1135,
  // строка про банк карты над кнопкой Tribute. Только пояса вне "rub" и "by".
  const euRetry = !!fail && !fail.by && !!fail.retry;
  const euBlocked = !!fail && !fail.by && fail.next === "tribute" && fail.t.method === "wfp" && fail.t.blocked === true;
  // Россия (03.12.2026): после неудачи Tribute тот же экран, одна кнопка Tribute «Оплатить картой», строка про СБП.
  const rubFail = !!fail && !!fail.rub;
  if (view) {
    view.classList.toggle("co-fail-retry", euRetry); view.classList.toggle("co-fail-blocked", euBlocked);
    view.classList.toggle("co-fail-rub", rubFail);
  }
  const sub = document.getElementById("co-fail-sub");
  if (sub) sub.hidden = !!(fail && fail.noPage);   // «Попробовать ещё раз» уже написано на кнопке (02.01.2027)
  if (sub) sub.textContent = rubFail ? "Попробуй ещё раз картой"
    : euRetry ? "Попробуй ещё раз или другим способом" : "Попробуй другим способом";
  if (fail && !wasFail) showFormError("");   // заголовок уже говорит «не прошла»
  const tributeFirst = rubFirst || !!(fail && fail.next === "tribute");
  const title = document.getElementById("co-title");
  if (title) title.textContent = coTitleText(!!fail);
  const back = document.getElementById("checkout-back");
  if (back) back.hidden = fail ? false : !checkoutBackTo;   // в состоянии неудачи «Назад» ведёт на обычную кассу
  const box = document.getElementById("pay-by");
  if (box) box.hidden = !tributeFirst;
  const note = document.querySelector(".pay-by-note");
  if (note) {
    note.textContent = euBlocked ? EU_BLOCKED_NOTE
      : region === "by" ? "Карты Беларуси: оплата в евро"
      : (rubFail ? RUB_SBP_FAIL_HINT : "Карты в рублях и СБП");
    // 03.12.2026: у "rub" на обычной кассе строки «Карты в рублях и СБП» нет (кнопка «Оплатить картой или по СБП»
    // говорит то же), после неудачи - строка про СБП. Минск («Карты Беларуси: оплата в евро») без изменений.
    note.hidden = !(region === "by" || euBlocked || rubFail);
  }
  const rubBtn = document.getElementById("btn-pay-rub");
  if (rubBtn && !rubBtn.disabled) {
    // Европа (03.12.2026): Tribute на экране неудачи - «Оплатить картой через другой сервис» (СБП европейке ничего
    // не говорит). Россия и Минск без изменений. В поясе "" эта кнопка видна только в состоянии неудачи.
    rubBtn.dataset.label = region === "" ? EU_TRIBUTE_LABEL
      : rubFail ? "Оплатить картой"
      : region !== "by" ? "Оплатить картой в рублях"   // 16.12.2026, было «Оплатить картой или по СБП»
      : (fail && fail.next === "tribute" ? "Оплатить другой картой" : "Оплатить в евро");   // "by" после неудачи Lava - Tribute
    rubBtn.textContent = rubBtn.dataset.label;
  }
  const rub = document.querySelector(".pay-rub-link");   // вторая кнопка "" -> Tribute, на обычной кассе всегда
  if (rub) {
    // Письмо «цена за тобой» (?offer=, 03.12.2026): группа C в Европе - Tribute «Оплатить картой через другой сервис»,
    // группа D в Минске - вторая кнопка Tribute «Оплатить другой картой» под Lava. Только на обычной кассе.
    const offerC = !fail && region === "" && offerGrp() === "C";
    const offerD = !fail && region === "by" && offerGrp() === "D";
    rub.hidden = offerD ? false : (rubFirst || (!!fail && !euRetry));   // после отказа WayForPay в Европе - вторая кнопка
    rub.dataset.label = (euRetry || offerC) ? EU_TRIBUTE_LABEL : offerD ? "Оплатить другой картой" : "Другой способ оплаты";   // 17.12.2026, было «Оплатить в рублях или по СБП»
    if (!rub.disabled) rub.textContent = rub.dataset.label;
  }
  const other = document.getElementById("pay-other-wrap");   // Lava, «Резервный способ оплаты · »
  if (other) other.hidden = !(fail && fail.both);   // "by" - Lava EUR и так первой кнопкой, "rub" - только Tribute
  const btn = els.btnPay;
  if (btn) {
    btn.hidden = rubFirst || !!(fail && fail.next === "tribute");   // "rub": WayForPay не показываем; "by": блокирует (1135)
    btn.dataset.label = payBtnLabel();
    if (!btn.disabled) btn.textContent = btn.dataset.label;
  }
  // Строка про автопродление всегда сразу под первой кнопкой.
  const cancel = document.getElementById("pay-cancel-note");
  const first = tributeFirst ? rubBtn : btn;
  if (cancel && first && first.nextElementSibling !== cancel) first.after(cancel);
  coFillCancelNote();
  coFillRub();
  // "rub" (26.11.2026): страницы СБП на сертификатах Минцифры, браузеры пишут «Подключение не защищено».
  const sbp = document.getElementById("pay-sbp-note");
  // 28.11.2026: "rub" внутри Инстаграма или Фейсбука - вместо этой строки блок #co-inapp-note
  // (своя строка, шаги «открыть в обычном браузере» и «Скопировать ссылку»).
  const inApp = region === "rub" && isIgFb(inAppKind());
  // 03.12.2026: обычная касса в Инстаграме - та же строка #pay-sbp-note, что в браузере, под ней свёрнутая ссылка
  // «Не открывается? Открой в браузере» (блок #co-inapp-note, класс is-fold). Касса по ссылке письма ?offer= - как было:
  // строка Инстаграма и шаги сразу, без #pay-sbp-note.
  const inAppFull = inApp && !rubFail && !!offerState;
  if (sbp) {
    sbp.hidden = region !== "rub" || inAppFull || rubFail;   // после неудачи про СБП говорит строка над кнопкой
    const anchor = cancel || first;
    if (anchor && anchor.nextElementSibling !== sbp) anchor.after(sbp);
  }
  const ia = document.getElementById("co-inapp-note");
  if (ia) {
    if (inApp && !ia.innerHTML) {
      // Текст один и для ig, и для fb (решение владельца 28.11: из Фейсбука заходов 0), inAppName здесь не нужен.
      // 03.12.2026: свёрнутая ссылка «Не открывается? Открой в браузере» (класс is-fold) после неудачи и на обычной
      // кассе, шаги и «Скопировать ссылку» раскрываются по нажатию (класс is-open). Строка co-inapp-lead - только
      // на кассе по ссылке письма ?offer= (inAppFull).
      ia.innerHTML = '<p class="pay-cancel-note co-inapp-lead">💡 Внутри Инстаграма оплата по СБП часто не открывается. ' +
        "Оплати картой или открой страницу в обычном браузере</p>" +
        '<p class="pay-cancel-note co-inapp-open"><a href="#">Не открывается? Открой в браузере</a></p>' +
        '<div class="co-inapp-body"><ol class="a2hs-steps">' + igFbSteps().map((t) => "<li>" + t + "</li>").join("") + "</ol>" +
        '<button type="button" class="btn btn-ghost a2hs-linkcopy">Скопировать ссылку</button>' +
        '<p class="a2hs-url" hidden></p></div>';
      const lc = ia.querySelector(".a2hs-linkcopy");
      if (lc) lc.addEventListener("click", () => copyHereUrl(lc, ia, inAppKind() + ":co:copy", coCleanBuyUrl()));
      const op = ia.querySelector(".co-inapp-open a");
      if (op) op.addEventListener("click", (e) => { e.preventDefault(); ia.classList.add("is-open"); track("a2hs_click", inAppKind() + ":co:open"); });
    }
    ia.classList.toggle("is-fold", inApp && !inAppFull);
    ia.hidden = !inApp;
    const anchor = (sbp && !sbp.hidden ? sbp : null) || cancel || first;
    if (inApp && anchor && anchor.nextElementSibling !== ia) anchor.after(ia);
  }
  // "by" после неудачи (28.11.2026): белорусские карты часто не проходят ни в Lava, ни в Tribute -
  // зовём в поддержку. Остальным поясам строка не показывается.
  const byNote = document.getElementById("co-by-note");
  if (byNote) {
    const on = !!fail && region === "by";
    if (on && !byNote.innerHTML) byNote.innerHTML = "Карты многих белорусских банков сейчас не проходят онлайн-оплату. Напиши нам "
      + supportTgHtml() + ", поможем оплатить другим способом.";
    byNote.hidden = !on;
    const anchor = cancel || first;
    if (on && anchor && anchor.nextElementSibling !== byNote) anchor.after(byNote);
  }
  // Отказ WayForPay через Apple Pay / Google Pay (02.12.2026): та же карта, введённая вручную, часто проходит.
  // Способ неизвестен (старая метка, нет колбэка) - строки нет. Кнопку другого способа не трогаем.
  const walletNote = document.getElementById("co-wallet-note");
  if (walletNote) {
    const on = !!fail && fail.t.method === "wfp" && fail.t.wallet === true;   // при 1135 сервер wallet не отдаёт
    walletNote.hidden = !on;
    const anchor = cancel || first;
    if (on && anchor && anchor.nextElementSibling !== walletNote) anchor.after(walletNote);
  }
  // co_reserve (26.11.2026): касса после неудачи (d = причина метки) и переключение на Tribute.
  if (fail) track("co_reserve", fail.t.why || "left", true);
  if (fail && fail.next === "tribute") track("co_reserve", fail.by ? "lava_to_tribute" : rubFail ? "rub_card" : euBlocked ? "wfp_blocked" : "wfp_to_tribute", true);
  if (euRetry) track("co_reserve", "wfp_retry", true);
  coShortFill();
  coBarWatch();   // основная кнопка могла смениться
}
// --- Tribute: карта (любая, включая российские) или СБП, обе с автопродлением ---
// Заказ создаётся по клику и уходит на оплату в ЭТОЙ вкладке (как Lava). Номер заказа приходит
// обратно в адресе возврата (?tribute=ok&order=trb_...), stash - страховка ручного возврата.
const TRIBUTE_ORDER_TIMEOUT_MS = 25000;   // сервер ждёт Tribute до 15 с плюс база до 5 с
async function goTribute() {
  clearErrors();
  const email = readCheckoutEmail("tribute");
  if (!email) return;
  state.method = "tribute";
  state.email = email;
  track("pay_click", coD("tribute"));
  coGoBusy("Готовим оплату...");
  // БЕЗ автоповтора: повтор создаст второй заказ. Повторяет человек кнопкой.
  const r = await sbFetch(CREATE_TRIBUTE_ORDER_URL, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, plan: state.plan, shown_amount: shownAmount(), ...orderMark() }),
  }, { timeoutMs: TRIBUTE_ORDER_TIMEOUT_MS });
  const data = r.data || {};
  if (r.state === "ok" && data.ok && data.paymentUrl && data.order_reference) {
    stashLavaReturn(data.order_reference, email, "tribute");
    markPayTry("tribute", "left", { order: data.order_reference, email });
    payLeave("tribute");
    window.location.href = data.paymentUrl;
    return;
  }
  coGoFree();
  if (onPriceChanged(data)) return;
  if (data.error === "invalid_email") { showEmailError(CO_EMAIL_PAY_HINT); return; }
  if (r.status !== 429) { markPayTry("tribute", "pay_error", { email }); coStepBack(); applyCountryPay(); }
  showFormError(r.state === "unreachable" ? coNetMsg(r)
    : (r.status === 429 ? CO_RATE_MSG : CO_FAIL_MSG));
}
// --- экран 1 -> ссылка "Оплатить в рублях": та же валидация, дальше экран 2 (выбор валюты) ---
function goLavaCurrency() {
  clearErrors();
  const email = readCheckoutEmail("lava");
  if (!email) return;
  state.method = "lava";
  state.email = email;
  track("pay_click", coD("lava"));
  showLavaCurrency();
}
// --- Беларусь: первая кнопка кассы -> сразу счёт Lava в евро, без экрана выбора способа ---
function goLavaEuro() {
  clearErrors();
  const email = readCheckoutEmail("lava");
  if (!email) return;
  state.method = "lava";
  state.email = email;
  state.lavaCurrency = "EUR";
  track("pay_click", coD("lava"));
  return onLavaPay({
    btn: coPay ? coPayBtn : document.getElementById("btn-go"),
    errEl: document.getElementById("form-error"),
    hint: document.getElementById("pay-by-hint"),
  });
}
// .selected как JS-фолбэк к :has() для старых iOS WebView.
function paintCur() {
  const opts = document.getElementById("cur-opts");
  if (!opts) return;
  opts.querySelectorAll(".cur-opt").forEach((l) => { const i = l.querySelector("input"); l.classList.toggle("selected", i.checked); });
}
function showLavaCurrency() {
  coStepClose(true);
  hideCoreViews(); hidePayFlowExtra();
  const lp = document.getElementById("lavacur-plan");
  if (lp) lp.textContent = (PLANS[state.plan] || {}).label || "";
  const err = document.getElementById("lavacur-error"); if (err) err.hidden = true;
  const hint = document.getElementById("lavacur-hint"); if (hint) hint.hidden = true;
  const b = document.getElementById("btn-lava-pay"); if (b) { b.disabled = false; b.textContent = "Оплатить"; }
  paintCur();
  els.viewLavaCurrency.hidden = false;
  window.scrollTo(0, 0);
}
// Счёт Lava создаётся прямо с экрана выбора способа (06.10.2026). Экрана «Сейчас откроется
// оплата» больше нет: Lava возвращает сама по адресам возврата, stash остаётся страховкой.
const LAVA_INVOICE_TIMEOUT_MS = 30000;
const PAY_HINT_CARD = "Банк попросит подтвердить оплату кодом из СМС или в приложении банка, не закрывай страницу.";
const PAY_HINT_SBP = "Откроется выбор банка или QR-код, подтвердите оплату в приложении банка.";

// Клик "Оплатить" на экране выбора способа: создаём инвойс и уходим на Lava в ЭТОЙ ЖЕ вкладке
// (назад - по ?lava=). Навигация своей вкладки после await надёжна на iOS (в отличие от
// window.open) - белой вкладки нет, инвойс создаётся только по реальному клику -> нет сирот.
// ui - кнопка, строка ошибки и подсказка: по умолчанию экрана выбора способа, у Беларуси
// свои с экрана оплаты (goLavaEuro).
async function onLavaPay(ui) {
  const btn = ui ? ui.btn : document.getElementById("btn-lava-pay");
  const errEl = ui ? ui.errEl : document.getElementById("lavacur-error");
  const hint = ui ? ui.hint : document.getElementById("lavacur-hint");
  const label = (btn && btn.dataset.label) || "Оплатить";
  const sbp = state.lavaCurrency === "SBP";
  if (btn && btn.disabled && !coPay) return;   // уже ждём счёт: второй клик дал бы второй инвойс
  // co_method (25.11.2026): какой способ Lava выбран на последнем шаге перед счётом. У WFP и
  // Tribute способ виден по pay_try/pay_click, у Lava там только «lava» до выбора валюты.
  track("co_method", sbp ? "lava_sbp" : (state.lavaCurrency === "EUR" ? "lava_eur" : "lava_rub"));
  if (errEl) errEl.hidden = true;
  if (btn) { btn.disabled = true; btn.textContent = sbp ? "Готовим оплату через СБП..." : "Готовим оплату..."; }
  if (hint) { hint.textContent = sbp ? PAY_HINT_SBP : PAY_HINT_CARD; hint.hidden = false; }
  // БЕЗ автоповтора: повтор создаст второй инвойс. Повторяет человек кнопкой.
  const currency = state.lavaCurrency === "EUR" ? "EUR" : "RUB";
  // СБП = разовый месяц (1m_once), только рубли; карта = подписка выбранного тарифа.
  const plan = state.lavaCurrency === "SBP" ? "1m_once" : state.plan;
  // Свой срок ожидания: счёт СБП Lava создаёт 6.8-7.7 с (замер 06.10.2026, карта 2.2-2.8 с),
  // а общий SB_TIMEOUT_MS = 8 с. Из России через запасной маршрут выходило больше 8 с, и
  // женщина читала "Проверьте интернет", хотя счёт уже был создан. Плюс таймаут объявлял
  // живой прямой маршрут мёртвым (routeFailed). 30 с покрывают Lava (сервер ждёт её 20 с) и базу (5 с).
  const r = await sbFetch(CREATE_LAVA_INVOICE_URL, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: state.email, plan, currency, shown_amount: currency === "EUR" ? shownAmount() : undefined, ...orderMark() }),
  }, { timeoutMs: LAVA_INVOICE_TIMEOUT_MS });
  const data = r.data || {};
  // Цена для неё другая (прежняя или обновилась): обратно на кассу с новой суммой, счёт не создан.
  if (data.error === "price_changed") {
    if (btn) { btn.disabled = false; btn.textContent = label; }
    if (hint) hint.hidden = true;
    if (!coPay && !(data.kept && coStep)) showCheckout();   // Минск: с шага почты при прежней цене не уходим
    onPriceChanged(data); return;
  }
  if (r.state === "ok" && data.ok && data.paymentUrl && data.order_reference) {
    stashLavaReturn(data.order_reference, state.email, "lava");
    markPayTry("lava", "left", { order: data.order_reference, email: state.email });
    payLeave("lava", state.lavaCurrency === "SBP" ? "lava_sbp" : "lava");
    window.location.href = data.paymentUrl;   // та же вкладка -> Lava; назад по адресу возврата
    return;
  }
  // Lava строже нас по email (напр. отбивает несуществующий домен) -> возвращаем на экран 1 к полю почты.
  if (data.error === "invalid_email") {
    if (!coPay) showCheckout();
    showEmailError(CO_EMAIL_PAY_HINT);
    return;
  }
  if (r.status !== 429) markPayTry("lava", "pay_error", { email: state.email });
  if (errEl) {
    errEl.textContent = r.state === "unreachable" ? coNetMsg(r)
      : (r.status === 429 ? CO_RATE_MSG : CO_FAIL_MSG);
    errEl.hidden = false;
  }
  if (hint) hint.hidden = true;
  if (btn) { btn.disabled = false; btn.textContent = label; }
}

// --- экран 4: ожидание (автоопрос resolve-paid-order + ручная кнопка). Мины #2/#3 ---
function payWaitVisible() { return els.viewPayWait && !els.viewPayWait.hidden; }
function stopPayPoll() { if (payPollTimer) { clearInterval(payPollTimer); payPollTimer = null; } }
function startPayPoll() { stopPayPoll(); payPoll(); payPollTimer = setInterval(payPoll, PAY_POLL_INTERVAL_MS); }
function showPayWait() {
  hideCoreViews(); hidePayFlowExtra();
  const r = readLavaReturn();
  const note = document.getElementById("pay-wait-lava-note");
  if (note) note.hidden = !(r && r.method === "lava");
  const msg = document.getElementById("pay-wait-msg"); if (msg) msg.hidden = true;
  const btn = document.getElementById("btn-paid-check"); if (btn) { btn.disabled = false; btn.textContent = "Я оплатила"; }
  els.viewPayWait.hidden = false;
  window.scrollTo(0, 0);
  payPollStart = Date.now();
  startPayPoll();
}
// resolve-paid-order - чтение, идемпотентно -> автоповтор разрешён.
// Экран ожидания и так опрашивает по кругу, поэтому обрыв тут молчит, как и раньше.
async function checkPaidOnce(order) {
  const r = await sbFetch(RESOLVE_ORDER_URL, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderReference: order }),
  }, { retry: true });
  const data = r.data || {};
  if (r.state === "ok" && data.ok && data.email) return { email: data.email };
  lastUnpaidWallet = r.state === "ok" && data.wallet === true;   // отказ WayForPay через Apple Pay / Google Pay (02.12.2026)
  lastUnpaidBlocked = r.state === "ok" && data.country_blocked === true;   // отказ 1135 (03.12.2026)
  lastUnpaidDeclined = lastUnpaidWallet || lastUnpaidBlocked || (r.state === "ok" && data.declined === true);   // банк отказал, а не «ответа ещё нет» (28.12.2026)
  return null;
}
var lastUnpaidWallet = false;
var lastUnpaidBlocked = false;
var lastUnpaidDeclined = false;
async function payPoll() {
  if (!payWaitVisible()) { stopPayPoll(); return; }
  const r = readLavaReturn();
  if (!r || !r.order) { stopPayPoll(); return; }
  if (Date.now() - payPollStart > PAY_POLL_MAX_MS) {   // мина #3: потолок -> дальше только вручную
    stopPayPoll();
    const msg = document.getElementById("pay-wait-msg");
    if (msg) { msg.innerHTML = "Оплата всё ещё не подтверждена. Нажмите «Я оплатила» ещё раз или напишите " + supportContactsHtml() + "."; msg.hidden = false; }
    return;
  }
  const found = await checkPaidOnce(r.order);
  if (found && payWaitVisible()) { stopPayPoll(); showPasswordForm(r.order, found.email, r.method === "lava"); }
}
async function onPaidCheck() {
  const btn = document.getElementById("btn-paid-check");
  const msg = document.getElementById("pay-wait-msg");
  const r = readLavaReturn();
  if (!r || !r.order) { showStart(); return; }
  if (msg) msg.hidden = true;
  if (btn) { btn.disabled = true; btn.textContent = "Проверяем..."; }
  const found = await checkPaidOnce(r.order);
  if (found) { showPasswordForm(r.order, found.email, r.method === "lava"); return; }
  if (msg) { msg.innerHTML = "Оплата ещё не подтвердилась. Если только что оплатили - подождите минуту. Долго не открывается - напишите " + supportContactsHtml() + "."; msg.hidden = false; }
  if (btn) { btn.disabled = false; btn.textContent = "Я оплатила"; }
  if (payWaitVisible() && Date.now() - payPollStart <= PAY_POLL_MAX_MS) startPayPoll();
}
// Мина #2: iOS усыпляет фон -> при возврате на вкладку перезапускаем опрос.
document.addEventListener("visibilitychange", () => { if (!document.hidden && payWaitVisible()) startPayPoll(); });
// pageshow: (а) уже на ожидании -> перезапуск опроса; (б) вернулись Назад из Lava (bfcache) на экран
// выбора способа, а оплата уже начата (stash есть) -> сразу показываем ожидание+опрос.
window.addEventListener("pageshow", (e) => {
  if (e && e.persisted) payReturned("", "back");
  if (payWaitVisible()) { startPayPoll(); return; }
  // (в) 26.11.2026: вернулась Назад с WayForPay или Tribute на кассу. Страница из кэша браузера,
  // код не перезапускался: кнопка висит в «Открываем оплату...», а метка ухода уже стоит.
  // Отпускаем кнопки и перерисовываем порядок по метке.
  if (e && e.persisted && els.viewCheckout && !els.viewCheckout.hidden) {
    coStepClose(true);
    coGoFree();
    applyCountryPay();
    if (sb && hasStoredSession()) watchTry();
  }
  if (readLavaReturn() && els.viewLavaCurrency && !els.viewLavaCurrency.hidden) showPayWait();
});

// ===================== ВОЗВРАТ ПОСЛЕ ОПЛАТЫ: ЭКРАН ПАРОЛЯ =====================
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function showPwError(msg) {
  els.pwError.textContent = msg || "";
  els.pwError.hidden = !msg;
  // Ссылка "Не помню пароль" живёт только вместе с ошибкой про существующий аккаунт,
  // её включает onEnter отдельно. Любая другая ошибка и любая очистка её гасят.
  const forgot = document.getElementById("pw-forgot");
  if (forgot) forgot.hidden = true;
}
function pwLoading(on, label) {
  els.btnEnter.disabled = on;
  els.password.disabled = on;
  els.password2.disabled = on;
  els.btnEnter.textContent = on ? (label || "Минутку...") : "Открыть доступ";
}

// Гейт кнопки: активна только когда первый пароль >=8 и второй точно совпадает.
function validatePw() {
  const p1 = els.password.value || "";
  const p2 = els.password2.value || "";
  const ok = p1.length >= 8 && p2.length > 0 && p1 === p2;
  els.btnEnter.disabled = !ok;
  showPwError(p2.length > 0 && p1 !== p2 ? "Пароли не совпадают." : "");
  return ok;
}

// Вход на возврате с оплаты: показать экран пароля, подставить email по оплаченному заказу.
// Показать номер заказа крупно в блоке "оплата прошла" (для будущего восстановления пароля).
function fillPwOrder(order) {
  const box = document.getElementById("pw-order-box");
  const val = document.getElementById("pw-order");
  if (val) val.textContent = order || "";
  if (box) box.hidden = !order;

  // Пояснение про письма показываем ТОЛЬКО заказам WayForPay: у них oref вида wfp_<ts>_<hex>,
  // у Lava - UUID инвойса, и там своя почта, чужой текст только запутает.
  const mail = document.getElementById("pw-mail-note");
  if (mail) mail.hidden = !(order && /^wfp_/i.test(order));

  // Кнопка "Скопировать номер": на телефоне выделять текст пальцем неудобно.
  // Обработчик вешаем ОДИН раз (флаг на элементе): экран пароля показывается повторно.
  const btn = document.getElementById("pw-order-copy");
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = "1";
    btn.addEventListener("click", async () => {
      const text = (val && val.textContent || "").trim();
      if (!text) return;
      try {
        // clipboard API живёт только на https и по жесту пользователя - клик подходит
        await navigator.clipboard.writeText(text);
      } catch {
        // фолбэк для старых webview: выделяем номер, дальше женщина копирует сама
        const r = document.createRange(); r.selectNodeContents(val);
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      }
      const was = btn.textContent;
      btn.textContent = "Скопировано";
      setTimeout(() => { btn.textContent = was; }, 1600);
    });
  }
}

// Ручная выдача и подарок (06.12.2026): заказ manual_<hex> создаёт admin-grant, денег не было.
// Экран пароля там нейтральный: «Доступ открыт», без слова «оплата», и цели purchase в Метрику нет.
function isGrantOrder(order) { return /^manual_/.test(String(order || "")); }
function setPwTitles(order) {
  const g = isGrantOrder(order);
  const h = document.getElementById("pw-success-title"); if (h) h.textContent = g ? "Доступ открыт" : "Оплата прошла";
  if (els.pwLoading) els.pwLoading.textContent = g ? "Проверяем ссылку..." : "Проверяем оплату...";
}

async function enterPaymentReturn(order) {
  setPwTitles(order);
  track("paid_return", order, true);
  formBack(els.pwForm);
  state.order = order;
  hideEntryViews();
  hidePayFlowExtra();
  els.viewCheckout.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
  els.viewPassword.hidden = false;
  window.scrollTo(0, 0);

  // Стартовое НЕЙТРАЛЬНОЕ состояние: ни галки/успеха, ни ошибки, пока resolve не решит.
  // Галку "Оплата прошла" показываем ТОЛЬКО после успешного resolve (иначе битая ссылка врёт успехом).
  els.pwLoading.hidden = false;
  els.pwSuccess.hidden = true;
  els.pwForm.hidden = true;
  const pwDone = document.getElementById("pw-done"); if (pwDone) pwDone.hidden = true;
  els.pwResolveError.hidden = true;
  // Состояния прошлых заходов не должны залипать: "Повторить" и ссылка "Не помню пароль"
  // показываются ТОЛЬКО после своей ошибки, а экран открывается повторно в той же вкладке.
  els.btnRetry.hidden = true;
  showPwError("");
  // Выход "На главную" живёт только в состоянии битой ссылки, см. ветку ошибки ниже.
  const pwOutReset = document.getElementById("pw-dead-end-out");
  if (pwOutReset) pwOutReset.hidden = true;

  if (!sb) {
    els.pwLoading.hidden = true;
    els.pwSuccess.hidden = true;
    els.pwResolveError.textContent = "Не удалось загрузить вход. Обновите страницу.";
    els.pwResolveError.hidden = false;
    if (pwOutReset) pwOutReset.hidden = false;   // формы нет -> нужен выход
    return;
  }
  {
    // чтение, идемпотентно -> автоповтор разрешён
    const r = await sbFetch(RESOLVE_ORDER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderReference: order }),
    }, { retry: true });
    if (r.state === "unreachable") {
      // связь не дала вердикта -> экран связи, кнопка «Повторить» вернёт сюда же
      els.pwLoading.hidden = true;
      showConnection(() => enterPaymentReturn(order));
      return;
    }
    const res = { ok: r.state === "ok", status: r.status };
    const data = r.data || {};
    els.pwLoading.hidden = true;
    if (res.ok && data.ok && data.email) {
      // Заказ найден -> ТОЛЬКО теперь показываем "Оплата прошла" + форму пароля.
      state.email = data.email;
      els.pwEmail.textContent = data.email;
      const pwUser = document.getElementById("pw-username"); if (pwUser) pwUser.value = data.email;
      fillPwOrder(order);
      trackPaid();
      clearPayTry();   // оплата подтверждена: резервный способ больше не нужен
      els.pwSuccess.hidden = false;
      els.pwForm.hidden = false;
      els.pwResolveError.hidden = true;
    } else if (await wfpUnpaidReturn(order)) {
      return;   // её заказ WayForPay не оплачен: ушла на кассу (или поздняя оплата -> пароль)
    } else {
      // Битая/мусорная/устаревшая ссылка -> без галки и без "Оплата прошла", честная ошибка.
      els.pwSuccess.hidden = true;
      els.pwResolveError.innerHTML = "Ссылка недействительна или устарела. Если вы оплачивали и доступ не открылся - напишите нам на почту " + supportEmailHtml() + " или для более быстрого ответа в телеграм " + supportTgHtml() + ", проверим и поможем.";
      els.pwResolveError.hidden = false;
      // Тупик: до этого на экране был только текст ошибки, уйти было некуда.
      // Выход ведёт на СТАРТ, где есть и вход, и "оплатили, но ещё не заходили".
      const pwOut = document.getElementById("pw-dead-end-out");
      if (pwOut) pwOut.hidden = false;
    }
  }
}

// ВОЗВРАТ С ОТКАЗОМ WAYFORPAY (26.11.2026). WayForPay возвращает на ?paid=1&order= и при отказе
// банка или истёкшей сессии. resolve-paid-order намеренно не отличает «не оплачен» от «нет заказа»
// (защита от перебора номеров), поэтому свой заказ узнаём по метке ухода (markPayTry): номер,
// с которым ЭТО устройство ушло на WayForPay. Совпал, а оплаты нет - касса в состоянии «Оплата
// не прошла» с единственной кнопкой Tribute (applyCountryPay, coFailState). Не совпал (чужой, старый,
// подделанный номер) - false, и остаётся прежний экран «Ссылка недействительна».
// Одна повторная проверка через 3 с ловит вебхук, опоздавший к возврату.
async function wfpUnpaidReturn(order) {
  const t = readPayTry();
  if (!t || t.method !== "wfp" || !t.order || t.order !== order) return false;
  els.pwLoading.hidden = false;
  await sleep(3000);
  const late = await checkPaidOnce(order);
  els.pwLoading.hidden = true;
  if (late) { showPasswordForm(order, late.email); return true; }
  markPayTry("wfp", "wfp_unpaid", { order, email: t.email || "", wallet: lastUnpaidWallet, blocked: lastUnpaidBlocked });
  stripPaidParams();   // иначе перезагрузка снова откроет этот возврат
  els.viewPassword.hidden = true;
  if (t.email && els.email && !els.email.readOnly) { els.email.value = t.email; coEmailSync(); }
  if (sb && hasStoredSession()) showCheckout(); else scGoCheckout("wfp_unpaid");
  return true;
}

// Выход из ЗАЛИПШЕГО возврата с оплаты. Адрес с ?paid=1&order= читается на КАЖДОМ заходе
// (startParams в конце файла) и показывает "Оплата прошла" со старым номером - без этого
// адрес нужно чистить, иначе перезагрузка вернёт тот же экран и женщина снова в ловушке.
// Убрать ?paid=1&order= из адреса, ничего больше не трогая. Зовётся и при успешном
// открытии доступа, и из кнопки "Это не мой заказ".
function stripPaidParams() {
  try {
    const url = new URL(location.href);
    if (!url.searchParams.has("paid") && !url.searchParams.has("order")) return;
    url.searchParams.delete("paid");
    url.searchParams.delete("order");
    history.replaceState(null, "", url);
  } catch {}
}

function leavePaymentReturn() {
  stripPaidParams();
  clearLavaReturn();
  state.order = null;
  state.email = null;
  state.lavaReturn = false;
}

// Экран пароля с уже известным email (resolve уже прошёл в опросе экрана 4 / onPaidCheck).
function showPasswordForm(order, email, isLava) {
  setPwTitles(order);
  trackPaid();
  clearPayTry();   // сюда приходят только с подтверждённой оплатой
  formBack(els.pwForm);
  state.order = order;
  state.email = email;
  state.lavaReturn = !!isLava;
  hideEntryViews();
  hidePayFlowExtra();
  els.viewCheckout.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
  els.viewPassword.hidden = false;
  els.pwLoading.hidden = true;
  els.pwResolveError.hidden = true;
  els.pwSuccess.hidden = false;
  els.pwForm.hidden = false;
  const pwDone2 = document.getElementById("pw-done"); if (pwDone2) pwDone2.hidden = true;
  // Заказ живой, форма показана -> выхода на экране нет: женщина пришла задать пароль.
  const pwOut2 = document.getElementById("pw-dead-end-out");
  if (pwOut2) pwOut2.hidden = true;
  els.btnRetry.hidden = true;
  showPwError("");
  els.pwEmail.textContent = email;
  const pwUser = document.getElementById("pw-username"); if (pwUser) pwUser.value = email;
  fillPwOrder(order);
  const hint = document.getElementById("pw-lava-hint");
  if (hint) hint.hidden = !isLava;
  window.scrollTo(0, 0);
}

// Confirm email OFF -> signUp сразу даёт сессию. Существующий email -> нет сессии ->
// пробуем signIn тем же паролем (идемпотентно, покрывает двойной клик и повторный возврат).
async function signUpOrSignIn(email, password) {
  const up = await sb.auth.signUp({ email, password });
  if (up.data && up.data.session) return { session: up.data.session };
  const inn = await sb.auth.signInWithPassword({ email, password });
  if (inn.data && inn.data.session) return { session: inn.data.session };
  return { error: true };
}

async function onEnter() {
  showPwError("");
  els.btnRetry.hidden = true;
  const password = els.password.value || "";
  const password2 = els.password2.value || "";
  if (password.length < 8) {
    showPwError("Пароль минимум 8 символов.");
    els.password.focus();
    return;
  }
  if (password !== password2) {
    showPwError("Пароли не совпадают.");
    els.password2.focus();
    return;
  }
  pwLoading(true, "Входим...");
  try {
    const r = await signUpOrSignIn(state.email, password);
    if (r.error || !r.session) {
      showPwError("Аккаунт с этой почтой уже есть. Введите пароль от него.");
      // Без этой ссылки женщина упиралась: пароля не помнит, а уйти в восстановление отсюда некуда.
      const forgot = document.getElementById("pw-forgot");
      if (forgot) forgot.hidden = false;
      pwLoading(false);
      return;
    }
    await attachAndVerify(r.session.access_token);
  } catch {
    showPwError(NET_MSG);
    pwLoading(false);
  }
}

// Склейка identity (идемпотентна) + проверка доступа с ретраями (гонка с вебхуком).
async function attachAndVerify(accessToken) {
  pwLoading(true, "Открываем доступ...");
  // 1) привязка supabase-логина к оплатившему person.
  // БЕЗ автоповтора (создаёт связку). Нет связи -> экран связи, а не "не удалось открыть доступ".
  const a = await sbFetch(ATTACH_IDENTITY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + accessToken },
    body: JSON.stringify({ orderReference: state.order }),
  });
  if (a.state === "unreachable") {
    pwLoading(false);
    showConnection(() => attachAndVerify(accessToken));
    return;
  }
  if (a.state !== "ok") {
    showPwError("Не удалось открыть доступ. Нажмите «Повторить».");
    els.btnRetry.hidden = false;
    pwLoading(false);
    return;
  }
  // 2) проверка доступа: 3 попытки по ~2с. Этот цикл - ПРО ГОНКУ С ВЕБХУКОМ (подписка могла
  // ещё не активироваться), семантика сохранена. Сетевой слой добавлен сверху: считаем,
  // сколько попыток вообще НЕ получили ответа. Внутренний ретрай sbFetch здесь выключен -
  // цикл сам и есть повтор, иначе ожидание растянулось бы до нескольких минут.
  let unreachableCount = 0;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const v = await sbFetch(VERIFY_ACCESS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + accessToken },
    });
    if (v.state === "ok") {
      const data = v.data || {};
      if (data.access) { clearLavaReturn(); a2hsAfterPw = true; formDone(els.pwForm, "/?login=1"); showPaidDone(state.email, state.order); return; }  // после оплаты/пароля -> «Готово» -> дом; плашка «На экран Домой» там
    } else if (v.status === 401) {
      showPwError("Сессия не подтвердилась. Обновите страницу и войдите снова.");
      pwLoading(false);
      return;
    } else if (v.state === "unreachable") {
      unreachableCount++;
    }
    // 403 -> доступ ещё не выдан, ждём и ретраим (гонка с вебхуком)
    if (attempt < 3) await sleep(2000);
  }
  // Ни одна попытка не получила вердикта -> это связь, а не "оплата обрабатывается".
  if (unreachableCount === 3) {
    pwLoading(false);
    showConnection(() => attachAndVerify(accessToken));
    return;
  }
  showPwError("Оплата обрабатывается. Обновите через минуту - доступ откроется. Если нет - напишите в поддержку.");
  els.btnRetry.hidden = false;
  pwLoading(false);
}

// Экран «Готово, доступ открыт» (18.10.2026): адрес, почта, номер заказа, во встроенном
// браузере - выход в обычный. Зовут attachAndVerify и doClaim. Сессия уже есть, поэтому
// перезагрузка отсюда уводит в дом обычным маршрутом.
// Цель purchase в Яндекс Метрику (24.10.2026), счётчик window.YM_COUNTER из index.html.
// Один раз на номер заказа: «Готово» показывает и первый пароль по номеру заказа (claim),
// в том числе через дни после оплаты. Номер заказа в Метрику НЕ уходит: статистика обезличенная.
function ymPurchase(order) {
  const id = window.YM_COUNTER;
  if (!id || !window.ym || !order) return;
  if (isGrantOrder(order)) return;   // ручная выдача и подарок - не покупка
  try {
    const seen = JSON.parse(localStorage.getItem("irenabio_ym_purchase") || "[]");
    if (seen.includes(order)) return;
    seen.push(order);
    localStorage.setItem("irenabio_ym_purchase", JSON.stringify(seen.slice(-20)));
  } catch (e) {}
  try { ym(id, "reachGoal", "purchase"); } catch (e) {}
}

function showPaidDone(email, order) {
  stripPaidParams();
  ymPurchase(order);
  markPaidSeen(order);
  // Меню встроенного браузера открывает в Safari текущий адрес: пусть это будет вход, а не
  // использованный заказ. Бут снимет метку, а при живой сессии уведёт в дом.
  try { history.replaceState(null, "", "/?login=1"); } catch (e) {}
  hideEntryViews();
  hidePayFlowExtra();
  els.viewCheckout.hidden = true;
  els.viewPassword.hidden = false;
  els.pwLoading.hidden = true;
  els.pwSuccess.hidden = true;
  els.pwResolveError.hidden = true;
  const out = document.getElementById("pw-dead-end-out"); if (out) out.hidden = true;
  const done = document.getElementById("pw-done");
  document.getElementById("done-email").textContent = email || "";
  document.getElementById("done-order").textContent = order || "";
  document.getElementById("done-order-row").hidden = !order;
  const name = inAppName();
  const inapp = document.getElementById("done-inapp");
  inapp.hidden = !name;
  const ios = inAppIos();
  if (name) {
    document.getElementById("done-inapp-name").textContent = name;
    const steps = document.getElementById("done-steps");
    steps.innerHTML = inAppSteps().map((t) => "<li>" + t + "</li>").join("");
    steps.classList.toggle("big", ios);
    steps.classList.toggle("single", inAppSteps().length === 1);
    document.getElementById("done-open").hidden = ios;
    document.getElementById("done-steps-sub").hidden = ios;
  }
  document.getElementById("done-arrow").hidden = inAppKind() !== "ig";   // меню проверено только у Инстаграма
  const go = document.getElementById("done-go");
  go.className = "btn " + (name ? "btn-ghost" : "btn-primary");
  go.textContent = name ? "Остаться здесь и начать" : "Начать";
  const v = a2hsVariant() || "desktop";
  track("a2hs_show", v + ":done", true);
  if (!done.dataset.bound) {
    done.dataset.bound = "1";
    go.addEventListener("click", () => { go.disabled = true; routeHomeOrCheckout().finally(() => { go.disabled = false; }); });
    document.getElementById("done-open").addEventListener("click", () => {
      track("a2hs_click", (a2hsVariant() || "desktop") + ":done");
      openInBrowser();
    });
    const copyUrl = document.getElementById("done-copy-url");
    copyUrl.addEventListener("click", () => copyLoginUrl(copyUrl));
    const copy = document.getElementById("done-copy");
    copy.addEventListener("click", async () => {
      const em = document.getElementById("done-email").textContent;
      const ord = document.getElementById("done-order").textContent;
      const text = "Приложение Ирены: app.irenabio.com\nПочта для входа: " + em + (ord ? "\nНомер заказа: " + ord : "");
      try { await navigator.clipboard.writeText(text); }
      catch {
        const r = document.createRange(); r.selectNodeContents(document.querySelector(".done-card"));
        const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      }
      copy.textContent = "Скопировано";
      setTimeout(() => { copy.textContent = "Скопировать всё"; }, 1600);
    });
  }
  done.hidden = false;
  window.scrollTo(0, 0);
}

function showAccess(validUntil) {
  els.viewPassword.hidden = true;
  els.viewAccess.hidden = false;
  if (validUntil) {
    const d = new Date(validUntil);
    if (!isNaN(d.getTime())) {
      els.accessUntil.textContent = d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
    }
  }
  window.scrollTo(0, 0);
}

// --- слушатели ---
els.plans.addEventListener("change", (e) => {
  if (e.target.name === "plan" && PLANS[e.target.value]) {
    state.plan = e.target.value;
    writePlanToUrl();
    paintSelected();
  }
});
els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  coStepGo();   // Enter в поле почты и «Перейти к оплате»; вне шага отправлять нечего
});
{
  const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", (e) => { e.preventDefault(); fn(e); }); };
  // Гостье кнопки способов открывают шаг почты (17.12.2026), заказ создаёт coStepGo. Вошедшей - сразу заказ (coPress).
  bind("btn-pay", () => coPress("wfp", "main"));
  bind("to-lava-currency", () => coPress("tribute"));   // "": вторая кнопка -> Tribute
  bind("pay-other", () => { track("co_reserve_click", (readPayTry() || {}).why || ""); coPress("lava_other"); }); // «Резервный способ оплаты» -> экран 2 (Lava)
  bind("btn-pay-rub", () => coRubPay("main"));
  bind("co-step-back", () => coStepBack());
  bind("co-typo-fix", coTypoFix);
  // Палец уже на кнопке: подсказка не должна выскочить и сдвинуть её из-под него.
  const go = document.getElementById("btn-go"); if (go) go.addEventListener("pointerdown", () => clearTimeout(coTypoTimer));
  bind("checkout-back", () => {
    if (coStep) { coStepBack(); return; }   // с шага почты - к кнопкам, а не прочь с кассы
    // В состоянии «Оплата не прошла» «Назад» ведёт на обычную кассу (26.11.2026).
    if (coFailState()) { track("co_back", "fail"); coFailDismissed = true; clearErrors(); applyCountryPay(); window.scrollTo(0, 0); return; }
    track("co_back"); checkoutBack();
  });         // чекаут -> туда, откуда пришли
  bind("lavacur-back", () => showCheckout());          // экран 2 -> назад к тарифам
  // Единственный выход с экрана пароля: чистит адрес (иначе перезагрузка вернёт сюда же) и ведёт
  // на старт. Покрывает оба случая - битую ссылку и чужой/старый заказ в адресе.
  bind("pw-dead-end-out", () => { leavePaymentReturn(); showStart(); });
  bind("pw-forgot-link", () => showReset(state.email)); // "не помню пароль" -> ссылка на почту, почта подставлена
  bind("pw-have-login-link", () => {                   // старая ссылка, пароль уже задан -> вход с её почтой
    const email = state.email;
    leavePaymentReturn();
    els.viewPassword.hidden = true;
    showLogin();
    const em = document.getElementById("login-email"); if (em && email) em.value = email;
    const pw = document.getElementById("login-password"); if (pw && email) pw.focus();
  });
  bind("btn-lava-pay", () => onLavaPay());            // экран 2 -> счёт и оплата в той же вкладке (Lava)
  bind("btn-paid-check", () => onPaidCheck());         // экран 4 -> ручная проверка
  bind("btn-pay-back", () => { clearLavaReturn(); showCheckout(); }); // экран 4 -> выход к тарифам (чистит stash)
  bind("start-paid-help", () => showReset());  // старт: "оплатили, но ещё не заходили?" -> ссылка на почту (02.12.2026)
  const curOpts = document.getElementById("cur-opts");
  if (curOpts) curOpts.addEventListener("change", (e) => {
    if (e.target.name === "lavacur") { state.lavaCurrency = e.target.value === "EUR" ? "EUR" : (e.target.value === "SBP" ? "SBP" : "RUB"); paintCur(); }
  });
}
// co_email (25.11.2026): шаг кассы «почта введена» - поле впервые стало верным адресом. Раз за
// загрузку страницы. Восстановленное браузером значение не считаем: его не вводили.
// Пробел с клавиатуры не пускаем вовсе: так курсор не прыгает. Вставку и подсказку телефона чистим после.
els.email.addEventListener("beforeinput", (e) => {
  if (e.data && !e.isComposing && !e.data.replace(EMAIL_SPACES, "")) e.preventDefault();
});
els.email.addEventListener("input", (e) => {
  const clean = els.email.value.replace(EMAIL_SPACES, "");
  if (!e.isComposing && clean !== els.email.value) els.email.value = clean;   // в наборе слова (Андроид) не трогаем, уберёт проверка
  showEmailError(""); coTypoTyping(e);
  if (coStep && els.email.value.trim()) track("co_type", coStepName(coStep), true);   // начала вводить: только способ, без адреса
  if (emailValid(normalizeEmail(els.email.value))) { track("co_email", "", true); rememberEmail(els.email.value); }
});
coEmailSync();   // браузер мог восстановить значение поля при перезагрузке

// слушатели экрана пароля
// <form> (18.10.2026): кнопка отправляет форму, onEnter тот же. Enter в полях - через
// requestSubmit, чтобы и он был отправкой формы (по ней браузер предлагает сохранить пароль).
els.pwForm.addEventListener("submit", (e) => { e.preventDefault(); onEnter(); });
const submitForm = (f, fn) => { if (f && f.requestSubmit) f.requestSubmit(); else fn(); };
els.password.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submitForm(els.pwForm, onEnter); } });
els.password2.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submitForm(els.pwForm, onEnter); } });
els.password.addEventListener("input", validatePw);
els.password2.addEventListener("input", validatePw);
els.pwEye.addEventListener("click", () => {
  const masked = els.password.type === "password";
  els.password.type = masked ? "text" : "password";
  els.pwEye.textContent = masked ? "скрыть" : "показать";
});
els.btnRetry.addEventListener("click", async () => {
  showPwError("");
  els.btnRetry.hidden = true;
  if (!sb) return;
  await resumeAttachFromSession();
});
// Достать сессию и продолжить выдачу доступа. Нет связи -> экран связи, кнопка «Повторить»
// возвращается СЮДА ЖЕ (а не в attachAndVerify с пустым токеном).
async function resumeAttachFromSession() {
  const s = await getSessionState({ retry: true });
  if (s.state === "ok") { await attachAndVerify(s.token); return; }
  if (s.state === "unreachable") { showConnection(resumeAttachFromSession); return; }
  showPwError("Сессия истекла. Обновите страницу и войдите снова.");
}



// ===================== ДОМ (контент-платформа) + РОУТИНГ =====================
// Развилка ДОБАВЛЕНА перед чекаутом. Оплатная ветка (чекаут/пароль/возврат) НЕ изменена.
const siteHeader = document.querySelector(".site-header");
const siteFooter = document.querySelector(".site-footer");
const homeEls = {
  loading: document.getElementById("home-loading"),
  content: document.getElementById("home-content"),
  herobox: document.getElementById("home-herobox"),
  hero: document.getElementById("home-hero"),
  progressTrack: document.getElementById("home-progress"),
  progressBar: document.getElementById("home-progress-bar"),
  progressRow: document.getElementById("home-progress-row"),
  progressCount: document.getElementById("home-count"),
  // «все дни» переезжает в строку с кнопкой героя (03.10). Ссылку держим здесь: herobox
  // перерисовывается через innerHTML, и после этого getElementById её уже не найдёт.
  allDays: document.getElementById("home-alldays"),
  live: document.getElementById("home-live"),
  liveTitle: document.getElementById("home-live-title"),
  liveKick: document.getElementById("home-live-kick"),
  subUntil: document.getElementById("home-sub-until"),
  supportBtn: document.getElementById("home-support-btn"),
  supportContacts: document.getElementById("home-support-contacts"),
};

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
// ===================== ОБЛОЖКИ СПРИНТОВ =====================
// В базе (sprints.cover_slug) лежит ТОЛЬКО слаг - ни пути, ни расширения, ни хоста.
// Путь собирается здесь, поэтому переезд картинок в Storage или на CDN не потребует
// правки данных. ?v= обязателен: Pages отдаёт статику с длинным кэшем, и без версии
// подменённая обложка до подписчиц просто не доедет.
// v2 (2026-08-16): перерисованы обе обложки antichaos под теми же именами. Счётчик
// ОДИН на все обложки - подмена одной картинки заставляет перекачать и остальные.
// Это осознанный размен: отдельная версия у каждого файла означала бы 14 констант.
// v3 (2026-08-17): ШЕСТЬ ПОСТЕРОВ от Ирены, разноцветные (было единой малиновой
// серией). Заменены ТОЛЬКО {slug}-poster.webp у sleep, antichaos, gut-body,
// woman-body, nutrition, glutes; широкие версии и лотос rejuvenation не тронуты.
// Исходники - лендскейпные КАРТОЧКИ (чёрное поле по краям, скруглённые углы, бейдж
// с глифом в правом верхнем углу), поэтому кроп в два шага: обрезка по содержимому,
// затем 3:4. nutrition центральный кроп резал по кругу тарелки, поэтому он вписан
// ЦЕЛИКОМ, фон добит размытой копией себя с растушёвкой кромки на 90px (плоская
// подложка не годится: на ней видны скруглённые углы карточки, плитка читается
// наклейкой).
// woman-body в библиотеке НЕ используется (ЖКТ и тело - один спринт): лежит как
// ассет под шапку дорожки «только тело».
// v4 (2026-08-17): antichaos переведён с вписывания на ТЕСНЫЙ кроп. Вписанный мозг
// был мелким, а сверху на него ложится ещё filter приглушения черновика - плитка
// читалась бледным пятном. Тесный кроп срезает лобную часть и края мозжечка, зато
// средняя яркость плитки под фильтром выросла с 0.007 до 0.012, а контраст заголовка
// под фильтром не пострадал (11.02 -> 10.89 при пороге AA 4.5).
// v7 (2026-10-01): постеры ужаты 800x600 -> 520x390 (3x от коробки 173x130), вес
// полки 338 -> 165 КБ. Делает biohack/tools/irenabio-app/shrink_posters.py.
// ⚠️ COVER_V ЖИВЁТ ВНУТРИ ЭТОГО ФАЙЛА, поэтому его бамп ТРЕБУЕТ бампа app.js?v= в
// index.html. Иначе браузер отдаст закэшированный бандл со старым COVER_V и старую
// картинку - счётчик обложек сам себя не доставит.
const COVER_V = 8;
// ICON_V здесь СОЗНАТЕЛЬНО НЕТ. Иконки плиток, медальон Подружки и аватар стоят
// статикой в index.html и версионируются прямо в src (`icons/…png?v=N`). Константа
// в JS их не касалась бы и стала бы вторым источником правды, который молча
// разъезжается с разметкой. Меняете картинку под тем же именем - правьте ?v= в
// index.html (там же, где счётчики бандла).
// Слаг приходит из БД и уезжает в CSS url(...) - пропускаем только безопасный набор.
// Кавычка или скобка в значении сломала бы правило, а то и подставила чужую картинку.
function coverUrl(slug, kind) {
  const s = String(slug == null ? "" : slug);
  if (!/^[a-z0-9-]{1,40}$/.test(s)) return null;
  return "covers/" + s + "-" + kind + ".webp?v=" + COVER_V;
}
// Затемнения из макета. На обложку ложится текст, и без подложки белый заголовок
// на светлой части картинки нечитаем. Картинки нарисованы объектом справа и тёмной
// левой третью - затемнение слева по ним не бьёт.
// Стоп .05 стоит на 78%, а не на 62% из макета: числа макета считались под другую,
// более тёмную слева картинку, на живых обложках (лотос, nutrition, gut-body) свет
// доходит левее и подзаголовок ложился на светлое. Правка владельца 2026-08-16.
const COVER_SHADE_HOME = "linear-gradient(100deg, rgba(24,6,18,.82) 0%, rgba(24,6,18,.55) 34%, rgba(24,6,18,.05) 78%, transparent)";
const COVER_SHADE_DAY = "linear-gradient(to top, #0B080C 0%, rgba(11,8,12,.55) 40%, rgba(11,8,12,.15) 100%)";
// У экрана спринта затемнение СВОЁ (.listcover в макете): плотнее дневного, потому
// что под заголовком сразу идёт строка прогресса, а не воздух.
const COVER_SHADE_SPRINT = "linear-gradient(to top, #0B080C 0%, rgba(11,8,12,.6) 42%, rgba(11,8,12,.2) 100%)";
// Красим ВСЕГДА, и при отсутствии слага тоже: пустая строка снимает инлайн-стиль и
// возвращает градиент-заглушку из CSS. Без этого обложка прошлого экрана залипала бы
// на спринте, у которого своей картинки ещё нет.
function paintCover(el, slug, kind, shade) {
  if (!el) return;
  const url = coverUrl(slug, kind);
  el.style.backgroundImage = url ? (shade ? shade + ", " : "") + "url('" + url + "')" : "";
  // Метка для CSS: у отдельных обложек свой кадр (relationships прижата к верху, как в
  // шторке витрины). Пустая строка снимает правило, когда обложка сменилась.
  el.setAttribute("data-cover", url ? slug : "");
}
// Спринт, которому принадлежит день. get-day отдаёт day.sprint_id, а cover_slug уже
// лежит в homeData - отдельный запрос за обложкой не нужен.
function sprintById(id) {
  const own = homeSprints(homeData).find((s) => s.id === id);
  if (own) return own;
  // У гостьи homeData нет вовсе: обложку бесплатного дня берём из состава витрины.
  return scSprints().find((s) => s.id === id) || null;
}

function fmtDateRu(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });
}
// ДД.ММ.ГГГГ (экран управления подпиской). Пустая строка при кривой дате.
function fmtDateDots(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getDate()) + "." + p(d.getMonth() + 1) + "." + d.getFullYear();
}
// Адаптивный заголовок: длинный (>18 символов) -> мельче (23px) и переносится в 2 строки, БЕЗ многоточия.
// Порог .long поднят с 18 до 26: базовый кегль героя вырос до 40px, и на нём
// заголовок в 20-25 знаков нормально ложится в две строки. Ронять до 30px имеет
// смысл только на действительно длинных именах дней, которых в базе хватает.
// Названия спринтов (23.11.2026): однобуквенный предлог или союз (в, и, с, к, о, у, а) не
// остаётся в конце строки, «Мужские потребности в / отношениях». Неразрывный пробел после
// него ставится только при выводе, в базе название прежнее. Цикл: подряд идущие («и в»).
function glueShortWords(t) {
  let s = String(t || ""), prev;
  do { prev = s; s = s.replace(/(^|[\s\u00A0])([вискоуаВИСКОУА])[ \t]+/g, "$1$2\u00A0"); } while (s !== prev);
  return s;
}
function setHeadline(el, text) {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("long", (text || "").length > 26);
}

// Знаменатель счётчика: у идущего спринта - заявленная длина, у архивного её тоже
// приводили к фактическому числу дней (правило estimated_days). Пусто -> сколько есть.
function denomOf(sprint, days) {
  return sprint && sprint.estimated_days ? sprint.estimated_days : ((days && days.length) || 0);
}

// Имя дня иногда СОВПАДАЕТ с именем спринта: в базе на 18.08 такой день ровно один
// («День 1. Омоложение изнутри» в спринте «Омоложение изнутри»), но появиться может
// любой - тексты заливаются пачками из канала. Печатать одно и то же дважды подряд
// нельзя, поэтому повтор снимается ИЗ КИКЕРА: там название спринта служебное, а в
// заголовке оно несёт день. Ничего не выдумываем и ничего не прячем.
function sameTitle(a, b) {
  const norm = (x) => String(x || "").toLowerCase().replace(/ё/g, "е")
    .replace(/[^0-9a-zа-я]+/g, " ").trim();
  return !!norm(a) && norm(a) === norm(b);
}

// Кикер героя: "НАЗВАНИЕ СПРИНТА · ДЕНЬ N". Названия приходят из базы и длинные
// бывают («Здоровый ЖКТ и женское тело» просит 326px при коробке 314 на iPhone 14),
// поэтому строке РАЗРЕШЁН ПЕРЕНОС - решение владельца 18.08. Мельчить кегль под редкий
// случай не стали: кикер служебный, две строки его не портят, а резать название или
// прятать номер дня хуже. Перенос естественный, БЕЗ text-wrap: balance - иначе движок
// делит само название, а так на вторую строку уходит "· День N" целиком.
function setKicker(el, title, tail) {
  if (!el) return;
  // Пустое название = кикер из одного хвоста ("ДЕНЬ 1"). Так снимается тавтология,
  // когда имя дня совпадает с именем спринта - см. sameTitle ниже.
  if (!String(title || "").trim()) { el.textContent = String(tail); return; }
  // Хвост склеен НЕРАЗРЫВНЫМИ пробелами, а перед точкой стоит обычный: тогда
  // единственное место переноса - стык названия и хвоста, и на вторую строку уходит
  // «· День 6» целиком. Без этого строка ломалась ПОСЛЕ точки и та висела
  // в конце первой строки.
  el.textContent = title + " \u00b7\u00a0" + String(tail).replace(/ /g, "\u00a0");
}

// КУДА ВЕДЁТ НАЗАД С ЧЕКАУТА. null = пришли СНАРУЖИ (прямая ссылка, первый заход,
// маршрутизация при отсутствии доступа) - возвращать некуда, кнопки быть не должно.
// Значение ставят только те переходы, которые ведут на чекаут ИЗНУТРИ приложения.
// Внутренние возвраты на сам чекаут (с выбора валюты, с ожидания оплаты) его НЕ трогают.
let checkoutBackTo = null;
function checkoutBack() {
  const t = checkoutBackTo;
  checkoutBackTo = null;
  setOrderSrc("");
  if (t === "subscription") { openSubscription(); return; }
  if (t === "login") { showLogin(); return; }
  if (t === "home") { backToHome(); return; }
  if (t === "showcase") { showShowcase(); return; }
  if (t === "urok") {
    // Кадр кассы лежит в истории поверх кадра урока: снимаем его, и «назад» браузера
    // потом уведёт с урока на витрину, а не на второй такой же урок. Урок откроет
    // разбор якоря (hashchange на #urok). Кадра кассы нет (пришли иначе) - открываем сами.
    if (location.hash === "#checkout") { history.back(); return; }
    openUrok(true);
    try { history.replaceState({ sc: "urok" }, "", "#urok"); } catch (e) {}
    return;
  }
  if (t === "day" && currentDayId) {
    openFreeDay(currentDayId, null, true);
    // Адрес обязан вернуться ко дню. Без этого в строке остаётся #checkout, и
    // перезагрузка страницы открыла бы кассу, из которой женщина только что ушла.
    // Меняем ЗАМЕНОЙ записи, а не новой: лишний кадр заставил бы жать "назад" дважды.
    try { history.replaceState({ sc: "day", arg: currentDayId }, "", "#day"); } catch (e) {}
    return;
  }
  showStart();
}

// Блок "Вы вошли как ... Войти другой почтой / Выйти" на чекауте. Сессия ЕСТЬ, а
// доступа нет - женщина попала сюда из routeHomeOrCheckout (no_account /
// no_subscription / expired) и раньше не имела ни одного выхода, кроме оплаты.
// Почту берём из самой сессии: ровно та, с которой attach-web-identity сверяет заказ.
// Без сессии блок скрыт: человеку с улицы выходить неоткуда, у него есть back.
// Почта живой сессии или null. Без сети: getSession читает хранилище.
async function sessionEmail() {
  if (!sb || !hasStoredSession()) return null;
  try {
    const { data } = await sb.auth.getSession();
    return (data && data.session && data.session.user && data.session.user.email) || null;
  } catch (e) { return null; }
}
// Общий блок "Вы вошли как ..." для чекаута и экрана подписки без дома.
// Возвращает почту сессии (null - блок скрыт).
async function fillSessionBlock(boxId, emailId) {
  const box = document.getElementById(boxId);
  const emailEl = document.getElementById(emailId);
  if (box) box.hidden = true;
  const email = await sessionEmail();
  if (!email) return null;
  if (emailEl) emailEl.textContent = email;
  if (box) box.hidden = false;
  return email;
}
async function fillCheckoutSession() {
  const email = await fillSessionBlock("checkout-session", "checkout-session-email");
  const g = document.getElementById("checkout-guest-login"); if (g) g.hidden = !!email;
  lockCheckoutEmail(email);
  coShortFill();
  if (email) loadKeptPrice();   // вошедшая на кассе: узнать, сохраняется ли её прежняя цена
}
// Прежняя цена вошедшей (01.12.2026): тот же web-subscription, что экран подписки. Нет ответа - обычная цена,
// а сервер всё равно сверит сумму при оплате (price_changed).
async function loadKeptPrice() {
  try {
    const token = await getToken();
    if (!token) return;
    const r = await sbFetch(WEB_SUB_URL, { method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token } }, { retry: true });
    const sub = r.state === "ok" && r.data && r.data.ok ? r.data.subscription : null;
    if (sub) coCard = coPaidByCard(sub);
    setKeptPrice(sub && sub.kept_price);
    setCoSubGrace(sub && sub.status === "grace");
    if (els.viewCheckout && !els.viewCheckout.hidden) checkoutFillPrice();
  } catch (e) {}
}
// Почта залогиненной подставляется и ЗАКРЫВАЕТСЯ от правки: другой адрес в форме =
// новый person (create-checkout резолвит person по строке из формы), деньги взяты,
// доступа нет, дневник и история остались у старого. Сменить адрес можно только
// через "Войти другой почтой" - осознанно, с выходом из сессии.
// readCheckoutEmail и путь оплаты не меняются: они читают то же els.email.value.
function lockCheckoutEmail(email) {
  if (!els.email) return;
  if (email) {
    els.email.value = email;
    els.email.readOnly = true;
    rememberEmail(email);
    showEmailError("");
  } else {
    els.email.readOnly = false;
  }
  coEmailSync();
}
// Выход по ссылке с data-session-exit: "login" -> экран входа (сменить почту),
// "start" -> стартовый экран. Тот же signOut, что и в меню дома.
async function sessionExit(target) {
  try { if (sb) await sb.auth.signOut(); } catch (e) {}
  forgetEmail();
  setKeptPrice(null);   // чужая прежняя цена не остаётся на кассе после выхода
  setCoSubGrace(false);
  coMember = coCard = false;
  if (els.email) els.email.value = "";   // следующий чекаут начинается с чистого поля
  lockCheckoutEmail(null);
  if (target === "login") showLogin(); else showStart();
}
document.addEventListener("click", (e) => {
  const a = e.target && e.target.closest ? e.target.closest("[data-session-exit]") : null;
  if (!a) return;
  e.preventDefault();
  sessionExit(a.getAttribute("data-session-exit"));
});
// «Уже есть подписка? Войти» на кассе у гостьи (24.10.2026): подписчица с протухшим входом
// не платит второй раз, а входит. Назад со входа ведёт на витрину (login-back).
document.getElementById("checkout-to-login")?.addEventListener("click", (e) => { e.preventDefault(); track("co_login"); showLogin(); });

// Откуда открыта касса (10.11.2026), поле d события checkout: sheet:<метка шторки>, day:<спринт:день>,
// demo-oneday | demo-oneday-end | demo-workout | demo-workout-end (из ?from= при ?buy=1), bar (нижняя
// полоса витрины), sc_buy (карточка подписки на витрине), urok, buy_link (?buy=1 без from, лендинг).
let checkoutFrom = "";
function showCheckout() {
  hideEntryViews();
  hidePayFlowExtra();
  // Шапка с плашкой "И" - от старого дизайна. На чекауте и дальше по платёжному пути
  // её нет: экран стал обычным экраном-задачей со своим заголовком и кнопкой назад,
  // как день, спринт и подписка. На экранах входа она остаётся - там это единственное,
  // что говорит новому человеку, куда он попал.
  if (siteHeader) siteHeader.hidden = true;
  if (siteFooter) siteFooter.hidden = true;
  const backBtn = document.getElementById("checkout-back");
  if (backBtn) backBtn.hidden = !checkoutBackTo;
  if (els.viewHome) els.viewHome.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;   // мост Lava не должен висеть под чекаутом
  els.viewPassword.hidden = true;
  els.viewAccess.hidden = true;
  clearLavaReturn();   // ушли на чекаут -> сбрасываем незавершённый Lava-возврат (ложный мост)
  coStepClose(true);   // касса всегда открывается с кнопок
  coGoFree();
  els.viewCheckout.hidden = false;
  fillCheckoutSession();   // блок выхода для залогиненной; без сессии остаётся скрытым
  // существующая инициализация чекаута (ровно как было на старте) - оплатная ветка не тронута
  // Неизвестный тариф в адресе (в т.ч. старая ссылка ?plan=test) МОЛЧА игнорируется:
  // readPlanFromUrl подставляет значение, только если оно есть в PLANS, иначе остаётся
  // тариф по умолчанию. Женщина, открывшая разошедшуюся ссылку, видит обычный чекаут.
  readPlanFromUrl();
  writePlanToUrl();
  paintSelected();
  // Прямой заход на кассу (?buy=1): витрины не было, цены ещё нет. Догружаем и дописываем.
  if (!publicData) loadPublicLibrary().then(updateRecurrentNote).catch(() => {});
  applyCountryPay();
  if (!coShort()) coReviews();
  // d = откуда пришла (10.11.2026): метку ставит тот, кто открывает кассу (checkoutFrom), и она
  // гасится здесь же. Внутренние возвраты на кассу (назад с выбора валюты и т.п.) идут с пустой d.
  track("checkout", checkoutFrom, true);
  checkoutFrom = "";
  coMeasureStart();
  coSeen();
}
// ЗАМЕР (17.12.2026). co_render: касса впервые нарисована (второй кадр после показа), d = "<buy|offer|renew>:<мс от
// начала загрузки>" при заходе сразу на кассу, "in" - открыли изнутри. Пара к раннему маяку buy_open в index.html.
// co_price: цена целиком попала на экран. Оба раз за загрузку страницы.
const CO_DIRECT = (function () {
  try { const q = new URLSearchParams(location.search); return q.get("buy") === "1" ? "buy" : OFFER_IN_URL ? "offer" : q.get("renew") === "1" ? "renew" : ""; }
  catch (e) { return ""; }
})();
let coSeenDone = false;
var paidBack = false;   // адрес возврата ?tribute=ok | ?lava=ok, ставит разбор адреса внизу файла
function coSeen() {
  if (coSeenDone) return;
  coSeenDone = true;
  requestAnimationFrame(() => requestAnimationFrame(() => track("co_render", CO_DIRECT ? CO_DIRECT + ":" + Math.round(performance.now()) : "in")));
  const price = document.getElementById("plan-price-1m");
  if (!price || typeof IntersectionObserver !== "function") return;
  const io = new IntersectionObserver((es) => {
    if (es.some((x) => x.isIntersecting && x.intersectionRatio >= 0.95)) { io.disconnect(); track("co_price"); }
  }, { threshold: [0.95, 1] });
  io.observe(price);
}

// ОТЗЫВЫ ДО/ПОСЛЕ НА КАССЕ (16.12.2026). Карточки как на лендинге irenabio.com, файлы свои (assets/dp):
// с лендинга не грузим. Кадры пересняты из исходников 16.12: живот виден целиком, масштаб у пары одинаковый.
// mh - высота скриншота сообщения при ширине 600 (0 = сообщения нет), чтобы карточка не прыгала при загрузке.
// Пары 14, 15 и 16 с лендинга сюда не берём (решение владельца 16.12.2026).
// Сообщения 11 и 12 обрезаны до главных строк: высоту ленты задаёт самая высокая карточка, длинные оставляли пустоту в остальных.
// Порядок (17.12.2026): сначала долгие сроки. У 9, 10 и 11 плашек со сроком нет (были «за 4/5/6 дней», решение владельца).
// Замена картинки с тем же именем = бамп CO_REV_V.
const CO_REV_V = "2";
const CO_REVIEWS = [
  { n: 1, term: "за 8 месяцев", view: "сбоку", q: "", mh: 237 },
  { n: 2, term: "за 2 месяца", view: "спереди", q: "", mh: 219 },
  { n: 3, term: "за 1 месяц", view: "спереди", q: "", mh: 221 },
  { n: 4, term: "за 3 недели", view: "сбоку", q: "", mh: 174 },
  { n: 5, term: "за 3 недели", view: "сбоку", q: "", mh: 139 },
  { n: 6, term: "за 2,5 недели", view: "спереди", q: "Влезла в лыжные штаны", mh: 228 },
  { n: 9, term: "", view: "сбоку", q: "", mh: 212 },
  { n: 7, term: "за 12 дней", view: "спереди", q: "", mh: 276 },
  { n: 10, term: "", view: "сбоку", q: "«Врач посоветовал качать пресс, и стало не просто хуже, стало ужасно»", mh: 228 },
  { n: 12, term: "за 1,5 недели", view: "сбоку", q: "", mh: 204 },
  { n: 11, term: "", view: "спереди", q: "6 дней подряд тренировка по утрам", mh: 98 },
  { n: 8, term: "за 1 неделю", view: "сбоку", q: "", mh: 228 },
  { n: 13, term: "", view: "спереди", q: "", mh: 150 },
];
function coReviews() {
  const box = document.getElementById("co-rev"), list = document.getElementById("co-rev-list");
  if (!box || !list) return;
  box.hidden = false;
  if (!list.children.length) {
    const img = (name, h, alt, cls) => '<img' + (cls ? ' class="' + cls + '"' : "") + ' src="assets/dp/' + name + ".webp?v=" + CO_REV_V +
      '" width="600" height="' + h + '" alt="' + alt + '" loading="lazy" decoding="async">';
    const ph = (c, s, label) => '<div class="co-rev-ph">' + img("dp-" + c.n + "-" + s, 800, label + ", " + c.view) + "<span>" + label + "</span></div>";
    list.innerHTML = CO_REVIEWS.map((c) => '<figure class="co-rev-card"><div class="co-rev-pair">' + ph(c, "do", "До") + ph(c, "posle", "После") + "</div>" +
      (c.term ? '<span class="co-rev-term">' + c.term + "</span>" : "") +
      (c.q ? "<figcaption>" + c.q + "</figcaption>" : "") +
      (c.mh ? img("dp-" + c.n + "-msg", c.mh, "Её сообщение Ирене", "co-rev-msg") : "") + "</figure>").join("");
    coRevDesktop(list);
  }
}
// Лента отзывов на компьютере (17.12.2026): стрелки на одну карточку, перетаскивание мышью, затухание края.
// Тачпад и колёсико вбок листают сами (overflow-x). Вертикальное колёсико не перехватываем: страница должна ехать.
// Устройство без мыши не трогаем вовсе.
function coRevDesktop(list) {
  if (!window.matchMedia || !matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  const prev = document.getElementById("co-rev-prev"), next = document.getElementById("co-rev-next");
  if (!prev || !next) return;
  const step = () => { const c = list.children; return c.length > 1 ? c[1].offsetLeft - c[0].offsetLeft : list.clientWidth; };
  const max = () => list.scrollWidth - list.clientWidth;
  const go = (i) => list.scrollTo({ left: Math.max(0, Math.min(max(), i * step())), behavior: "smooth" });
  const sync = () => {
    const x = list.scrollLeft, end = x >= max() - 2;
    list.classList.toggle("is-end", end); list.classList.toggle("is-mid", x > 2 && !end);
    prev.disabled = x <= 2; next.disabled = end;
  };
  prev.addEventListener("click", () => go(Math.ceil(list.scrollLeft / step() - 0.05) - 1));
  next.addEventListener("click", () => go(Math.floor(list.scrollLeft / step() + 0.05) + 1));
  list.addEventListener("scroll", sync, { passive: true });
  window.addEventListener("resize", sync);
  let from = null;   // { x, left } пока кнопка мыши зажата
  list.addEventListener("dragstart", (e) => e.preventDefault());   // иначе браузер тащит саму картинку
  list.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    from = { x: e.clientX, left: list.scrollLeft };
  });
  window.addEventListener("pointermove", (e) => {
    if (!from) return;
    const dx = e.clientX - from.x;
    if (Math.abs(dx) > 4) list.classList.add("is-drag");
    if (list.classList.contains("is-drag")) list.scrollLeft = from.left - dx;
  });
  const drop = () => {
    if (!from) return;
    const start = from.left, moved = list.scrollLeft - start; from = null;
    if (!list.classList.contains("is-drag")) return;
    // Докручиваем до карточки в сторону движения: хватает пятой части её ширины.
    const r = list.scrollLeft / step(), i = moved > 0 ? Math.ceil(r - 0.2) : Math.floor(r + 0.2);
    go(i);
    setTimeout(() => { if (!from) list.classList.remove("is-drag"); }, 450);   // прилипание вернуть после докрутки
  };
  window.addEventListener("pointerup", drop);
  window.addEventListener("pointercancel", drop);
  sync();
}

// ЗАМЕР ПЕРВОГО ЭКРАНА КАССЫ (01.12.2026): почему почту вводят 174 из 771 открывших кассу.
// За один показ кассы: co_t 5/15/30/60 (касса на экране и вкладка видна столько секунд), co_focus (нажала
// в поле почты), co_scroll 50/100 (прокрутила, если экран длиннее окна), co_leave «<секунд>:<как>»
// (hide = свернула или закрыла, back, login, pay = ушла на платёжку). Браузер (Инстаграм или обычный)
// счётчик пишет сам. co_t не зависит от того, успеет ли браузер отправить co_leave при закрытии:
// во встроенном браузере Инстаграма закрытие окна часто не даёт отправить ничего.
// Только track(), платёжный путь и суммы не трогаются.
const coM = { on: false, t0: 0, timers: [], sent: new Set() };
function coMeasureStart() {
  if (coM.on) return;
  coM.on = true; coM.t0 = Date.now(); coM.sent = new Set();
  coM.timers.forEach(clearTimeout);
  coM.timers = [5, 15, 30, 60].map((s) => setTimeout(() => {
    if (coM.on && !document.hidden && els.viewCheckout && !els.viewCheckout.hidden) coMeasureOnce("co_t", String(s));
  }, s * 1000));
}
function coMeasureOnce(ev, d) {
  const k = ev + "|" + d;
  if (coM.sent.has(k)) return;
  coM.sent.add(k); track(ev, d);
}
function coMeasureEnd(how) {
  if (!coM.on) return;
  coM.on = false;
  coM.timers.forEach(clearTimeout); coM.timers = [];
  track("co_leave", Math.min(600, Math.round((Date.now() - coM.t0) / 1000)) + ":" + how);
}
document.getElementById("email")?.addEventListener("focus", () => { if (coM.on) coMeasureOnce("co_focus", ""); });
window.addEventListener("scroll", () => {
  if (!coM.on) return;
  const h = document.documentElement.scrollHeight, v = window.innerHeight;
  if (h <= v + 40) return;   // экран целиком влез: прокручивать нечего
  const p = window.scrollY / (h - v);   // доля пути прокрутки: 0 = верх, 1 = низ экрана
  if (p >= 0.5) coMeasureOnce("co_scroll", "50");
  if (p >= 0.95) coMeasureOnce("co_scroll", "100");
}, { passive: true });
document.addEventListener("visibilitychange", () => { if (document.hidden) coMeasureEnd("hide"); });
window.addEventListener("pagehide", () => coMeasureEnd("hide"));
// Сторож каркаса дома. Условие проверяется В МОМЕНТ срабатывания, а не по флагам:
// так его нельзя забыть снять из нового экрана. Ушли с каркаса - сторож промолчит.
const HOME_WAIT_LIMIT_MS = 12000;
let homeWaitTimer = null;
function homeWaitWatch(retry) {
  clearTimeout(homeWaitTimer);
  homeWaitTimer = setTimeout(() => {
    const loading = homeEls && homeEls.loading;
    const state = {
      есть_узел: !!loading,
      загрузка_скрыта: loading ? loading.hidden : null,
      дом_скрыт: els.viewHome ? els.viewHome.hidden : null,
      текст: loading ? (loading.textContent || "").slice(0, 40) : null,
      сессия: !!(sb && hasStoredSession()),
    };
    if (!loading || loading.hidden || !els.viewHome || els.viewHome.hidden) { return; }
    console.warn("home shell watchdog: вердикта нет дольше " + HOME_WAIT_LIMIT_MS + " мс");
    // Вердикта нет дольше срока. "Проверяем доступ" навсегда - недопустимо.
    // Есть сохранённая сессия -> это про связь, ей экран связи с "Повторить".
    // Нет сессии -> она гостья, её домашний экран это витрина.
    if (sb && hasStoredSession()) showConnection(retry || (() => routeHomeOrCheckout()));
    else showShowcase();
  }, HOME_WAIT_LIMIT_MS);
}

function showHomeShell() {
  hideEntryViews();
  hidePayFlowExtra();
  if (siteHeader) siteHeader.hidden = true;
  if (siteFooter) siteFooter.hidden = true;
  els.viewCheckout.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
  els.viewPassword.hidden = true;   // приходим из платёжного возврата -> прячем экран пароля
  els.viewAccess.hidden = true;     // старая заглушка "Доступ открыт" больше не показывается
  els.viewHome.hidden = false;
  homeEls.loading.textContent = "Загрузка…";   // сброс счётчика попыток от прошлого захода
  homeEls.loading.hidden = false;
  homeEls.content.hidden = true;
  homeWaitWatch();
}

// ===================== БИБЛИОТЕКА СПРИНТОВ =====================
// Ответ get-home бывает двух форм: старой (sprint + days) и новой (sprints[]).
// Сворачиваем обе к одному списку, чтобы остальной код о разнице не знал.
let currentSprintId = null;   // спринт, показанный на доме

function homeSprints(data) {
  if (!data) return [];
  if (Array.isArray(data.sprints) && data.sprints.length) return data.sprints;
  if (data.sprint) return [Object.assign({}, data.sprint, { days: data.days || [] })];
  return [];
}
// «Отдельные выпуски» (kind=episodes от get-home, 03.10.2026): подкасты Ирены вне спринтов.
// Живут спринтом особого вида: своя полка внизу «Всех спринтов», дни называются выпусками,
// текущим спринтом (герой дома) не становятся никогда. На витрину их не отдаёт get-public.
const isEpisodes = (s) => !!s && s.kind === "episodes";
// Всё, что не обычный спринт: выпуски и скрытый контейнер справочника (kind=handbook, 03.10).
// Ни то, ни другое не бывает текущим спринтом.
const isSideSprint = (s) => !!s && !!s.kind && s.kind !== "sprint";

// Текущий = идущий спринт. Если идущего нет (библиотека из одних архивных) -
// тот, в котором женщина остановилась на середине, иначе первый по порядку.
function pickCurrentSprint(sprints, completed, chosenId) {
  // ЧЕРНОВИКИ ОТСЕИВАЕМ ПЕРВЫМ ДЕЛОМ. С 2026-08-17 get-home отдаёт и draft, а
  // фолбэк ниже возвращает sprints[0] - незалитый «Анти-хаос» с order_index=12
  // стоит в списке РАНЬШЕ всех залитых и стал бы «текущим» на доме, ведя женщину
  // в пустой спринт. Сейчас до фолбэка дело не доходит только потому, что active
  // существует; это везение, а не гарантия - активного может не оказаться.
  sprints = sprints.filter((s) => s.status !== "draft" && !isSideSprint(s));
  // ЯВНЫЙ ВЫБОР ЖЕНЩИНЫ ПЕРЕВЕШИВАЕТ ВСЁ (persons.current_sprint_id, 18.08). До этого
  // "текущий" вычислялся каждый раз заново, и отметка дня в чужом спринте могла увести
  // герой: при отсутствии активного спринта фолбэк ниже выбирает по ЧИСЛУ пройденных
  // дней, а оно меняется от любой отметки. Замер в стенде: ничья 2:2, одна отметка в
  // соседнем спринте - и герой уехал туда.
  // Санитайз обязателен: сохранённый спринт мог быть удалён или стать черновиком,
  // и тогда женщина осталась бы с пустым героем. Не нашли - идём в прежний порядок.
  if (chosenId) {
    const chosen = sprints.find((s) => s.id === chosenId);
    if (chosen) return chosen;
  }
  const active = sprints.find((s) => s.status === "active");
  if (active) return active;
  let best = null, bestDone = -1;
  for (const s of sprints) {
    const days = s.days || [];
    const done = days.filter((d) => completed.has(d.id)).length;
    if (done > 0 && done < days.length && done > bestDone) { best = s; bestDone = done; }
  }
  return best || sprints[0] || null;
}

// ===================== ПОДКАСТ =====================
// Ирена выпускает подкаст каждый день, и приложение обязано это показывать: иначе
// женщина заходит и видит одно и то же. Отдельной сущности НЕТ - берём самый свежий
// по publish_at день из тех, что уже приехали в get-home (он отдаёт дни ВСЕХ спринтов
// вместе с publish_at, а с 18.08 ещё и audio_seconds у пяти самых свежих).
//
// КАРТОЧКА ОТВЕЧАЕТ НА ВОПРОС "что нового у Ирены", а не "что тебе делать": по спринту
// женщины она НЕ фильтруется и НЕ прячется при совпадении с героем. Исчезающий через
// день блок читался бы как поломка - сегодня есть, завтра нет, и непонятно почему.
//
// НАЗВАНИЕ "Подкаст" (решение Ирены 18.08): оно называет вещь и ничего не обещает про
// свежесть. "Свежий выпуск", "Тема дня" и "Сейчас в канале" все намекают на актуальность,
// а пока перенос отстаёт от канала, это обещание ложное.
//
// ДАТЫ В СЛУЖЕБНОЙ СТРОКЕ НЕТ, И ТОЧКИ "вышло сегодня" ТОЖЕ. Причина та же: дата
// подчёркивала, что платформа не поспевает за каналом. Вернём обе вместе с полуавтоматом
// заливки, когда отставание уйдёт и дата станет преимуществом. Помощники fmtLiveDate и
// daysApart НАРОЧНО оставлены живыми под этот возврат, вызовов у них сейчас нет.
// ПОТОЛОК СВЕЖЕСТИ: старше двух недель - карточки нет вовсе.
const LIVE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function pickLiveDay(data) {
  const now = Date.now();
  let best = null;
  for (const s of homeSprints(data)) {
    // Черновики пропускаем: их спринт в библиотеке даже не нажимается, и вести
    // женщину в день незалитого спринта нельзя.
    if (s.status === "draft") continue;
    if (s.kind === "handbook") continue;   // записи справочника - не «что нового у Ирены»
    for (const d of (s.days || [])) {
      const t = d && d.publish_at ? Date.parse(d.publish_at) : NaN;
      if (!Number.isFinite(t) || t > now) continue;   // get-home фильтрует будущее, но не полагаемся
      if (!best || t > best.t) best = { day: d, sprint: s, t };
    }
  }
  if (!best || now - best.t > LIVE_MAX_AGE_MS) return null;
  return best;
}

// "сегодня" / "вчера" / "16 августа". Формат С ЧИСЛОМ даёт родительный падеж; без дня
// месяца ru-RU возвращает именительный ("август"), на этом уже обжигались на экране
// подписки. Считаем по КАЛЕНДАРНЫМ суткам, а не по разнице в часах: выпуск в 7 утра
// и заход в 23 - это всё ещё "сегодня".
function daysApart(ms) {
  const a = new Date(ms), b = new Date();
  const da = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const db = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((db - da) / 86400000);
}
function fmtLiveDate(iso, ms) {
  const n = daysApart(ms);
  if (n <= 0) return "сегодня";
  if (n === 1) return "вчера";
  try {
    return new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
  } catch (e) { return ""; }
}

function renderLive(data, completed) {
  const el = homeEls.live;
  if (!el) return;
  const live = pickLiveDay(data);
  if (!live) { el.hidden = true; el.removeAttribute("data-day-id"); return; }
  el.hidden = false;
  el.setAttribute("data-day-id", live.day.id);
  homeEls.liveTitle.textContent = dayShortTitle(live.day.title);
  // Длительность необязательна: get-home отдаёт её только у пяти самых свежих дней,
  // и у дня без подкаста её нет вовсе. Нет - строка остаётся без минут.
  const secs = Number(live.day.audio_seconds || 0);
  const mins = secs > 0 ? Math.max(1, Math.round(secs / 60)) + "\u00a0мин" : "";
  // Пройденный выпуск НЕ прячем: карточка про то, что нового у Ирены, а не про то,
  // что женщине делать. Метка снимает вопрос "я это уже слушала?".
  const done = completed && completed.has(live.day.id) ? "пройдено" : "";
  // Кикер несёт ВСЁ служебное: название блока, минуты и метку "пройдено".
  // Отдельной строки под названием больше нет (правка Ирены): в ней оставались
  // одни минуты, и ради них держать третью строку в карточке незачем.
  // РАЗДЕЛИТЕЛЬ склеен как в кикере героя: обычный пробел ПЕРЕД точкой и
  // неразрывный ПОСЛЕ, плюс неразрывные внутри сегментов. Иначе перенос на
  // узком экране оставлял точку висеть в конце строки, а "26" отрывал от "мин".
  homeEls.liveKick.textContent = ["Подкаст\u00a0дня", mins, done]
    .filter(Boolean).join(" \u00b7\u00a0");
}

// Рендер дома из ответа get-home (реальные данные)
function renderHome(data) {
  if (paidBack) trackPaid();   // вошедшая вернулась с Tribute или Lava с успехом, и доступ открыт
  payTriedAt = (readPayTry() || {}).ts || payTriedAt;   // для окна «Оплата не прошла»: только что платила
  clearPayTry();   // дом = доступ есть, неудачная попытка оплаты больше не актуальна
  coMember = true;
  // Отказ списания и отключённое продление бывают только у оплаченной подписки: касса сразу с верным текстом.
  if (data.pay_mode !== "once" && (data.status === "grace" || data.cancelled)) coCard = true;
  homeData = data;   // сохраняем для экранов спринт/день и обновления прогресса
  navStack = [];     // дом - основание стека: пришли сюда, история пройдена
  const completed = new Set((data.progress && data.progress.completed_day_ids) || []);
  const sprint = pickCurrentSprint(homeSprints(data), completed, data.current_sprint_id);
  currentSprintId = sprint ? sprint.id : null;
  const days = sprint && Array.isArray(sprint.days) ? sprint.days.slice().sort((a, b) => a.day_number - b.day_number) : [];
  const completedVisible = days.filter((d) => completed.has(d.id)).length;
  const nextDay = days.find((d) => !completed.has(d.id)) || null;
  const sprintTitle = sprint ? sprint.title : "";

  // Обложка героя = широкая картинка ТЕКУЩЕГО спринта. Нет слага -> градиент.
  paintCover(homeEls.hero, sprint && sprint.cover_slug, "wide", COVER_SHADE_HOME);

  // --- верхняя адаптивная карточка ---
  // Кикер несёт НАЗВАНИЕ СПРИНТА и номер дня ("ОМОЛОЖЕНИЕ ИЗНУТРИ · ДЕНЬ 2"):
  // женщина всегда видит, какой спринт и где она в нём. Заголовок - имя дня БЕЗ
  // префикса: заголовки в базе физически начинаются с "День N.", и без dayShortTitle
  // номер печатался дважды. Тот же помощник работает в списке дней спринта.
  function heroHtml(day, cta) {
    const sub = (day.subtitle || "").trim();
    return '<div class="home-kicker" id="home-kick"></div>' +
      '<div class="home-headline" id="home-hl"></div>' +
      (sub ? '<div class="home-subhead">' + escapeHtml(sub) + "</div>" : "") +
      ctaHtml('data-day-id="' + escapeHtml(day.id) + '"', "ti-player-play", cta);
  }
  // Одна анатомия пилюли на обе кнопки. Куда вести - решает АТРИБУТ: data-day-id ->
  // день, data-go="sprints" -> библиотека. Делегат в wireNav разбирает оба.
  function ctaHtml(attr, icon, label) {
    return '<div class="home-cta" ' + attr + ' role="button">' +
      '<span class="home-cta-ic"><i class="ti ' + icon + '"></i></span>' +
      "<span>" + escapeHtml(label) + "</span></div>";
  }

  // Обе "дневные" ветки героя рисуются одинаково, разница только в подписи кнопки.
  function heroDay(day, cta) {
    const short = dayShortTitle(day.title);
    homeEls.herobox.innerHTML = heroHtml(day, cta);
    // Совпало с именем спринта -> в кикере остаётся только "ДЕНЬ N", крупный
    // заголовок название сохраняет.
    setKicker(document.getElementById("home-kick"),
      sameTitle(short, sprintTitle) ? "" : sprintTitle, "День " + day.day_number);
    setHeadline(document.getElementById("home-hl"), short);
  }

  if (!sprint || days.length === 0) {
    homeEls.herobox.innerHTML =
      '<div class="home-headline">Скоро здесь появятся дни</div>' +
      '<div class="home-subhead">Контент готовится. Загляните чуть позже.</div>';
  } else if (completedVisible === 0) {
    // НОВИЧОК
    heroDay(days[0], "Начать");
  } else if (nextDay) {
    // ВЕРНУВШИЙСЯ
    heroDay(nextDay, "Продолжить");
  } else {
    // ВСЁ ПРОЙДЕНО. Номера дня тут нет - вместо него состояние спринта, иначе кикер
    // пришлось бы врать про "день N", которого женщина уже не увидит.
    // Два РАЗНЫХ повода попасть сюда, и путать их нельзя: спринт кончился совсем
    // (49 из 49) или женщина догнала выходящий спринт (12 из 28, остальные ещё не
    // вышли). В первом случае дальше идти НЕКУДА внутри спринта - кнопка ведёт в
    // библиотеку выбирать следующий; во втором звать никуда не надо, дни доедут сами.
    const whole = completedVisible >= denomOf(sprint, days);
    homeEls.herobox.innerHTML =
      '<div class="home-kicker" id="home-kick"></div>' +
      (whole
        // Заголовок числом, а не словом "пройден": слово уже стоит в кикере, а число
        // - это то, что женщина действительно сделала. plurDaysLeft склоняет (49 дней,
        // 31 день). Берётся ФАКТ (completedVisible), а не план: если дней вышло больше
        // заявленных, "30 дней позади" остаётся правдой.
        ? '<div class="home-headline">' + escapeHtml(plurDaysLeft(completedVisible)) + ' позади</div>' +
          '<div class="home-subhead">Дальше - любой спринт из библиотеки.</div>' +
          ctaHtml('data-go="sprints"', "ti-books", "К спринтам")
        : '<div class="home-headline">Вы прошли все доступные дни</div>' +
          '<div class="home-subhead">Новые дни появятся по мере выхода. Возвращайтесь.</div>');
    setKicker(document.getElementById("home-kick"), sprintTitle, whole ? "Пройден" : "Вы в графике");
  }

  // --- «все дни» в одну строку с кнопкой героя (03.10): шапка ниже на целую строку ---
  const heroCta = homeEls.herobox.querySelector(".home-cta");
  const ctaRow = document.createElement("div");
  ctaRow.className = "home-cta-row";
  if (heroCta) { heroCta.replaceWith(ctaRow); ctaRow.append(heroCta); }
  else homeEls.herobox.append(ctaRow);
  if (homeEls.allDays) ctaRow.append(homeEls.allDays);

  // --- прогресс (в герое, под кнопкой) ---
  const denom = denomOf(sprint, days);
  const hasProgress = !!sprint && days.length > 0;
  // НОВИЧОК: ни полосы, ни счётчика. Пустой трек и "0 из 28" читаются как
  // недогрузившаяся страница, а женщине в этот момент нужно одно - нажать "Начать".
  // Пилюля "все дни" остаётся: это единственный путь к списку дней с главной.
  const started = completedVisible > 0;
  if (homeEls.progressTrack) homeEls.progressTrack.hidden = !hasProgress || !started;
  if (homeEls.progressCount) {
    homeEls.progressCount.hidden = !hasProgress || !started;
    if (!started) homeEls.progressCount.textContent = "";   // не оставлять число от прошлого рендера
  }
  // В строке прогресса остался один счётчик: у новичка она не нужна вовсе.
  if (homeEls.progressRow) homeEls.progressRow.hidden = !hasProgress || !started;
  if (homeEls.allDays) homeEls.allDays.hidden = !hasProgress;
  if (hasProgress && started) {
    // Тильды у идущего спринта тут НЕТ (было "18 из ~14" в старой карточке): строка
    // в 10px на обложке должна читаться с одного взгляда, знак съедал её собранность.
    // Цена решения: если Ирена выпустит дней БОЛЬШЕ заявленных 28, счётчик покажет
    // "30 из 28" - лечится правкой estimated_days, а не тильдой.
    homeEls.progressCount.textContent = completedVisible + " из " + denom;
    // Math.max(2,…): один день из 28 - это 4%, но один из 90 дал бы 1%, и полоса
    // выглядела бы пустой, хотя дело сдвинулось. Сюда попадаем только с started.
    const pct = denom > 0 ? Math.max(2, Math.min(100, Math.round((completedVisible / denom) * 100))) : 100;
    homeEls.progressBar.style.width = pct + "%";
  }

  // --- свежий выпуск ---
  renderLive(data, completed);

  // --- статус подписки (карточка + подпись в меню отражают реальное состояние) ---
  // renderHome вызывается только при access=true -> состояние: active / grace / cancelled (не "истекла").
  const subGrace = data.status === "grace";
  const subCancelled = !!data.cancelled;
  const untilRu = data.valid_until ? fmtDateRu(data.valid_until) : "";
  // В grace доступ живёт до valid_until + 3 дня (ACCESS-CANON), и «продлите до» обязано
  // называть ЭТУ дату: valid_until в grace обычно уже в прошлом.
  // Отключившим (27.12.2026) - тоже настоящий день закрытия. Активным с продлением дата прежняя.
  const graceEndRu = subGrace && data.valid_until ? fmtDateRu(accessEndIso(data)) : "";
  const offEndRu = subCancelled && !subGrace && data.valid_until ? fmtDateRu(accessEndIso(data)) : "";
  homeEls.subUntil.textContent = untilRu ? ("до " + (graceEndRu || offEndRu || untilRu)) : "";
  const subTitleEl = document.getElementById("home-sub-title");
  // Разовый месяц (СБП, 06.10.2026): автопродления нет, за 3 дня до конца карточка зовёт продлить.
  const subOnce = data.pay_mode === "once" && !subGrace;
  const onceLeft = subOnce ? daysLeft(data.valid_until) : null;
  const onceWarn = subOnce && onceLeft != null && onceLeft <= 3;
  const subCardEl = document.getElementById("home-sub-card");
  if (subCardEl) subCardEl.classList.toggle("home-sub-warn", onceWarn);
  // В отсрочке про оплату говорит карточка наверху (28.12.2026), внизу не повторяем. Сервер без неё - нижняя остаётся.
  if (subCardEl) subCardEl.hidden = subGrace && !!(data.pay_fail || data.end_card);
  if (subTitleEl) subTitleEl.textContent = subGrace ? "Оплата не прошла"
    : onceWarn ? "Продлите доступ"
    : subOnce ? "Оплачено без автопродления"
    : (subCancelled ? "Автопродление отключено" : "Подписка активна");
  const hmenuUntil = document.getElementById("hmenu-sub-until");
  if (hmenuUntil) {
    hmenuUntil.textContent = subGrace
      ? ("оплата не прошла" + (graceEndRu ? ", продлите до " + graceEndRu : ""))
      : subOnce
        ? ("без автопродления" + (untilRu ? ", до " + untilRu : ""))
        : subCancelled
          ? ("автопродление отключено" + (offEndRu ? ", до " + offEndRu : ""))
          : ("активна" + (untilRu ? " до " + untilRu : ""));
  }

  const hello = document.getElementById("home-greeting"), who = data.profile && data.profile.name;
  if (hello) hello.textContent = who ? "Привет, " + who + "!" : "Привет!";
  renderCare(data, sprint, completedVisible, denom);

  homeEls.loading.hidden = true;
  homeEls.content.hidden = false;
  setTimeout(maybeIntro, 0);   // после переключения экрана: знакомство только поверх видимого дома
  a2hsShow("home");
  window.scrollTo(0, 0);
}

// Поддержка: раскрыть контакты (единый источник SUPPORT, как в ошибке битой ссылки)
if (homeEls.supportBtn) {
  homeEls.supportBtn.addEventListener("click", () => {
    if (homeEls.supportContacts.hidden) {
      homeEls.supportContacts.innerHTML = "Напишите нам: " + supportContactsHtml();
      homeEls.supportContacts.hidden = false;
    } else {
      homeEls.supportContacts.hidden = true;
    }
  });
}

// Меню профиля (кнопка топбара): подписка / поддержка / выход. Закрытие по клику вне + Esc.
(function wireProfileMenu() {
  const wrap = document.getElementById("home-menu");
  const btn = document.getElementById("home-menu-btn");
  const panel = document.getElementById("home-menu-panel");
  const support = document.getElementById("hmenu-support");
  const contacts = document.getElementById("hmenu-contacts");
  const signout = document.getElementById("hmenu-signout");
  if (!wrap || !btn || !panel) return;
  const open = () => { panel.hidden = false; btn.setAttribute("aria-expanded", "true"); };
  const close = () => { panel.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  btn.addEventListener("click", (e) => { e.stopPropagation(); panel.hidden ? open() : close(); });
  if (support && contacts) support.addEventListener("click", (e) => {
    e.stopPropagation();
    if (contacts.hidden) { contacts.innerHTML = supportContactsHtml(); contacts.hidden = false; }
    else contacts.hidden = true;
  });
  if (signout) signout.addEventListener("click", async (e) => {
    e.stopPropagation();
    close();
    try { if (sb) await sb.auth.signOut(); } catch {}
    forgetEmail(); coMember = coCard = false;
    showStart();   // выход -> стартовый экран (Войти/Оформить); токен сессии снят signOut'ом
  });
  document.addEventListener("click", (e) => { if (!panel.hidden && !wrap.contains(e.target)) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !panel.hidden) close(); });
})();

// ===================== ПРОФИЛЬ: ИМЯ И ТЕЛЕГРАМ (27.12.2026) =====================
// Всё необязательно. Ник приводит к одному виду и проверяет сервер (_shared/member-profile.ts), здесь только показ.
// В поле «Твой Телеграм» одно из двух: ник или номер телефона с кодом страны. При ошибке в нём не сохраняется ничего.
// Имя, ник и номер попадают в разметку ТОЛЬКО через textContent и value.
const PROF_BAD = { code: "⚠️ Добавь + и код страны в начале номера", format: "⚠️ Проверь ник: он начинается с @, без пробелов" };
const PROF_NET = "Нет связи с сервером. Проверь интернет и попробуй ещё раз.";
const PROF_SHOWN_KEY = "irenabio_prof_shown";
const PROF_NAME = '<label class="field prof-field"><span class="field-label">Как тебя зовут?</span>' +
  '<input class="prof-name" type="text" maxlength="40" autocomplete="given-name" autocapitalize="words" placeholder="Имя" enterkeyhint="done"></label>';
// id - где стоит поле (profile | intro): экраны живут в разметке одновременно, а ошибку с полем связывает id.
const profTg = (id) => '<label class="field prof-field"><span class="field-label">Твой Телеграм</span>' +
  '<input class="prof-tg" type="text" maxlength="120" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="@ник или номер телефона" enterkeyhint="done" aria-describedby="' + id + '-bad"></label>' +
  '<p class="prof-bad" id="' + id + '-bad" role="alert" hidden></p>' +
  '<button type="button" class="prof-ask" aria-expanded="false" aria-controls="' + id + '-help">Нет ника или Телеграма?</button>' +
  '<div class="prof-box prof-help" id="' + id + '-help" hidden><p><b>Где найти ник?</b> Открой Телеграм, зайди в «Настройки»: ник под твоим именем, начинается с @.</p>' +
  '<p><b>Нет ника?</b> Впиши номер телефона, на который у тебя зарегистрирован Телеграм.</p>' +
  '<p><b>Нет Телеграма?</b> Впиши номер телефона для WhatsApp, Viber или другого мессенджера.</p>' +
  '<p><b>Не получается?</b> Напиши нам, и мы найдём тебя по коду.</p>' +
  '<a class="sub-ghost prof-write" target="_blank" rel="noopener">Написать в поддержку</a><p class="prof-code"></p></div>';
const PROF_SAVE = '<button type="submit" class="sub-primary prof-save"><span role="status">Сохранить</span></button><p class="prof-bad prof-net" role="alert" hidden>Не сохранилось, попробуй ещё раз</p>';

function profCode(root, code) {
  const a = root.querySelector(".prof-write"), p = root.querySelector(".prof-code");
  if (!a) return;
  a.href = "https://t.me/" + SUPPORT.tg + (code ? "?text=" + encodeURIComponent("Здравствуйте! Я из приложения Ирены, мой код " + code) : "");
  p.textContent = code ? "Твой код: " + code : "";
}
// Свежий профиль на главную без похода за всем домом.
function profToHome(d) {
  if (homeData) homeData.profile = Object.assign({}, homeData.profile, { name: d.name || null, card: !!d.card, fresh: false, intro: false, big: false });
}
// Одна форма на три экрана: «Профиль», большой экран и второй шаг знакомства.
// o: from, code, data (что уже сохранено), name (имя с первого шага), onSaved.
function wireProf(form, o) {
  const $ = (c) => form.querySelector(c), name = $(".prof-name"), tg = $(".prof-tg"), save = $(".prof-save"), word = save.firstChild, bad = $(".prof-bad"), net = $(".prof-net"), ask = $(".prof-ask"), help = $(".prof-help");
  let have = false, state = "";   // "" | busy | done
  const typed = () => (name ? name.value : "") + "\n" + tg.value;
  const show = (st, text) => {
    state = st; word.textContent = text || "Сохранить";
    save.classList.toggle("is-done", st === "done");
    save.disabled = st === "busy" || (!st && !have && !typed().trim());   // стирать нечего и вписано ничего
  };
  const err = (text) => { bad.textContent = text; bad.hidden = !text; if (text) tg.setAttribute("aria-invalid", "true"); else tg.removeAttribute("aria-invalid"); };
  const fill = (d) => { have = !!(d.name || d.telegram || d.phone); if (name) name.value = d.name || ""; tg.value = d.telegram ? "@" + d.telegram : d.phone || ""; };
  if (o.data) fill(o.data);
  show(""); profCode(form, o.code);
  ask.addEventListener("click", () => { help.hidden = !help.hidden; ask.setAttribute("aria-expanded", String(!help.hidden)); });
  form.addEventListener("input", (e) => { net.hidden = true; if (e.target === tg) err(""); if (state !== "busy") show(""); });
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (state) return;
    const sent = typed(), body = { action: "save", from: o.from, telegram: tg.value };
    if (name || o.name) body.name = name ? name.value : o.name;
    show("busy", "Сохраняем…"); net.hidden = true; err("");
    const s = await carePost(PROFILE_URL, body);
    if (s.state !== "ok" || !s.data.ok) { show(""); net.hidden = false; return; }
    if (s.data.tg_hint) { show(""); err(PROF_BAD[s.data.tg_hint] || PROF_BAD.format); tg.focus(); return; }
    profToHome(s.data);
    if (typed() !== sent) { have = true; show(""); return; }   // пока сохраняли, начала менять: её текст не трогаем
    fill(s.data);
    if (document.activeElement && form.contains(document.activeElement)) document.activeElement.blur();
    show("done", have ? "✓ Сохранено, спасибо!" : "✓ Данные удалены");
    if (o.onSaved) o.onSaved();
  });
}

function hideProfile() { const v = document.getElementById("view-profile"); if (v) v.hidden = true; }
async function openProfile(from) {
  hideContentViews();
  document.getElementById("view-profile").hidden = false;
  window.scrollTo(0, 0);
  const load = document.getElementById("prof-loading"), box = document.getElementById("prof-content");
  load.textContent = "Загрузка…"; load.hidden = false; box.hidden = true; box.innerHTML = "";
  const r = await carePost(PROFILE_URL, { action: "get" });
  if (r.state !== "ok" || !r.data.ok) { load.textContent = r.state === "unreachable" ? PROF_NET : "Не получилось открыть профиль. Попробуй ещё раз чуть позже."; return; }
  box.innerHTML = '<form class="prof-form" novalidate>' + PROF_NAME + profTg("profile") + PROF_SAVE + '</form>';
  wireProf(box.firstChild, { from: from || "menu", code: r.data.code, data: r.data });
  load.hidden = true; box.hidden = false;
}

function renderProfileCard(box) {
  box.hidden = false;
  box.innerHTML = '<div class="care-card prof-card"><b>Заполни свой профиль</b><p class="care-p">Чтобы не потерять доступ</p>' +
    '<button type="button" class="sub-primary care-go">Заполнить</button></div>';
  box.querySelector(".care-go").addEventListener("click", () => openProfile("card"));
  // Счётчик «показали»: один раз на устройство, а не при каждом открытии дома.
  try { if (localStorage.getItem(PROF_SHOWN_KEY)) return; localStorage.setItem(PROF_SHOWN_KEY, "1"); } catch (e) { return; }
  carePost(PROFILE_URL, { action: "shown" });
}

// Экраны поверх дома (#intro): знакомство новенькой и большой экран. bar - полоски шагов, "" = без них.
function introScreen(bar, title, lead, inner, foot, skip) {
  const el = document.getElementById("intro");
  el.innerHTML = '<form class="intro-in" novalidate>' + bar + '<h2 id="intro-t"></h2><p class="intro-lead">' + lead + '</p>' + inner +
    '<div class="intro-foot">' + foot + '<button type="button" class="prof-later">' + skip + '</button></div></form>';
  el.querySelector("#intro-t").textContent = title;
  el.hidden = false; el.scrollTop = 0; document.body.classList.add("intro-on");
  return el.firstChild;
}
function closeIntro() {
  const el = document.getElementById("intro");
  if (!el || el.hidden) return;
  el.hidden = true; el.innerHTML = ""; document.body.classList.remove("intro-on");
  if (!els.viewHome.hidden) renderHome(homeData);
}
// Второй шаг знакомства и большой экран: «Позже» закрывает, после сохранения зелёная кнопка и через секунду дом.
function wireIntroForm(form, o) {
  const later = form.querySelector(".prof-later");
  wireProf(form, Object.assign(o, { onSaved: () => { later.disabled = true; setTimeout(closeIntro, 1000); } }));
  later.addEventListener("click", () => { carePost(PROFILE_URL, { action: "later", from: o.from }); closeIntro(); });
}

// Знакомство: после первой оплаты и пароля, один раз. a2hsAfterPw = пароль задан только что: покупка могла
// начаться раньше, чем сервер считает её новенькой. Каждый шаг можно пропустить.
const introDue = (p) => !!p && !!(p.intro || (p.fresh && a2hsAfterPw));
function maybeIntro() {
  const p = homeData && homeData.profile, el = document.getElementById("intro");
  if (!p || !el || !el.hidden || els.viewHome.hidden || !introDue(p)) return;
  Object.assign(p, { intro: false, fresh: false, big: false });
  let code = "", name = "";
  const bar = (n) => '<div class="intro-bar"><i class="on"></i><i' + (n === 2 ? ' class="on"' : "") + '></i></div>';
  const second = () => wireIntroForm(introScreen(bar(2), name ? name + ", почти готово!" : "Почти готово!", "Впиши свой Телеграм,<br>чтобы не потерять доступ", profTg("intro"), PROF_SAVE, "Позже"), { from: "intro", code, name });
  const form = introScreen(bar(1), "Давай познакомимся", "Два коротких вопроса.", PROF_NAME, '<button type="submit" class="sub-primary">Дальше</button>', "Пропустить");
  form.querySelector(".prof-later").addEventListener("click", second);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    name = form.querySelector(".prof-name").value.replace(/\s+/g, " ").trim();
    if (name) { homeData.profile.name = name; carePost(PROFILE_URL, { action: "save", from: "intro", name }); }   // не ждём: второй шаг пришлёт имя ещё раз
    second();
  });
  carePost(PROFILE_URL, { action: "intro" }).then((r) => { code = r.data.code || ""; if (!el.hidden) profCode(el, code); });
}

// Большой экран для тех, кто уже платит (02.01.2027): сам открывается при входе на главную, два раза с разницей в 7 дней.
// Пора ли, решает сервер (get-home: profile.big). Показ он засчитывает ДО открытия: закрыла приложение без нажатия - это тоже показ.
// Сервер не ответил или за это время она ушла с главной - экрана нет, показ возвращаем.
const bigFree = () => !els.viewHome.hidden && document.getElementById("intro").hidden && !homeData.pay_fail && !payFailOpen() && !a2hsAfterPw && !introDue(homeData.profile) && !payFailBlocked();
async function maybeBig() {
  const p = homeData && homeData.profile;
  if (!p || !p.big || !bigFree()) return;
  p.big = false;
  const r = await carePost(PROFILE_URL, { action: "big" }, 6000), yes = r.state === "ok" && !!r.data.show;
  if (!yes || !bigFree()) { if (yes || r.state === "unreachable") carePost(PROFILE_URL, { action: "big_undo" }); return; }
  wireIntroForm(introScreen("", "Заполни свой профиль", "Чтобы не потерять доступ", PROF_NAME + profTg("intro"), PROF_SAVE, "Позже"), { from: "big", code: r.data.code, data: r.data });
}
(function wireProfile() {
  const item = document.getElementById("hmenu-profile"), back = document.getElementById("prof-back"), panel = document.getElementById("home-menu-panel");
  if (item) item.addEventListener("click", (e) => { e.stopPropagation(); if (panel) panel.hidden = true; openProfile("menu"); });
  if (back) { back.addEventListener("click", () => backToHome()); back.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); backToHome(); } }); }
})();

// ===================== ЭКРАН «УПРАВЛЕНИЕ ПОДПИСКОЙ» (веб) =====================
// Детали читаются read-only через web-subscription (боевой verify-access-web НЕ трогаем).
// Членская карта + факты + что входит + отключение автопродления (роутинг по source).
// ТГ-ветку не касается: экран открывается только в вебе (пункт меню профиля).
const WEB_SUB_URL = SUPABASE_URL + "/functions/v1/web-subscription";
const CANCEL_SUB_URL = SUPABASE_URL + "/functions/v1/cancel-subscription";        // WFP
const RENEWAL_CARE_URL = SUPABASE_URL + "/functions/v1/renewal-care";             // экран отключения (27.12.2026)
const PROFILE_URL = SUPABASE_URL + "/functions/v1/member-profile";               // имя и Телеграм (27.12.2026)
const RESUME_SUB_URL = SUPABASE_URL + "/functions/v1/resume-subscription";        // WFP: снять паузу, без карты (17.12.2026)
const CANCEL_LAVA_URL = SUPABASE_URL + "/functions/v1/cancel-lava-subscription";  // Lava (тот же UX, эндпоинт по source)
const CANCEL_TRIBUTE_URL = SUPABASE_URL + "/functions/v1/cancel-tribute-subscription";  // Tribute (11.10.2026)

(function wireSubscriptionScreen() {
  const menuItem = document.getElementById("hmenu-subscription");
  const homeCard = document.getElementById("home-sub-card");   // карточка «Подписка активна» внизу дома (role=button + шеврон)
  const back = document.getElementById("sub-back");
  const panel = document.getElementById("home-menu-panel");
  if (back) back.addEventListener("click", () => backToHome());
  if (menuItem) menuItem.addEventListener("click", (e) => {
    e.stopPropagation();
    if (panel) panel.hidden = true;   // закрыть меню профиля
    openSubscription({ standalone: false });
  });
  if (homeCard) homeCard.addEventListener("click", () => openSubscription({ standalone: false }));
})();

// subStandalone: экран открыт БЕЗ дома (доступа нет, reason=expired). Ставится только
// двумя входами - домом (false) и routeHomeOrCheckout (true); возврат с чекаута
// (checkoutBack) зовёт без аргумента и режим сохраняет.
let subStandalone = false;
async function openSubscription(opts) {
  const wantOff = !!(opts && opts.off);   // ссылка из письма и карточка-напоминание: сразу окно отключения
  if (opts && typeof opts.standalone === "boolean") subStandalone = opts.standalone;
  hideContentViews();
  els.viewCheckout.hidden = true;   // возврат с чекаута оставлял его видимым под экраном подписки
  const view = document.getElementById("view-subscription");
  if (view) view.hidden = false;
  const backBtn = document.getElementById("sub-back");
  if (backBtn) backBtn.hidden = subStandalone;   // дома нет - возвращаться некуда
  if (subStandalone) fillSessionBlock("sub-session", "sub-session-email");
  else { const sbx = document.getElementById("sub-session"); if (sbx) sbx.hidden = true; }
  window.scrollTo(0, 0);
  const loading = document.getElementById("sub-loading");
  const content = document.getElementById("sub-content");
  const errEl = document.getElementById("sub-error");
  const support = document.getElementById("sub-support");
  if (support) support.innerHTML = "Нужна помощь? Напишите нам: " + supportContactsHtml();
  if (loading) loading.hidden = false;
  if (content) content.hidden = true;
  if (errEl) errEl.hidden = true;
  const s = await getSessionState({ retry: true });
  if (s.state === "unreachable") { if (loading) loading.hidden = true; showConnection(openSubscription); return; }
  if (s.state !== "ok") { routeHomeOrCheckout(); return; }   // сессия потерялась -> перемаршрутизируем
  // web-subscription - чтение, идемпотентно -> автоповтор разрешён
  const r = await sbFetch(WEB_SUB_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + s.token },
  }, { retry: true });
  const data = r.data || {};
  if (r.state === "ok" && data.ok && data.subscription) {
    renderSubscription(data.subscription);
    if (loading) loading.hidden = true;
    if (content) content.hidden = false;
    if (wantOff && document.getElementById("sub-cancel-btn")) openOffSheet(data.subscription);
    return;
  }
  if (loading) loading.hidden = true;
  // развели: нет связи -> отдельный экран; сервер ответил -> прежняя честная ошибка
  if (r.state === "unreachable") { showConnection(openSubscription); return; }
  // Без дома и без подписки в ответе - показывать нечего, отдаём чекаут (как до маршрута).
  if (subStandalone && r.state === "denied") { checkoutBackTo = null; showCheckout(); return; }
  if (errEl) { errEl.innerHTML = "Не удалось загрузить данные подписки. Обновите страницу или напишите нам " + supportEmailHtml() + "."; errEl.hidden = false; }
}

// ОБНОВЛЯТЬ ПРИ ДОБАВЛЕНИИ СПРИНТОВ. Написан руками и живёт ровно здесь.
//
// В ШАГЕ 2 ЭТОТ МАССИВ УДАЛЯЕТСЯ. Витрина возьмёт состав из базы через get-public,
// и две копии списка программ существовать не должны: они разъедутся в первый же
// месяц, ровно как расходилась оферта с кодом. См. HANDOVER, ХВОСТ 1.
//
// Это НЕ то же самое, что SUB_INCLUDES ниже: там плоский перечень для членской
// карты, тут первое впечатление с пояснениями. Правя один, посмотрите на второй.
// Что даёт подписка. Порядок закреплён макетом, произвольно не менять.
const SUB_INCLUDES = ["тренировки и упражнения", "трекеры здоровья и цикла", "дневник самочувствия",
  "медитации", "дыхательные практики", "обучающие материалы", "ежедневные подкасты"];

const CUR_SIGN = { EUR: "\u20AC", UAH: "\u20B4", RUB: "\u20BD" };
function priceText(plan) {
  if (!plan || plan.amount == null) return "";
  const sign = CUR_SIGN[plan.currency] || plan.currency || "";
  return sign ? (plan.amount + " " + sign) : "";
}
// "1 месяц · 11 €". Сумма может быть неизвестна (у рублёвых заказов expected_amount
// пустой) - тогда печатаем только период. Ничего не выдумываем, это платёжный экран.
function planText(plan) {
  if (!plan) return "";
  const m = plan.months;
  const period = m === 1 ? "1 месяц" : m === 6 ? "6 месяцев" : m === 12 ? "12 месяцев" : (m ? m + " мес." : "");
  return [period, priceText(plan)].filter(Boolean).join(" \u00B7 ");
}
// "июня 2026" - именно родительный падеж: "Участница с июня 2026".
// Формат {month:"long"} без дня даёт ИМЕНИТЕЛЬНЫЙ ("июнь"), поэтому просим дату
// целиком и отрезаем число - так ICU отдаёт нужную форму на всех движках.
function fmtMonthYear(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" })
          .replace(/^\d+\s+/, "").replace(/\s*г\.$/, "");
}
// "23 сентября" - для прозы. В самой карте даты остаются цифрами (23.09.2026):
// на карте это реквизит, в тексте - разговор.
function fmtDayMonth(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
}
// "23 сентября 2026" - для подтверждения, там год важен.
function fmtDayMonthYear(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }).replace(/\s*г\.$/, "");
}
// Конец доступа в grace: valid_until + 3 дня, та же константа, что в гейтах сервера.
const ACCESS_GRACE_MS = 3 * 24 * 60 * 60 * 1000;
function graceEndIso(iso) {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(t) ? new Date(t + ACCESS_GRACE_MS).toISOString() : null;
}
// Настоящий день закрытия: сервер отдаёт его днём по Варшаве (access_end_on), чтобы дата была одна на экране, в карточке и
// в письме. Полдень местного времени - чтобы часовой пояс телефона день не сдвинул. Нет поля - считаем сами.
function dayIso(day) { return day ? day + "T12:00:00" : null; }
function accessEndIso(x) { return dayIso(x.access_end_on) || graceEndIso(x.valid_until); }
function daysLeft(iso) {
  const t = iso ? new Date(iso).getTime() : 0;
  if (!t) return null;
  return Math.max(0, Math.ceil((t - Date.now()) / 86400000));
}
function plurDaysLeft(n) {
  const a = n % 10, b = n % 100;
  const w = (a === 1 && b !== 11) ? "день" : (a >= 2 && a <= 4 && (b < 10 || b >= 20)) ? "дня" : "дней";
  return n + " " + w;
}
// Членская карта. Внутри ТОЛЬКО бренд, статус и срок - то, что бывает на настоящей
// карте. Строки без данных не печатаем: пустых подписей на карте быть не должно.
function memcardHtml(kind, chip, sub, rightLabel, rightValue) {
  const since = sub.started_at ? fmtMonthYear(sub.started_at) : "";
  return '<div class="memcard ' + kind + '">' +
    '<div class="mtop"><span class="mbrand">ПРИЛОЖЕНИЕ ИРЕНЫ</span><span class="mchip">' + escapeHtml(chip) + '</span></div>' +
    '<div class="mname">Полный доступ</div>' +
    '<div class="mline">' +
      (since ? '<div><span>Участница с</span><b>' + escapeHtml(since) + '</b></div>' : '<div></div>') +
      (rightValue ? '<div class="right"><span>' + escapeHtml(rightLabel) + '</span><b>' + escapeHtml(rightValue) + '</b></div>' : '') +
    '</div></div>';
}
function inclHtml(title) {
  return '<div class="inclcard"><span class="incltitle">' + escapeHtml(title) + '</span><ul class="incl">' +
    SUB_INCLUDES.map(function (x) { return '<li>' + escapeHtml(x) + '</li>'; }).join("") + '</ul></div>';
}
function rowsHtml(rows) {
  const body = rows.filter(Boolean).map(function (r) {
    return '<div class="subrow"><span>' + escapeHtml(r[0]) + '</span><b' + (r[2] ? ' class="' + r[2] + '"' : '') +
      '>' + escapeHtml(r[1]) + '</b></div>';
  }).join("");
  return body ? '<div class="subrows">' + body + '</div>' : "";
}

// Кнопка «Отключить автопродление»: на экране «АКТИВНА» и в отсрочке. Открывает окно openOffSheet (27.12.2026).
const CANCEL_BTN_HTML = '<button type="button" class="sub-ghost" id="sub-cancel-btn">Отключить автопродление</button>';

function renderSubscription(sub) {
  coMember = true;
  coCard = coPaidByCard(sub);
  setKeptPrice(sub.kept_price);   // её прежняя цена (01.12.2026): касса из «Оплатить» покажет её
  setCoSubGrace(sub.status === "grace");
  const until = fmtDateDots(sub.valid_until);      // в карту, цифрами
  const untilWords = fmtDayMonth(sub.valid_until); // в текст, словами
  const box = document.getElementById("sub-content");
  if (!box) return;

  // Доступ по ACCESS-CANON (active/grace + valid_until + 3д грейса). Нет доступа -> "закончилась".
  const SUB_GRACE_MS = 3 * 24 * 60 * 60 * 1000;
  const subTs = sub.valid_until ? new Date(sub.valid_until).getTime() : 0;
  const hasAccess = (sub.status === "active" || sub.status === "grace") && subTs && (subTs + SUB_GRACE_MS > Date.now());
  const recurrent = (sub.source === "wayforpay" || sub.source === "lava" || sub.source === "tribute");
  // ПРАВДА О ПРАВИЛЕ (только WayForPay): web-subscription отдаёт sub.regular - живой STATUS
  // либо последний известный кэш (stale). Правило может исчезнуть само: протухла карта, банк
  // отклонил, кто-то снял в кабинете. Тогда "Автопродление: Включено" было бы враньём.
  // Нет ни свежего ответа, ни кэша -> sub.regular = null -> ведём себя как раньше.
  const ruleState = sub.regular && sub.regular.status ? sub.regular.status : null;
  const ruleDead = ruleState !== null && ruleState !== "Active";
  // Tribute (11.10.2026): web-subscription отдаёт живое состояние заказа в той же форме regular.
  const recurrentLive = recurrent && !((sub.source === "wayforpay" || sub.source === "tribute") && ruleDead);
  const payMethod = sub.source === "tribute" ? "Карта или СБП" : "Банковская карта";
  const nextChargeWords = (recurrentLive && sub.regular && sub.regular.next_payment_at)
    ? fmtDayMonth(sub.regular.next_payment_at) : null;
  const left = daysLeft(sub.valid_until);
  const price = priceText(sub.plan);

  let html = "";
  let wireCancel = false, wireRenew = false, wireRenewOnce = false, wireResume = false;

  if (!hasAccess) {
    // Доступа уже нет. В макете этого состояния нет, но экран обязан не ломаться.
    html += memcardHtml("off", "ЗАКОНЧИЛАСЬ", sub, "Закончилась", until || "");
    html += '<p class="mnote">Доступ закрыт. Прогресс и отметки сохранены - вернутся сразу после оформления.</p>';
    html += '<button type="button" class="sub-primary" id="sub-renew">Оформить подписку</button>';
    html += inclHtml("Что откроется снова");
    wireRenew = true;
  } else if (sub.status === "grace") {
    // ОПЛАТА НЕ ПРОШЛА. Кнопка оплаты идёт СРАЗУ под картой: заплатить надо мочь,
    // не листая экран.
    // Дни считаются до конца ДОСТУПА (valid_until + 3 дня), а не до valid_until: в grace
    // срок обычно уже прошёл, и карта печатала «0 дней» при живом доступе.
    const graceLeft = daysLeft(graceEndIso(sub.valid_until));
    html += memcardHtml("bad", "ОПЛАТА НЕ ПРОШЛА", sub, "Доступ ещё", graceLeft != null ? plurDaysLeft(graceLeft) : "");
    // Дата - когда НА САМОМ ДЕЛЕ не прошло списание (payment_failed_at), а не конец периода.
    // no_callback: платёжка промолчала, говорить «банк отклонил» было бы выдумкой.
    const failedWords = sub.payment_failed_at ? fmtDayMonth(sub.payment_failed_at) : "";
    html += '<p class="mnote">' +
            (sub.grace_reason === "no_callback"
              ? "Продление подписки не прошло"
              : "Банк отклонил списание" + (failedWords ? " " + failedWords : "")) +
            (sub.need_card ? '.</p>' : '. Обычно помогает повторить оплату - деньги спишутся один раз.</p>');
    if (nextTryText(sub)) html += '<p class="mnote">' + escapeHtml(nextTryText(sub)) + '</p>';
    html += '<button type="button" class="sub-primary" id="sub-renew">' +
            (price ? "Оплатить " + escapeHtml(price) : "Оплатить") + '</button>';
    html += rowsHtml([
      sub.plan ? ["Тариф", planText(sub.plan)] : null,
      ["Способ оплаты", payMethod]
    ]);
    // Отключить продление можно и в отсрочке (27.12.2026): касса ещё повторяет списание. Касса молчит
    // (regular = null) - верим отметке в базе. Уже отключено или заказ отменён кассой - говорим об этом строкой.
    const graceRuleLive = recurrentLive && !sub.cancelled && sub.pay_mode !== "once";
    if (!graceRuleLive) html += '<p class="mnote">Автопродление уже не действует: новых списаний не будет.</p>';
    html += inclHtml("Что входит");
    if (graceRuleLive) {
      html += CANCEL_BTN_HTML;
      wireCancel = true;
    }
    wireRenew = true;
  } else if (sub.pay_mode === "once") {
    // РАЗОВЫЙ МЕСЯЦ (СБП, 06.10.2026). Отключать нечего: автопродления нет вовсе.
    // Главная кнопка - оплатить следующий месяц тем же способом.
    const warn = left != null && left <= 3;
    html += memcardHtml(warn ? "off" : "ok", "БЕЗ АВТОПРОДЛЕНИЯ", sub, "Доступ до", until || "");
    html += '<p class="mnote">Оплачен месяц без автосписания. Чтобы доступ не прервался, продлите' +
            (untilWords ? " до " + untilWords : "") + ': мы напомним за 3 дня.</p>';
    html += '<button type="button" class="sub-primary" id="sub-renew-once">Продлить на месяц через СБП</button>';
    html += rowsHtml([
      ["Тариф", "1 месяц, разовая оплата"],
      left != null ? ["Осталось", plurDaysLeft(left)] : null
    ]);
    html += inclHtml("Что входит");
    wireRenewOnce = true;
  } else if (sub.cancelled) {
    // БЕЗ ПРОДЛЕНИЯ. Карта гаснет, главная кнопка - вернуть продление.
    const endIso = accessEndIso(sub), endWords = fmtDayMonth(endIso), endLeft = daysLeft(endIso);   // настоящий день закрытия
    html += memcardHtml("off", "БЕЗ ПРОДЛЕНИЯ", sub, "Доступ до", fmtDateDots(endIso) || "");
    html += '<p class="mnote">Всё открыто до этой даты. Дальше списаний не будет и доступ закроется.</p>';
    // sub.resume (17.12.2026): правило WayForPay на паузе, включается без карты и без списания сейчас.
    // Дату и сумму печатаем ДО нажатия: она соглашается на конкретное списание. Нет resume - касса, как раньше.
    const resumeWords = sub.resume && sub.resume.next_payment_at ? fmtDayMonth(dayIso(sub.resume.charge_on) || sub.resume.next_payment_at) : "";
    wireResume = !!resumeWords;
    const paySum = priceText(sub.pay_price);   // та же сумма, что в карточке на главной
    html += '<button type="button" class="sub-primary" id="sub-renew">' + (wireResume ? "Включить продление" : "Продлить" + (paySum ? " за " + escapeHtml(paySum) : "")) + '</button>' +
      (wireResume ? '<p class="care-note sub-note">' + escapeHtml("Сейчас ничего не спишется. Следующая оплата " + resumeWords + (price ? ", " + price.replace(" ", "\u00A0") : "")) + '</p>' : "") +
      '<div class="sub-result" id="sub-resume-result" hidden></div>';
    html += rowsHtml([
      sub.plan ? ["Тариф", planText(sub.plan)] : null,
      ["Способ оплаты", payMethod],
      endLeft != null ? ["Осталось", plurDaysLeft(endLeft)] : null
    ]);
    html += inclHtml(endWords ? "Что потеряешь после " + endWords : "Что потеряешь");
    wireRenew = !wireResume;
  } else {
    // АКТИВНА.
    html += memcardHtml("ok", "АКТИВНА", sub, "Действует до", until || "");
    // Дата следующего списания - из САМОГО правила, если оно известно; иначе конец периода.
    const chargeWords = nextChargeWords || untilWords;
    html += '<p class="mnote">' +
      (recurrentLive
        ? (chargeWords ? (chargeWords + (price ? " спишется " + escapeHtml(price) : " продлится") + " за следующий период.")
                 : "Продлевается автоматически.")
        : recurrent
          // Правило не действует: доступ до конца оплаченного периода, дальше тишина.
          ? ("Доступ открыт" + (untilWords ? " до " + untilWords : "") +
             ". Автопродление сейчас не действует - следующего списания не будет.")
          : (until ? "Доступ открыт до " + until + "." : "Доступ открыт.")) + '</p>';
    html += rowsHtml([
      sub.plan ? ["Тариф", planText(sub.plan)] : null,
      ["Способ оплаты", payMethod],
      recurrent ? ["Автопродление", recurrentLive ? "Включено" : "Не действует", recurrentLive ? "green" : null] : null
    ]);
    html += inclHtml("Что входит");
    // Кнопку отключения показываем, только когда есть что отключать.
    if (recurrentLive) {
      // Слово "отменить" не используем НИГДЕ: женщина читает "отменить подписку" и
      // думает, что теряет доступ сейчас же. Отключается именно автопродление, а
      // доступ остаётся до конца оплаченного периода - это и должно быть видно.
      html += CANCEL_BTN_HTML;
      wireCancel = true;
    }
  }

  box.innerHTML = html;
  if (wireRenew) {
    const rb = document.getElementById("sub-renew");
    if (rb) rb.addEventListener("click", function () { setOrderSrc(""); hideContentViews(); checkoutBackTo = "subscription"; showCheckout(); });
  }
  if (wireRenewOnce) {
    const ob = document.getElementById("sub-renew-once");
    if (ob) ob.addEventListener("click", renewOnceFromSubscription);
  }
  if (wireCancel) document.getElementById("sub-cancel-btn").addEventListener("click", () => openOffSheet(sub));
  if (wireResume) wireResumeFlow();
}

// «Включить продление» для WayForPay на паузе. Без автоповтора: это действие с деньгами. Вышло - перечитываем
// экран с сервера. Касса отказала (need_checkout) - обычная оплата. Сбой - говорим, что ничего не включилось.
function wireResumeFlow() {
  const btn = document.getElementById("sub-renew");
  const result = document.getElementById("sub-resume-result");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true; btn.textContent = "Включаем…";
    if (result) result.hidden = true;
    const token = await getToken();
    if (!token) { routeHomeOrCheckout(); return; }
    const r = await sbFetch(RESUME_SUB_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
    }, { timeoutMs: 35000 });
    const data = r.data || {};
    if (r.state === "ok" && data.ok) { openSubscription(); return; }
    if (data.result === "need_checkout") { hideContentViews(); checkoutBackTo = "subscription"; showCheckout(); return; }
    btn.disabled = false; btn.textContent = "Включить продление";
    if (result) {
      result.innerHTML = '<div class="sub-status-sub sub-status-warn">' + (r.state === "unreachable"
        ? "Нет ответа от сервера. Обнови экран: там видно, включилось ли продление."
        : "Не получилось включить, продление пока отключено. Попробуй ещё раз или напиши нам: " + supportContactsHtml() + ".") + '</div>';
      result.hidden = false;
    }
  });
}

// "Продлить на месяц через СБП": касса с её почтой, сразу экран выбора способа с отмеченным СБП.
async function renewOnceFromSubscription() {
  hideContentViews(); checkoutBackTo = "subscription"; showCheckout();
  await fillCheckoutSession();   // почта залогиненной в поле кассы (readCheckoutEmail читает его)
  state.lavaCurrency = "SBP";
  track("pay_try", coD("lava"));
  goLavaCurrency();
  const r = document.querySelector('input[name="lavacur"][value="SBP"]');
  if (r) { r.checked = true; paintCur(); }
}

// ===================== ОКНО ОТКЛЮЧЕНИЯ И КАРТОЧКА НА ГЛАВНОЙ (27.12.2026) =====================
// Даты и право на «Напомнить» считает сервер (web-subscription: off, get-home: end_card, remind_card). Здесь только показ.
// Отключение срабатывает сразу, причины спрашиваем после и не обязательно.
const OFF_REASONS = [["just_in_case", "На всякий случай"], ["not_now", "Сейчас не до этого"],
  ["money", "Деньги нужны на другое"], ["expensive", "Дорого"], ["not_mine", "Не нашла своего"], ["broken", "Что-то не работает"], ["other", "Другое"]];
const dayWords = (day) => fmtDayMonth(dayIso(day));
// День напоминания: за 3 дня до списания, как REMIND_BEFORE на сервере.
const remindWords = (day) => { const d = new Date(dayIso(day)); d.setDate(d.getDate() - 3); return fmtDayMonth(d); };
// Действия с деньгами и обещания: без автоповтора.
async function carePost(url, body, timeoutMs) {
  const token = await getToken();
  if (!token) return { state: "denied", data: {} };
  const r = await sbFetch(url, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
    body: body ? JSON.stringify(body) : undefined }, { timeoutMs: timeoutMs || 15000 });
  return { state: r.state, data: r.data || {} };
}
// Тихо перечитать дом после отключения или включения: карточка и меню не должны показывать прошлое состояние.
async function refreshHomeQuiet() {
  if (!homeData) return;
  const r = await carePost(GET_HOME_URL);
  if (r.state !== "ok" || !r.data.access) return;
  homeData = r.data;
  if (!homeData.pay_fail) closePayFail();
  if (els.viewHome && !els.viewHome.hidden) { const y = window.scrollY; renderHome(homeData); window.scrollTo(0, y); }
}
// То же для экрана «Подписка» под окном: прокрутку и окно не трогаем, без «Загружаем». Не ответил сервер - остаётся как
// было, экран перечитается при закрытии окна.
async function refreshSubQuiet() {
  const view = document.getElementById("view-subscription"), content = document.getElementById("sub-content");
  if (!view || view.hidden || !content || content.hidden) return;
  const r = await carePost(WEB_SUB_URL);
  if (r.state !== "ok" || !r.data.ok || !r.data.subscription || view.hidden || content.hidden) return;
  const y = window.scrollY;
  renderSubscription(r.data.subscription);
  window.scrollTo(0, y);
}
function goPay(backTo, kept, src) {
  setOrderSrc(src || "");
  if (kept) setKeptPrice(kept);
  hideContentViews(); checkoutBackTo = backTo; showCheckout();
}

let offSheetClose = null;
function offSheet(onClose) {
  let el = document.getElementById("off-sheet");
  if (!el) {
    el = document.createElement("div");
    el.id = "off-sheet"; el.className = "sheet"; el.hidden = true;
    el.innerHTML = '<div class="sheet-backdrop"></div><div class="sheet-panel off-panel" role="dialog" aria-modal="true" aria-labelledby="off-title" tabindex="-1">' +
      '<div class="off-grip"></div><div id="off-body"></div></div>';
    document.body.appendChild(el);
    el.querySelector(".sheet-backdrop").addEventListener("click", () => closeOffSheet());
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !el.hidden) closeOffSheet(); });
  }
  offSheetClose = onClose || null;
  el.hidden = false;
  el.querySelector(".sheet-panel").focus({ preventScroll: true });
  return document.getElementById("off-body");
}
let offSheetBusy = false;   // запрос к кассе идёт: закрыть окно нельзя, иначе итог пройдёт мимо
function closeOffSheet() {
  if (offSheetBusy) return;
  const el = document.getElementById("off-sheet"); if (el) el.hidden = true;
  const f = offSheetClose; offSheetClose = null;
  if (f) f();
}
const offErrHtml = '<p class="off-err" id="off-err" role="alert" hidden></p>';
function offErr(html) { const e = document.getElementById("off-err"); if (e) { e.innerHTML = html; e.hidden = false; } }

function openOffSheet(sub) {
  const o = sub.off || {}, end = fmtDayMonth(accessEndIso(sub.off && o.access_end_on ? o : sub));
  const grace = sub.status === "grace", remind = !grace && !!o.can_remind;
  const text = grace ? "Доступ останется" + (end ? " до " + end : "") + ". Списаний больше не будет, прогресс и отметки сохранятся."
    : remind ? "Напомним " + dayWords(o.remind_on) + ", за 3 дня до оплаты. Отключить можно будет и тогда."
    : (o.charge_on ? "Следующая оплата " + dayWords(o.charge_on) + ". " : "") + "Доступ останется" + (end ? " до " + end : "") + ", всё, что ты прошла, сохранится.";
  const body = offSheet(null);
  body.innerHTML = '<b class="off-title" id="off-title">Отключить продление?</b>' +
    '<p class="off-text">' + escapeHtml(text).replace(/(\d+ (?!дн)[а-я]+)/g, "<b>$1</b>") + '</p>' +
    '<button type="button" class="sub-primary" id="off-keep">' + (remind ? "Напомнить за 3 дня" : grace ? "Оставить подписку" : "Оставить продление") + '</button>' +
    '<button type="button" class="sub-ghost off-last" id="off-yes">Отключить</button>' + offErrHtml;
  const keep = document.getElementById("off-keep"), yes = document.getElementById("off-yes");
  const busy = (on) => { offSheetBusy = on; keep.disabled = yes.disabled = on; };

  keep.addEventListener("click", async () => {
    if (!remind) { closeOffSheet(); return; }
    busy(true); keep.textContent = "Запоминаем…";
    const r = await carePost(RENEWAL_CARE_URL, { action: "remind" }, 20000);
    busy(false);
    if (r.state === "ok" && r.data.ok) { offDone(r.data); return; }
    keep.textContent = "Напомнить за 3 дня";
    offErr(r.state === "unreachable" ? "Нет связи, напоминание не сохранилось. Попробуй ещё раз."
      : "Напоминание не сохранилось. Продление включено, отключить его можно здесь в любой день.");
  });

  yes.addEventListener("click", async () => {
    busy(true); yes.textContent = "Отключаем…";
    const url = sub.source === "lava" ? CANCEL_LAVA_URL : sub.source === "tribute" ? CANCEL_TRIBUTE_URL : CANCEL_SUB_URL;
    const r = await carePost(url, null, 35000);   // пауза WayForPay - до пяти запросов к кассе подряд
    if (r.state === "ok" && r.data.ok) {
      const c = await carePost(RENEWAL_CARE_URL, { action: "off" });
      busy(false);
      offAfter(sub, c.state === "ok" && c.data.ok ? c.data : {}, r.data.verified === false);
      if (r.data.verified !== false) refreshSubQuiet();
      refreshHomeQuiet();
      return;
    }
    busy(false); yes.textContent = "Отключить";
    offErr(r.state === "unreachable"
      ? "Нет ответа от сервера. Обнови экран: там видно, отключилось ли продление. Не помогает, напиши нам: " + supportContactsHtml() + "."
      : "Не получилось отключить, продление пока включено. Напиши нам, поможем: " + supportContactsHtml() + ".");
  });
}

// «Готово, продление включено»: после «Напомнить» и после «Включить и напомнить». Без d.remind_on - напоминания нет.
// remind_failed: напомнить обещали, а запомнить не вышло. Говорим прямо, чтобы она на письмо не рассчитывала.
function offDone(d) {
  const body = offSheet(() => { if (!document.getElementById("view-subscription").hidden) openSubscription(); });
  body.innerHTML = '<b class="off-title" id="off-title">Готово, продление включено</b><p class="off-text">' +
    (d.remind_on ? "Напомним <b>" + escapeHtml(dayWords(d.remind_on)) + "</b> " + (d.email ? "здесь и письмом." : "здесь, на главной.")
      : d.charge_on ? "Следующая оплата <b>" + escapeHtml(dayWords(d.charge_on)) + "</b>." : "") +
    (d.remind_failed ? " Напоминание не сохранилось. Отключить продление можно здесь в любой день." : "") +
    '</p><button type="button" class="sub-primary off-last" id="off-ok">Хорошо</button>';
  document.getElementById("off-ok").addEventListener("click", () => closeOffSheet());
}

// Вторая шторка: продление уже отключено. d - ответ renewal-care «off»; пустой (сеть) - дату считаем сами, лишнего не обещаем.
// cautious: касса отключение не подтвердила. Тогда без галочки и без «Списаний больше не будет».
const OFF_OK_IC = '<div class="off-ok-ic"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 12.5l3.7 3.7 7.3-8"/></svg></div>';
function offAfter(sub, d, cautious) {
  const picked = new Set(), end = d.access_end_on ? dayWords(d.access_end_on) : fmtDayMonth(accessEndIso(sub));
  let sent = "";
  const save = async () => {   // уходит и по «Отправить», и если закрыла окно мимо кнопки. false - не дошло
    if (!picked.size) return true;
    const inp = document.getElementById("off-other");
    const b = { action: "reasons", reasons: [...picked], other: picked.has("other") && inp ? inp.value : "" }, key = JSON.stringify(b);
    if (key === sent) return true;
    sent = key;
    const r = await carePost(RENEWAL_CARE_URL, b).catch(() => null);
    if (r && r.state === "ok" && r.data.ok) return true;
    sent = "";
    return false;
  };
  const back = () => { if (!document.getElementById("view-subscription").hidden) openSubscription(); };
  const body = offSheet(() => { save(); back(); });
  body.innerHTML = (cautious ? "" : OFF_OK_IC) + '<b class="off-title" id="off-title">Продление отключено</b>' +
    '<p class="off-text">' + (cautious ? "" : "Списаний больше не будет. ") + 'Доступ открыт' + (end ? " до <b>" + escapeHtml(end) + "</b>" : "") +
      ', всё, что ты прошла, сохранится.' + (cautious ? " Если увидишь новое списание, напиши в поддержку, вернём." : "") + '</p>' +
    '<div class="off-ask"><b id="off-ask">Почему отключила?</b><span>Можно выбрать несколько</span></div>' +
    '<div class="off-chips" role="group" aria-labelledby="off-ask">' + OFF_REASONS.map((r) => '<button type="button" class="off-chip" aria-pressed="false" data-r="' + r[0] + '">' + r[1] + '</button>').join("") + '</div>' +
    '<input type="text" class="off-other" id="off-other" maxlength="200" placeholder="Напиши, если хочешь" aria-label="Другая причина" hidden>' +
    '<p class="off-help" id="off-help" hidden>Расскажи, что не работает, мы поможем: ' + supportContactsHtml() + '</p>' +
    (d.kept && d.kept.until_on ? '<p class="off-kept">Если вернёшься до <b>' + escapeHtml(dayWords(d.kept.until_on)) + '</b>, твоя цена сохранится: ' + escapeHtml(priceText(d.kept)) + ' в месяц</p>' : "") +
    '<button type="button" class="sub-quiet off-last" id="off-skip">Пропустить</button>' +
    '<button type="button" class="sub-primary off-last" id="off-send" hidden>Отправить</button>' + offErrHtml;
  const other = document.getElementById("off-other"), help = document.getElementById("off-help");
  const send = document.getElementById("off-send"), skip = document.getElementById("off-skip");
  body.querySelector(".off-chips").addEventListener("click", (e) => {
    const c = e.target.closest(".off-chip"); if (!c || offSheetBusy) return;
    const k = c.dataset.r, sel = !picked.has(k);
    if (sel) picked.add(k); else picked.delete(k);
    c.setAttribute("aria-pressed", String(sel));
    other.hidden = !picked.has("other"); if (k === "other" && sel) other.focus();
    help.hidden = !picked.has("broken");
    send.hidden = !picked.size; skip.hidden = !!picked.size;
    if (sel && !help.hidden && (k === "broken" || k === "other")) help.scrollIntoView({ block: "nearest" });   // контакты не прячутся под кнопкой
  });
  skip.addEventListener("click", () => closeOffSheet());
  send.addEventListener("click", async () => {
    offSheetBusy = true; send.disabled = other.disabled = true; send.textContent = "Отправляем…";
    const ok = await save();
    offSheetBusy = false;
    if (!ok) {
      send.disabled = other.disabled = false; send.textContent = "Отправить";
      offErr("Ответ не отправился. Продление отключено, это уже сработало. Попробуй ещё раз или просто закрой окно.");
      return;
    }
    offThanks(d, picked.has("just_in_case"), back);
  });
}

// Третий шаг: причины записаны. Включить обратно предлагаем только при «На всякий случай» и если это без оплаты (d.resume).
function offThanks(d, justInCase, back) {
  const body = offSheet(back), offer = justInCase && d.resume, remind = offer && d.resume.can_remind;   // причины уже ушли, при закрытии не шлём
  const label = remind ? "Включить и напомнить" : "Включить продление";
  body.innerHTML = '<b class="off-title" id="off-title">Спасибо, записали 💜</b>' + (offer
    ? '<p class="off-text">' + (remind
        ? "Если боишься забыть о списании, можем включить продление обратно и напомнить <b>" + escapeHtml(remindWords(d.resume.charge_on)) + "</b>, за 3 дня до оплаты. Отключить можно будет и тогда."
        : "Если передумаешь, можно включить продление обратно. Сейчас ничего не спишется, следующая оплата <b>" + escapeHtml(dayWords(d.resume.charge_on)) + "</b>. Отключить можно в любой день.") + '</p>' +
      '<button type="button" class="sub-primary" id="off-back">' + label + '</button>' +
      '<button type="button" class="sub-ghost off-last" id="off-stay">Оставить отключённым</button>' + offErrHtml
    : '<button type="button" class="sub-ghost off-last off-only" id="off-stay">Закрыть</button>');
  const on = document.getElementById("off-back"), stay = document.getElementById("off-stay");
  stay.addEventListener("click", () => closeOffSheet());
  if (!on) return;
  on.addEventListener("click", async () => {
    offSheetBusy = true; on.disabled = stay.disabled = true; on.textContent = "Включаем…";
    const r = await carePost(RESUME_SUB_URL, null, 35000);
    if (r.state === "ok" && r.data.ok) {
      const m = remind ? await carePost(RENEWAL_CARE_URL, { action: "remind" }, 20000) : null;
      offSheetBusy = false;
      offDone(m && m.state === "ok" && m.data.ok ? m.data : { charge_on: d.resume.charge_on, remind_failed: !!remind });
      refreshSubQuiet();
      refreshHomeQuiet();
      return;
    }
    offSheetBusy = false; on.disabled = stay.disabled = false; on.textContent = label;
    if (r.data.result === "need_checkout") { offSheetClose = null; closeOffSheet(); goPay("subscription", d.kept); return; }
    offErr(r.state === "unreachable" ? "Нет ответа от сервера. Обнови экран: там видно, включилось ли продление."
      : "Не получилось включить, продление пока отключено. Попробуй ещё раз или напиши нам: " + supportContactsHtml() + ".");
  });
}

// Карточка над поиском: «Доступ до ...» у отключившей или напоминание о списании. Одна за раз, доступ важнее.
// Крестик прячет до завтра (по дню телефона).
const CARE_HIDE_KEY = "irenabio_care_hide";
const CARE_IC = {
  time: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10M7 21h10M8 3v3.5c0 2.2 4 3.8 4 5.5s-4 3.3-4 5.5V21M16 3v3.5c0 2.2-4 3.8-4 5.5s4 3.3 4 5.5V21"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.3v.2"/></svg>',
  bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10 21h4"/></svg>'
};
function renderCare(data, sprint, done, total) {
  const box = document.getElementById("home-care");
  if (!box) return;
  if (!data.pay_fail) closePayFail();   // оплатила или срок вышел: окно больше не о чем
  else { renderPayFailCard(box, data.pay_fail); return; }
  const e = data.end_card, m = e ? null : data.remind_card, kind = e ? "end" : "remind";
  // Карточки по одной: доступ, напоминание, профиль.
  if (!e && !m && data.profile && data.profile.card && !introDue(data.profile)) { renderProfileCard(box); return; }
  let hidden = "";
  try { hidden = localStorage.getItem(CARE_HIDE_KEY) || ""; } catch (x) {}
  const today = new Date().toDateString();
  box.hidden = !(e || m) || hidden === kind + ":" + today;
  if (box.hidden) { box.innerHTML = ""; return; }
  const shell = (cls, ic, title, sub, inner) => '<div class="care-card ' + cls + '"><div class="care-head"><span class="care-ic">' + ic + '</span>' +
    '<div class="care-t"><b>' + escapeHtml(title) + '</b><span>' + escapeHtml(sub) + '</span></div>' +
    '<button type="button" class="care-x" aria-label="Скрыть до завтра"><i class="ti ti-x"></i></button></div>' + inner + '</div>';
  if (e) {
    const end = dayWords(e.access_end_on), last = e.days_left <= 1, sum = priceText(e), resume = e.kind === "resume";
    const left = Math.max(0, total - done), pct = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
    box.innerHTML = shell(last ? "care-last" : "", last ? CARE_IC.warn : CARE_IC.time,
      e.days_left === 0 ? "Сегодня последний день доступа" : e.days_left === 1 ? "Доступ закроется завтра" : "Доступ до " + end,
      last ? end + " \u00B7 продление выключено" : "Продление выключено",
      (sprint && done >= 3 ? '<p class="care-p">«' + escapeHtml(sprint.title) + '»: ' + done + ' из ' + total + ' дней позади' +
        (left ? ', ещё ' + left + ' до конца программы' : '') + '.</p><div class="care-bar"><i style="width:' + pct + '%"></i></div>' : "") +
      '<button type="button" class="sub-primary care-go">' + (resume ? "Включить продление" : "Продлить" + (sum ? " за " + escapeHtml(sum) : "")) + '</button>' +
      '<p class="care-note">' + (resume ? escapeHtml(dayWords(e.charge_on) + (sum ? " спишется " + sum : " подписка продлится")) + '. ' : "") + 'Продление можно выключить в любой момент</p>' +
      '<p class="off-err care-err" role="alert" hidden></p>');
    const go = box.querySelector(".care-go"), kept = e.kept ? { amount: e.amount, currency: e.currency } : null;
    go.addEventListener("click", async () => {
      if (!resume) { goPay("home", kept); return; }
      go.disabled = true; go.textContent = "Включаем…";
      const r = await carePost(RESUME_SUB_URL, null, 35000);
      if (r.state === "ok" && r.data.ok) { offDone({ charge_on: e.charge_on }); refreshHomeQuiet(); return; }
      if (r.data.result === "need_checkout") { goPay("home", null); return; }
      go.disabled = false; go.textContent = "Включить продление";
      const err = box.querySelector(".care-err");
      err.innerHTML = r.state === "unreachable" ? "Нет ответа от сервера. Обнови экран: там видно, включилось ли продление."
        : "Не получилось включить. Попробуй ещё раз или напиши нам: " + supportContactsHtml() + ".";
      err.hidden = false;
    });
  } else {
    const sum = priceText(m);
    box.innerHTML = shell("", CARE_IC.bell, "Продление " + dayWords(m.charge_on), sum ? "Спишется " + sum : "Подписка продлится",
      '<p class="care-p">Ты просила напомнить. Если остаёшься, делать ничего не нужно.</p>' +
      '<button type="button" class="sub-ghost care-go">Отключить продление</button>');
    box.querySelector(".care-go").addEventListener("click", () => openSubscription({ standalone: false, off: true }));
  }
  box.querySelector(".care-x").addEventListener("click", () => {
    try { localStorage.setItem(CARE_HIDE_KEY, kind + ":" + today); } catch (x) {}
    box.hidden = true; box.innerHTML = "";
  });
}

// ===================== ОКНО «ОПЛАТА НЕ ПРОШЛА» (28.12.2026) =====================
// Показывать ли, дату и цены решает сервер (get-home: pay_fail). Здесь только показ.
// Раз в день, не поверх звука, видео, кассы и других окон. Закрывается только кнопкой. Потом наверху главной остаётся карточка.
const PAY_FAIL_KEY = "irenabio_payfail_day";
const PAY_FAIL_SRC = "okno_oplata";
const PAY_FAIL_IC = '<svg class="pf-ic" viewBox="0 0 96 76" aria-hidden="true"><rect x="4" y="6" width="74" height="52" rx="9" fill="#6B4A85"/>' +
  '<rect x="4" y="18" width="74" height="11" fill="#2E1C38"/><rect x="13" y="41" width="24" height="6" rx="3" fill="#CDB4DE"/>' +
  '<circle cx="74" cy="54" r="19" fill="#FF2D3F" stroke="#1F1824" stroke-width="5"/>' +
  '<path d="M67.5 47.5l13 13M80.5 47.5l-13 13" stroke="#fff" stroke-width="5" stroke-linecap="round"/></svg>';
const PAY_WAIT_MS = 15 * 60000;
var payTriedAt = 0;      // когда уходила платить; var: renderHome может прийти раньше этой строки
let payFailShown = "";   // запасная отметка дня: localStorage может быть закрыт
let payFailBack = null;  // куда вернуть фокус
const payFailOpen = () => { const el = document.getElementById("pay-fail"); return !!el && !el.hidden; };
// Дата следующей попытки (29.12.2026): сервер отдаёт её, только когда попытка назначена. need_card - банк не берёт саму карту.
const nextTryText = (x) => x.next_try_on ? "Попробуем списать ещё раз " + dayWords(x.next_try_on) + "."
  : x.need_card ? "Банк не принимает эту карту, сами списывать больше не будем. Оплати другой." : "";
const payFailEndText = (p) => "Доступ закроется " + dayWords(p.access_end_on);
async function sendPayFail(ref) {
  try {
    const token = await getToken();
    if (!token) return;
    await fetch(routeUrl(MEMBER_EVENT_URL), { method: "POST", keepalive: true,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token }, body: JSON.stringify({ ev: "pay_fail", ref }) });
  } catch (e) {}
}
// Играет звук или видео. Плеер в iframe состояние не отдаёт: фокус внутри него значит, что она его трогала.
function mediaBusy() {
  if (Array.from(document.querySelectorAll("audio, video")).some((m) => !m.paused && !m.ended)) return true;
  const a = document.activeElement;
  return !!a && a.tagName === "IFRAME" && a.offsetParent !== null;
}
function payFailBlocked() {
  if (document.hidden || mediaBusy() || payBackOpen() || document.querySelector(".sheet:not([hidden])")) return true;
  if ([els.viewCheckout, els.viewLavaReturn, els.viewLavaCurrency, els.viewPassword].some((v) => v && !v.hidden)) return true;
  // Только что уходила платить: ответ кассы может ещё ехать, говорить «не прошла» рано.
  return Date.now() - payTriedAt < PAY_WAIT_MS;
}
function maybePayFail() {
  const p = homeData && homeData.pay_fail;
  if (!p || payFailOpen()) return;
  const mark = p.today + ":" + p.access_end_on;
  let seen = payFailShown;
  try { seen = localStorage.getItem(PAY_FAIL_KEY) || seen; } catch (e) {}
  if (seen === mark || payFailBlocked()) return;
  payFailShown = mark;
  try { localStorage.setItem(PAY_FAIL_KEY, mark); } catch (e) {}
  openPayFail(p);
}
function openPayFail(p) {
  let el = document.getElementById("pay-fail");
  if (!el) {
    el = document.createElement("div");
    el.id = "pay-fail"; el.className = "pf"; el.hidden = true;
    document.body.appendChild(el);
    el.addEventListener("keydown", (e) => {   // фокус не уходит под окно
      if (e.key !== "Tab") return;
      const b = el.querySelectorAll("button"), first = b[0], last = b[b.length - 1], a = document.activeElement;
      if (e.shiftKey ? a !== last : a === last) { e.preventDefault(); (e.shiftKey ? (a === first ? last : first) : first).focus(); }
    });
  }
  const cur = (n) => escapeHtml(priceText({ amount: n, currency: p.currency })).replace(/ /g, "\u00A0");
  const later = p.last_day ? "Не сейчас" : "Напомнить завтра";
  el.innerHTML = '<div class="pf-panel" role="dialog" aria-modal="true" aria-labelledby="pf-title" aria-describedby="pf-text" tabindex="-1">' + PAY_FAIL_IC +
    '<h2 id="pf-title">Оплата не прошла</h2>' +
    '<p class="pf-when">' + escapeHtml(payFailEndText(p)) + '</p>' +
    '<p class="pf-text" id="pf-text">Так бывает, если на карте не хватило денег или банк не пропустил платёж. ' + (p.need_card ? "" : "Попробуй ещё раз, можно другой картой.") + '</p>' +
    (nextTryText(p) ? '<p class="pf-next">' + escapeHtml(nextTryText(p)) + '</p>' : "") +
    (p.new_amount ? '<p class="pf-price">Твоя цена остаётся <b>' + cur(p.amount) + ' в\u00A0месяц</b>, <span>для новых уже ' + cur(p.new_amount) + '</span></p>' : "") +
    '<button type="button" class="sub-primary" id="pf-pay">Продлить</button><button type="button" class="sub-ghost" id="pf-later">' + later + '</button></div>';
  el.querySelector("#pf-pay").addEventListener("click", () => { sendPayFail("pay"); closePayFail(); payFailPay(p); });
  el.querySelector("#pf-later").addEventListener("click", () => { sendPayFail("later"); closePayFail(); });
  payFailBack = document.activeElement;
  el.hidden = false;
  document.body.classList.add("pf-lock");
  const box = document.getElementById("home-care"); if (box) box.hidden = true;   // карточка наверху появляется после кнопки
  el.querySelector(".pf-panel").focus({ preventScroll: true });
  sendPayFail("seen");
}
function closePayFail() {
  if (!payFailOpen()) return;
  document.getElementById("pay-fail").hidden = true;
  document.body.classList.remove("pf-lock");
  const box = document.getElementById("home-care"), p = homeData && homeData.pay_fail;
  if (box && p) renderPayFailCard(box, p);
  try { if (payFailBack && payFailBack !== document.body) payFailBack.focus({ preventScroll: true }); } catch (e) {}
  payFailBack = null;
}
// Касса с её ценой, как с экрана «Подписка».
function payFailPay(p) {
  setCoSubGrace(true);
  goPay("home", p.kept ? { amount: p.amount, currency: p.currency } : null, PAY_FAIL_SRC);
}
function renderPayFailCard(box, p) {
  box.hidden = payFailOpen();
  box.innerHTML = '<div class="care-card care-fail"><div class="care-head"><div class="care-t"><b>' +
    escapeHtml(payFailEndText(p)) + '</b><span>' + escapeHtml(p.next_try_on ? "Оплата не прошла, попробуем ещё раз " + dayWords(p.next_try_on) : p.need_card ? "Оплата не прошла, нужна другая карта" : "Оплата не прошла") + '</span></div></div>' +
    '<button type="button" class="sub-primary care-go">Продлить</button></div>';
  box.querySelector(".care-go").addEventListener("click", () => payFailPay(p));
}
// Приложение вернули из фона: новый день или оплата в другом окне. Перечитываем дом не чаще раза в минуту и только
// если окно ещё нужно или день сменился. После ухода на оплату проверяем чаще: карточка исчезает, как только деньги дошли.
let payFailAt = Date.now(), payFailDay = new Date().toDateString();
async function recheckPayFail() {
  const day = new Date().toDateString();
  if (document.hidden || !homeData || (!homeData.pay_fail && day === payFailDay) || Date.now() - payFailAt < 60000) return;
  payFailAt = Date.now(); payFailDay = day;
  await refreshHomeQuiet();
  maybePayFail();
}
document.addEventListener("visibilitychange", recheckPayFail);
window.addEventListener("pageshow", (e) => { if (e.persisted) recheckPayFail(); });
function watchPaid() {
  if (!homeData || !homeData.pay_fail || Date.now() - payTriedAt > PAY_WAIT_MS) return;
  [4000, 12000, 30000].forEach((ms) => setTimeout(() => { if (homeData && homeData.pay_fail) refreshHomeQuiet(); }, ms));
}

// Тумблер темы УДАЛЁН (редизайн, шаг A): схема теперь одна - тёмная. Атрибут data-theme="dark"
// стоит статикой на <html>, светлых токенов в style.css больше нет, а ключ irena_theme='light'
// у переключавшихся ранее снимается одноразовой затиркой в <head>. Пункт меню #hmenu-theme
// убран из index.html - здесь ловить нечего.

// ===================== ПЛИТКИ: мини-аппы (пилот - Тренировки/workout) =====================
// Клик по плитке -> mint-app-token (сервер проверяет веб-подписку) -> открыть мини-апп на его
// СОБСТВЕННОМ домене с токеном во фрагменте #. Плитку видит только залогиненный с подпиской
// (дом показывается лишь после verify-access-web), поэтому mint обычно успешен.
const MINT_APP_TOKEN_URL = SUPABASE_URL + "/functions/v1/mint-app-token";
const MEMBER_EVENT_URL = SUPABASE_URL + "/functions/v1/member-event";   // звук дня подписчицы (01.12.2026)
// ?v= - кэш-бост для веб-открытия, бампать при обновлении самого мини-аппа.
// path - открыть на СВОЁМ origin через sw.js (адресная строка чистая, окно
// "с экрана Домой" на iOS не рвётся). У кого path нет - уходит по url, как раньше.
// Список путей ОБЯЗАН совпадать с MINI в sw.js.
const MINI_APPS = {
  // workout С path с 20.08: домен app.irenabio.com добавлен ко всем 14 роликам
  // в кабинете Kinescope (проверено руками), ограничение снято.
  workout: { url: "https://vladlen00.github.io/workout/", v: "4", path: "/workout/" },
  // glutes С path с 14.09. Выводился 18.08 «из-за прогресса в localStorage», причина
  // была НЕВЕРНОЙ: на вебе прогресс не сохраняется нигде. Разбор в истории sw.js.
  glutes: { url: "https://vladlen00.github.io/glutes/", v: "4", path: "/glutes/" },
  // biohack-трекер - один апп, экран выбирается через ?startapp= (читается App.js из search).
  podruzhka: { url: "https://biohack-tracker-blond.vercel.app/", v: "1", q: "startapp=ai" },
  zdorovie: { url: "https://biohack-tracker-blond.vercel.app/", v: "1", q: "startapp=checkin" },
  cycle: { url: "https://vladlen00.github.io/cycle/", v: "3", path: "/cycle/" },
  // Курс «Игра в долгую», широкая карточка под Подружкой (02.10). С path, как glutes: вход тот же
  // (verify-app-token), localStorage курс не трогает, ролики Kinescope разрешены и для
  // app.irenabio.com. v сверен с START_ROUTES студии (/dolgaya/?v=3).
  dolgaya: { url: "https://vladlen00.github.io/dolgaya/", v: "3", path: "/dolgaya/" },
  // relax БЕЗ path СОЗНАТЕЛЬНО: с нашего origin рвётся возврат из медитаций в студию
  // (кнопка возврата забирает остаток прошлой сессии и затирает им свежий токен).
  // Воспроизведено дважды на живом. См. исключение в sw.js.
  relax: { url: "https://vladlen00.github.io/studio/", v: "18" },
  // Две медитации глубокого расслабления: плиток на доме нет, открываются метками
  // из текста дня (Анти-хаос, день 1). Версии сверены с RELAX_WEB_APPS студии 21.09.
  meditation: { url: "https://vladlen00.github.io/meditation/", v: "3" },       // «Глубокое расслабление», дневная
  sleep:      { url: "https://vladlen00.github.io/sleep-meditation/", v: "3" }, // «Глубокий сон», ночная
  // Ещё две практики Студии для меток из дней «Анти-хаоса» (день 5 и день 8). Версии сверены
  // с RELAX_WEB_APPS студии 23.09.2026.
  breathing446: { url: "https://vladlen00.github.io/breathing446/", v: "5" },        // «Дыхание 4·4·6»
  anxiety:    { url: "https://vladlen00.github.io/anxiety-meditation/", v: "3" },  // «Внутреннее спокойствие», 19 мин
  // «Один день» для метки из дня 3 «Биохакинга отношений» (02.10). Версия сверена с
  // RELAX_WEB_APPS студии 02.10.2026.
  oneday:     { url: "https://vladlen00.github.io/oneday/", v: "3" },
  // Тест «Возраст тела»: плитки на доме нет, открывается меткой из текста дня.
  // bodyage БЕЗ path СОЗНАТЕЛЬНО: общий ключ темы irena_theme, наш index.html его
  // затирает - выбор темы перестал бы запоминаться. См. исключение в sw.js.
  bodyage: { url: "https://vladlen00.github.io/bodyage/", v: "2" },
};

// opts.ret - куда мини-апп вернёт кнопкой «назад» на вебе (метки внутри дня: обратно в
// этот день). Едет во фрагменте рядом с токеном, мини-апп кладёт его в свой sessionStorage.
async function openMiniApp(appKey, tileEl, opts) {
  const app = MINI_APPS[appKey];
  if (!app || !tileEl || tileEl.dataset.busy === "1") return;
  // Студия ХРАНИТ адрес возврата между своими медитациями (они возвращаются в неё без адреса),
  // поэтому вход в неё с дома обязан явно сказать «назад - на дом», иначе остался бы давний день.
  const ret = (opts && opts.ret) || (appKey === "relax" ? "https://app.irenabio.com/" : null);
  const sub = tileEl.querySelector(".t5s, .sheet-card-sub, .home-wide-sub");
  const subText = sub ? sub.textContent : "";
  const flash = (msg) => { if (sub) { sub.textContent = msg; setTimeout(() => { sub.textContent = subText; }, 3000); } };
  tileEl.dataset.busy = "1";
  tileEl.style.opacity = "0.55";
  try {
    const token = await getToken();
    if (!token) { routeHomeOrCheckout(); return; }   // сессия потерялась -> перемаршрутизируем
    // С автоповтором: в базу не пишет (только подписывает JWT), идемпотентно, и стоит
    // на пути к контенту. Экран связи здесь не показываем: плитка сообщает о сбое на
    // месте, человек остаётся на доме и ничего не теряет.
    const r = await sbFetch(MINT_APP_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      // Ключ аппа нужен серверу, чтобы выбрать срок токена: студии 90 минут (женщина уходит
      // из неё в медитацию и возвращается кнопкой, на возврате токен проверяется заново),
      // остальным прежние 15. Решение о сроке принимает сервер, здесь только назначение.
      body: JSON.stringify({ app: appKey }),
    }, { retry: true });
    if (r.state === "unreachable") { flash("Нет связи, попробуйте ещё раз"); return; }
    const res = { ok: r.state === "ok" };
    const data = r.data || {};
    if (res.ok && data.ok && data.token) {
      const frag = "#irena_token=" + encodeURIComponent(data.token) +
                   "&exp=" + encodeURIComponent(data.expiresIn || 3600) +
                   (ret ? "&irena_return=" + encodeURIComponent(ret) : "");
      const q = app.q ? "&" + app.q : "";   // напр. startapp=ai для biohack-экрана
      // Воркер активен И у аппа есть path -> свой origin. Иначе - старый абсолютный
      // адрес, ровно как было. Деградация мягкая: хуже сегодняшнего не станет
      // никогда, в том числе на первом заходе, пока воркер ещё не встал.
      const swOn = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
      const base = (swOn && app.path) ? app.path : app.url;
      location.href = base + "?v=" + encodeURIComponent(app.v) + q + frag;  // уходим со страницы
      return;
    }
    // подписка не подтвердилась (редко: истекла между загрузкой дома и кликом) или сбой сервера
    flash("Не удалось открыть, обновите страницу");
  } finally {
    tileEl.dataset.busy = "0";
    tileEl.style.opacity = "";
  }
}

// Шторки выбора. Плитка с data-group открывает свою шторку; карточки в ней (data-app) минтят
// токен и открывают нужный апп. Плитки с прямым data-app (напр. Подружка) открывают сразу.
const GROUP_SHEETS = { trainings: "trainings-sheet", trackers: "trackers-sheet" };
function openSheetByGroup(group) {
  const id = GROUP_SHEETS[group]; if (!id) return;
  const el = document.getElementById(id); if (el) el.hidden = false;
}

(function wireMiniAppTiles() {
  // Делегат висит на .home-body, а не на .home-tools: Подружка уехала из сетки
  // в широкую карточку и осталась бы без обработчика.
  //
  // ⚠️ СЕЛЕКТОР ОБЯЗАН БЫТЬ ПРИВЯЗАН К #view-home. Витрина повторяет разметку дома,
  // и у неё СВОЙ .home-body, который лежит в документе ВЫШЕ. Голый
  // querySelector(".home-body") с 22.09.2026 находил витрину, а дом подписчицы
  // оставался вообще без обработчика: «Тренировки», «Расслабление», «Трекеры» и
  // карточка Подружки переставали нажиматься. «Продолжить» и «Все спринты» при этом
  // работали - у них свои привязки, и поломка выглядела выборочной.
  const tools = document.querySelector("#view-home .home-body");
  if (tools) {
    tools.addEventListener("click", (e) => {
      const grouped = e.target.closest("[data-group]");
      if (grouped) { openSheetByGroup(grouped.getAttribute("data-group")); return; }
      const tile = e.target.closest("[data-app]");
      if (tile) openMiniApp(tile.getAttribute("data-app"), tile);
    });
  }
  // Делегирование на всех шторках: закрытие по фону/крестику, открытие мини-аппа по карточке.
  document.querySelectorAll(".sheet").forEach((sheet) => {
    sheet.addEventListener("click", (e) => {
      if (e.target.closest("[data-sheet-close]")) { sheet.hidden = true; return; }
      // «Упражнения» (13.10) - не мини-апп, а свой экран-справочник: шторку закрываем сами.
      if (e.target.closest(".sheet-card[data-exercises]")) { sheet.hidden = true; navTo("exercises"); return; }
      const card = e.target.closest(".sheet-card[data-app]");
      if (card) openMiniApp(card.getAttribute("data-app"), card);  // успех -> уходим; ошибка -> flash в карточке
    });
  });
})();

// ===================== ССЫЛКИ-МЕТКИ ВНУТРИ ДНЯ =====================
// В текстах дней из канала остались кнопки вида "ОТКРЫТЬ ТРЕКЕР" и "ОТКРЫТЬ
// В ПРИЛОЖЕНИИ" со ссылками на t.me - для веб-подписчицы это тупик. Вместо них
// ставим обычную ссылку на свой же домен с меткой и ловим её здесь: женщина
// попадает туда же, куда ведёт плитка на доме, вместе с токеном доступа.
//
// Новый тип блока НЕ нужен: mdLite уже делает ссылку из [текст](https://...),
// база, content-admin, get-day и upload.mjs не меняются.
// Старый бандл метку не поймает и просто откроет дом - это не тупик.
const DAY_LINK_PREFIX = "https://app.irenabio.com/#/";
// ВОЗВРАТ В ДЕНЬ (02.10). Мини-апп, открытый меткой, на вебе возвращает кнопкой «назад»
// сюда, на ?open_day=<id>: после входа routeHomeOrCheckout открывает этот день. Раньше
// медитации вели в студию на github.io без токена («Доступ закрыт», no_web_token), а цикл
// и студия - на дом. В Телеграме метки дня не живут (дни только на вебе), ТГ не задет.
const dayReturnUrl = () => currentDayId ? "https://app.irenabio.com/?open_day=" + encodeURIComponent(currentDayId) : null;
const openFromDay = (key, el) => openMiniApp(key, el, { ret: dayReturnUrl() });
const DAY_LINK_ROUTES = {
  relax:     (el) => openFromDay("relax", el),   // Студия: медитации, дыхание, плеер
  trainings: () => openSheetByGroup("trainings"),
  trackers:  () => openSheetByGroup("trackers"),
  bodyage:   (el) => openFromDay("bodyage", el), // тест «Возраст тела», день 1 спринта «Омоложение изнутри»
  cycle:      (el) => openFromDay("cycle", el),      // трекер «Цикл», день 1 спринта «Основы питания»
  meditation: (el) => openFromDay("meditation", el), // «Глубокое расслабление», день 1 «Анти-хаоса»
  sleep:      (el) => openFromDay("sleep", el),      // «Глубокий сон», день 1 «Анти-хаоса»
  breathing446: (el) => openFromDay("breathing446", el), // «Дыхание 4·4·6», день 5 «Анти-хаоса»
  anxiety:    (el) => openFromDay("anxiety", el),    // «Внутреннее спокойствие», день 8 «Анти-хаоса»
  oneday:     (el) => openFromDay("oneday", el),     // «Один день», день 3 «Биохакинга отношений»
  // Ссылки на другие дни и спринты (07.10.2026), вместо ссылок на посты канала t.me/c/...:
  // #/day/<cover_slug>/<номер дня>, #/sprint/<cover_slug>. День ещё не залит или не виден -
  // открываем его спринт, спринта нет - ничего не делаем (женщина остаётся в своём дне).
  podruzhka: (el) => openFromDay("podruzhka", el), // ИИ-подружка, день 5 «Основ питания» (фото тарелки)
  // Курс «Игра в долгую», день 7 «Биохакинга отношений» (08.10). В Телеграме курс живёт в студии
  // (START_ROUTES), на сайте подписчица идёт в сам курс с возвратом в день, гостья - на экран #urok.
  dolgaya: (el) => {
    if (/Telegram/.test(navigator.userAgent || "")) { location.href = "https://t.me/relax2000_bot/studio?startapp=dolgaya"; return; }
    if (homeData) openFromDay("dolgaya", el); else openUrok();
  },
  // Справочник «Упражнения» (13.10.2026), вместо ссылок на меню упражнений канала (пост 32).
  // Подписчица - на экран упражнений (стек вернёт в день), гостья - в шторку «Тренировки».
  exercises: () => {
    if (homeData) { navTo("exercises"); return; }
    const t = SC_TOOLS.find((x) => x.key === "trainings");
    if (t) openLockSheet("tool", t);
  },
  day:    (el) => openDayLink(el),
  sprint: (el) => openDayLink(el),
};
function openDayLink(el) { openDayPath((el.getAttribute("href") || "").slice(DAY_LINK_PREFIX.length)); }
// path - «day/<cover_slug>/<N>» или «sprint/<cover_slug>»: из метки в тексте дня и из адреса (DEEP_LINK).
function openDayPath(path) {
  const m = String(path || "").match(/^(day|sprint)\/([\w-]+)(?:\/(\d+))?/);
  if (!m) return;
  const sprint = homeSprints(homeData).find((s) => s.cover_slug === m[2]);
  if (!sprint) return;
  const day = m[1] === "day" && m[3] ? handbookDay([m[2], Number(m[3])]) : null;
  if (day) navTo("day", day.id);
  else navTo("sprint", sprint.id);
}
document.addEventListener("click", (e) => {
  const a = e.target.closest('a[href^="' + DAY_LINK_PREFIX + '"]');
  if (!a) return;
  const key = a.getAttribute("href").slice(DAY_LINK_PREFIX.length).replace(/[/?#].*$/, "");
  const go = DAY_LINK_ROUTES[key];
  if (!go) return;   // незнакомая метка - пусть работает как обычная ссылка
  e.preventDefault();
  go(a);
});

// ===================== ПРЯМЫЕ ССЫЛКИ НА РАЗДЕЛЫ (06.12.2026) =====================
// Адрес app.irenabio.com/#/day/<uuid>, #/day/<cover_slug>/<N>, #/sprint/<cover_slug>, #/relax,
// #/podruzhka, #/sprints. Раньше такой адрес открывал дом: метки ловил только клик в тексте дня.
// Якорь снимаем сразу при загрузке (перезагрузка и «назад» раздел заново не откроют), а цель
// держим до входа: в памяти и в localStorage на DEEP_LINK_TTL_MS (письмо «пароль» открывает
// новую вкладку). Подписчица идёт туда же, куда ведёт тап на доме (navTo / openMiniApp с плитки),
// гостья - туда же, куда её тап на витрине (замок, бесплатный день, полка).
const DEEP_LINK_KEY = "irenabio_deeplink";
const DEEP_LINK_TTL_MS = 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseDeepLink(hash) {
  const m = /^#\/(relax|podruzhka|sprints|off|day|sprint)(?:\/([\w-]+)(?:\/(\d+))?)?\/?$/.exec(hash || "");
  if (!m) return null;
  const key = m[1], a = m[2], n = m[3];
  if (key === "day" || key === "sprint") {
    if (!a) return null;
    if (key === "day" && UUID_RE.test(a)) return { key: "day", id: a.toLowerCase() };
    return { key: key, path: key + "/" + a + (n ? "/" + n : "") };
  }
  return a ? null : { key: key };
}
let deepLinkPending = null;
function takeDeepLinkFromHash() {
  const h = location.hash;
  const dl = parseDeepLink(h);
  if (!dl) return null;
  try { history.replaceState(history.state, "", location.pathname + location.search); } catch (e) {}
  try { localStorage.setItem(DEEP_LINK_KEY, JSON.stringify({ h: h, t: Date.now() })); } catch (e) {}
  deepLinkPending = dl;
  return dl;
}
// Цель после входа: забирается один раз (дальше обычный дом).
function takePendingDeepLink() {
  let dl = deepLinkPending;
  deepLinkPending = null;
  try {
    if (!dl) {
      const s = JSON.parse(localStorage.getItem(DEEP_LINK_KEY) || "null");
      if (s && Date.now() - Number(s.t) < DEEP_LINK_TTL_MS) dl = parseDeepLink(s.h);
    }
    localStorage.removeItem(DEEP_LINK_KEY);
  } catch (e) {}
  return dl;
}
// Подписчица (дом уже нарисован, homeData есть). «Назад» из дня и спринтов - navBack -> дом.
function openDeepLink(dl) {
  if (dl.key === "day" && dl.id) { navTo("day", dl.id); return; }
  if (dl.path) { openDayPath(dl.path); return; }
  if (dl.key === "off") { openSubscription({ standalone: false, off: true }); return; }   // окно отключения, из письма
  if (dl.key === "sprints") { navTo("sprints"); return; }
  const tile = document.querySelector('#view-home [data-app="' + dl.key + '"]');
  if (tile) openMiniApp(dl.key, tile);   // как тап по плитке: токен, уход в мини-апп
}
// Гостья без входа. shown - промис showShowcase (снимок нарисован, живой ответ ещё идёт).
async function openDeepLinkGuest(dl, shown) {
  const stillOnShowcase = () => { const v = document.getElementById("view-showcase"); return v && !v.hidden; };
  if (dl.key === "off") { showLogin(); return; }   // отключение только после входа
  if (dl.key === "podruzhka") { openLockSheet("podruzhka"); return; }
  if (dl.key === "relax") { const t = SC_TOOLS.find((x) => x.key === "relax"); if (t) openLockSheet("tool", t); return; }
  if (dl.key === "sprints") {
    const shelf = document.getElementById("sc-shelf");
    if (shelf && !shelf.children.length) await shown;
    if (shelf && stillOnShowcase()) shelf.scrollIntoView({ block: "start" });
    return;
  }
  if (!scSprints().length) await shown;
  if (!stillOnShowcase()) return;
  if (dl.path) {
    const m = dl.path.match(/^(day|sprint)\/([\w-]+)(?:\/(\d+))?/);
    const s = scSprints().find((x) => x.cover_slug === m[2]);
    if (!s) return;
    const f = m[1] === "day" && m[3] ? findFreeDayId({ slug: m[2], n: Number(m[3]) }) : null;
    if (f) openFreeDay(f); else openLockSheet("sprint", s);
    return;
  }
  // День по id: бесплатный открываем, закрытый - шторка его программы. Программу дня знает
  // только индекс поиска (get-public отдаёт лишь бесплатные дни).
  if (scSprints().some((s) => (s.free_days || []).some((f) => f.id === dl.id))) { openFreeDay(dl.id); return; }
  const idx = await srchLoadIndex();
  if (!stillOnShowcase()) return;
  const d = idx && (idx.days || []).find((x) => x.id === dl.id);
  if (!d) return;
  if (d.f) { openFreeDay(dl.id); return; }
  const sp = (idx.sprints || []).find((x) => x.id === d.s);
  if (sp && sp.k === "handbook") { openLockSheet("handbook"); return; }
  const s = scSprints().find((x) => x.id === d.s);
  if (s) openLockSheet("sprint", s);
}
const DEEP_LINK_START = takeDeepLinkFromHash();
// Якорь поменяли в уже открытой вкладке (вставили адрес с тем же доменом). Слушатель стоит
// выше scRouteByHash, а scHashSelf глушит его разбор: якорь мы сами сняли, витрину не перерисовываем.
window.addEventListener("hashchange", () => {
  const dl = takeDeepLinkFromHash();
  if (!dl) return;
  scHashSelf = true;
  setTimeout(() => { scHashSelf = false; }, 0);
  if (homeData) { takePendingDeepLink(); openDeepLink(dl); return; }
  if (sb && hasStoredSession()) return;   // вход идёт: цель заберёт routeHomeOrCheckout
  hideContentViews();
  openDeepLinkGuest(dl, showShowcase());
});

// ===================== ЭКРАНЫ СТАРТ / ВХОД =====================
// Незалогиненного встречает СТАРТ (выбор: войти / оформить), а не сразу checkout.
function hideEntryViews() {
  const vs = document.getElementById("view-start"); if (vs) vs.hidden = true;
  const vl = document.getElementById("view-login"); if (vl) vl.hidden = true;
  const vr = document.getElementById("view-reset"); if (vr) vr.hidden = true;
  const vc = document.getElementById("view-claim"); if (vc) vc.hidden = true;
  const vd = document.getElementById("view-showcase"); if (vd) vd.hidden = true;
  hideUrok();
  hideSearchView();
  scChrome(false);
}
// ===================== ВИТРИНА (домашний экран для незалогиненной) =====================
// Это НЕ лендинг и не отдельная страница: тот же экран, что у подписчицы, только с
// замками и продающим слоем. После оплаты замки исчезают, экран остаётся тот же.
//
// Всё содержимое приезжает из get-public: состав библиотеки, названия дней, числа,
// ЦЕНА. Руками на витрине не написано ни одного числа и ни одной цены - иначе они
// разъедутся с кассой в первый же месяц, ровно как разъезжалась оферта с кодом.
//
// Заплатка "что внутри" (DEMO_INSIDE/DEMO_SUBHEAD/showDemoIntro) удалена: список
// программ теперь один и живёт в базе.

let publicData = null;

// Демо-копии мини-аппов. Ведут на github.io и НЕ требуют ни сессии, ни токена.
// С 30.09.2026 дыхание 4-4-6 и тест «Возраст тела» больше не бесплатные: их демо
// убраны отсюда, а сами демо-страницы сняты с публикации (Pages выключен).
// С 20.10.2026 демо «Ягодиц» с витрины убрано (страница glutes-demo пока живёт).
// С 29.10.2026 «Один день» живёт на НАШЕМ домене: файл oneday-demo/index.html в этом
// репозитории, главная копия, текст правят там. Старая страница на github.io заморожена.
// Воркер тут ни при чём: "oneday-demo" нет в MINI, файл отдаёт сам Pages.
// С 29.10.2026 тем же способом и «Женское тело»: workout-demo/index.html, главная копия.
// Сегмент "workout-demo" не равен "workout" из MINI, воркер его не трогает.
const DEMO_LINKS = {
  oneday:       "/oneday-demo/",
  workout:      "/workout-demo/",
};

// Справочник «Упражнения» (13.10.2026, каталог EXERCISES ниже). Константы стоят ЗДЕСЬ, выше
// SC_TOOLS: тот вычисляется при загрузке, а const до объявления роняет весь бандл.
const EXERCISES_SPRINT_TITLE = "Справочник: упражнения";

// Плитки инструментов. Порядок и метки по утверждённому макету D.
// Состав внутри плитки пишется руками СОЗНАТЕЛЬНО: мини-аппы живут не в базе, а в
// отдельных репозиториях, и никакого «источника правды» для них в get-public нет.
// Числа же (сколько программ) всегда из базы.
const SC_TOOLS = [
  { key: "trainings", icon: "trainings", name: "Тренировки", sub: "и упражнения", chip: "1 пробная", try: true,
    title: "Тренировки",
    // 04.11.2026: вместо четырёх строк две карточки с картинкой (макет trenirovki-2).
    // «Женское тело» ведёт в демо (событие demo / workout, как раньше), «Ягодицы» закрыты
    // целиком и ведут на кассу (событие sheet_buy / trainings:glutes). Числа из каталогов
    // мини-аппов: workout 01-06 и МТД, glutes 10 тренировок и 20 разборов техники.
    // Строки «дыхание животом» и «Остальные...» убраны. Дом подписчицы рисуется не отсюда.
    lead: "Программы Ирены с видео: занимаешься дома, без зала.",
    cards: [
      { name: "Женское тело", sub: "7 тренировок · плоский живот и тазовое дно", cover: "workout",
        demo: "workout", chip: "первая бесплатно" },
      { name: "Биохакинг ягодиц", sub: "10 тренировок и 20 разборов техники", cover: "glutes",
        buyTag: "trainings:glutes", chip: "в подписке" },
    ],
    items: [] },
  // 29.10.2026: у гостьи плитка и шторка называются «Медитации» (было «Расслабление»). Ключ relax
  // и метки прежние. Дом подписчицы рисуется НЕ отсюда (index.html, data-app="relax") и остался
  // «Расслабление»: менять название здесь дом не задевает.
  { key: "relax", icon: "relax", name: "Медитации", sub: "и дыхание", chip: "1 пробная", try: true,
    title: "Медитации",
    // Названия как в Студии практик (studio/index.html, вкладки Медитации, Дыхание, Музыка), 03.10.
    // 28.10: медитации сверены со студией, названия и порядок её вкладки «Медитации».
    // «Один день» первым, потому что он пробный.
    items: [
      { name: "Медитация «Один день»", demo: "oneday" },
      { name: "Мне можно всё", locked: true },
      { name: "Медитация счастливых отношений", locked: true },
      { name: "Настройка на день", locked: true },
      { name: "Отпускание контроля", locked: true },
      { name: "Медитация чувственности", locked: true },
      { name: "Глубокое расслабление", locked: true },
      { name: "Глубокий сон", locked: true },
      { name: "Внутреннее спокойствие", locked: true },
      { name: "Медитация стройности", locked: true },
      { name: "Детская медитация", locked: true },
      { name: "Митохондрии", locked: true },
      { name: "Идеальная реальность", locked: true },
      { name: "Горит внутри", locked: true },
      { name: "Дыхание 4·7·8", locked: true },
      { name: "Дыхание 4·4·6", locked: true },
      { name: "Музыка для медитации", locked: true },
    ] },
  // Без chip: бесплатного внутри больше нет, метка на плитке не рисуется.
  { key: "trackers", icon: "trackers", name: "Трекеры", sub: "здоровье и цикл",
    title: "Трекеры",
    // Строка пользы сверена с самими трекерами 03.10 (bodyage, cycle, трекер «Здоровье»).
    items: [
      { name: "Возраст тела", locked: true,
        desc: "тест из 7 блоков: сила, баланс, выносливость, сердце. Узнаешь, на сколько лет работает твоё тело" },
      { name: "Цикл", locked: true,
        desc: "календарь: в какой ты фазе, какой день цикла и когда примерно следующая менструация" },
      { name: "Здоровье", locked: true,
        desc: "каждый день отмечаешь сон, энергию, стресс и настроение и видишь, как они меняются" },
    ] },
  // Справочники и курс (05.10): сетка теперь как у подписчицы на доме, тот же порядок и иконки.
  // Справочники ведут в свою шторку (kind "handbook"), состав берётся из HANDBOOK.
  { key: "handbook", icon: "handbook", iconV: 2, name: "Справочники", sub: "добавки, анализы" },
  // Курс ведёт на экран #urok, где первый урок открыт. Была широкая карточка под Подружкой.
  { key: "dolgaya", icon: "dolgaya", name: "Игра в долгую", sub: "курс об отношениях", chip: "1 пробный" },
  // Метка считается из базы, поэтому chip тут нет.
  { key: "library", icon: "sprints", name: "Все спринты", sub: "библиотека" },
];

// Своё бесплатное демо у программы. Женщина, которая смотрит на ягодицы, должна
// узнать, что можно попробовать ИХ, а не соседний спринт.
// О чём программа, для шторки недолитой программы на витрине (03.10). Тексты из
// оглавлений спринтов в канале (ЖКТ - пост 208, Питание - посты 264 и 265), не выдуманы.
const SPRINT_ABOUT = {
  "gut-body": "Минус вздутие, стабильное пищеварение и плоский живот. Микробиом, связь стресса и живота, " +
    "как устроено пищеварение, омега-3, витамин D3 и клетчатка. И упражнения для мышц живота и тазового дна.",
  nutrition: "Никаких диет, таблиц калорий и списков запрещённых продуктов: женская физиология требует другого " +
    "подхода. Анализы и как их читать, здоровая тарелка, сколько раз в день есть, завтрак, обед и ужин " +
    "по-женски, средиземноморское питание и железо.",
  // «Мужские потребности в отношениях» (старт 28.11.2026), текст владельца 24.11, темы 28.11.
  // Строки с «• » выводятся списком (aboutHtml), остальные абзацами. Пункты «• » - темы по дням:
  // номер пункта = номер дня (scPlan), шторка гостьи рисует их строками 01-08, пока спринт не залит.
  "men-needs": "Что на самом деле нужно мужчине рядом с тобой и как закрывать его потребности легко и «вкусно».\n" +
    "• Сытый, но всё равно голодный\n" +
    "• За что мужчину хвалить нельзя\n" +
    "• Мужчины не с Марса! Мифы, которые вредят отношениям\n" +
    "• Одна фраза, которая убивает его желание зарабатывать\n" +
    "• Что для него самое высшее удовольствие\n" +
    "• Как поддержать, когда у него кризис, и не утащить всё на себе\n" +
    "• Тайный код вашего мужчины: чего хочет именно он\n" +
    "• Как сделать, чтобы он сам хотел вас баловать к праздникам - без намеков и обид",
  // «Искусство получать подарки» (старт 10.12.2026), тексты владельца 07.12: лид и три темы под замок.
  podarki: "Формула щедрости: как включить в мужчине дарителя.\n" +
    "• Как просить, чтобы ему хотелось исполнять\n" +
    "• Как принимать подарки, чтобы он дарил ещё\n" +
    "• Что делать, если он дарит «не то»",
};
// Описание спринта в HTML (24.11.2026): строки через \n; «• » в начале строки = пункт списка,
// подряд идущие пункты собираются в один <ul>, прочие строки - абзацы. Без \n выходит один
// абзац, как было до 24.11 (gut-body, nutrition). Текст экранируется построчно; после в/и/с/к/о/у/а
// неразрывный пробел (glueShortWords), чтобы предлог не висел в конце строки.
function aboutHtml(text) {
  let html = "", items = [];
  const flush = () => { if (items.length) { html += '<ul class="about-list">' + items.join("") + "</ul>"; items = []; } };
  String(text || "").split("\n").forEach((line) => {
    const t = line.trim();
    if (!t) return;
    const m = /^•\s*(.+)$/.exec(t);
    if (m) { items.push("<li>" + escapeHtml(glueShortWords(m[1])) + "</li>"); return; }
    flush();
    html += "<p>" + escapeHtml(glueShortWords(t)) + "</p>";
  });
  flush();
  return html;
}
// То же описание по частям (24.11.2026): lead - строки без «• » одной строкой, topics - пункты.
// Шторка объявленного спринта рисует их как обычный закрытый спринт: описание и строки 01, 02, 03.
function aboutParts(text) {
  const lead = [], topics = [];
  String(text || "").split("\n").forEach((line) => {
    const t = line.trim();
    if (!t) return;
    const m = /^•\s*(.+)$/.exec(t);
    if (m) topics.push(m[1]); else lead.push(t);
  });
  return { lead: lead.join(" "), topics };
}
// План тем идущего спринта (28.11.2026): пункты «• » в SPRINT_ABOUT, номер пункта = номер дня.
// Пока опубликовано меньше дней, чем тем, шторка гостьи рисует строки по плану: опубликованный
// день со своим названием из базы, будущий - темой из списка, все с замком. Залит целиком
// (дней не меньше, чем тем) -> null, обычная шторка с «и ещё N дней». Без пунктов (gut-body,
// nutrition) и без записи в SPRINT_ABOUT -> null, шторка прежняя.
function scPlan(s) {
  const topics = aboutParts((s && SPRINT_ABOUT[s.cover_slug]) || "").topics;
  return topics.length > ((s && s.days_total) || 0) ? topics : null;
}
// Спринт объявлен, но дней ещё нет: старт из starts_at (23.11.2026). Плашка «старт 28 ноября»
// на постере и та же строка в шторке. Уходит сама с первым опубликованным днём: тогда
// days_total > 0, а «идёт сейчас» get-public переносит на свежайший спринт.
function scStartLabel(s) {
  if (!s || !s.starts_at || s.days_total > 0 || (s.free_days || []).length) return "";
  const d = scDateRu(s.starts_at);
  return d ? "старт " + d : "";
}
// Вводные выпуски к спринту (08.12.2026): текст закрепа Ирены слово в слово, ссылки на посты
// канала заменены ссылками на те же дни сайта (659 heroine 2, 674 heroine 10, 692 men-needs 1,
// 694 men-needs 2, 642 relationships 21). Экран спринта без дней, под SPRINT_ABOUT; уходит вместе
// с ним, когда выйдет день 1.
const SPRINT_INTRO = {
  podarki: {
    title: "🎧 ВВОДНЫЕ ВЫПУСКИ К МАРАФОНУ «ИСКУССТВО ПОЛУЧАТЬ ПОДАРКИ»",
    lead: [
      "Новогодний марафон стартует 10 декабря 🎁 До старта послушайте несколько выпусков из прошлых тем. " +
        "С ними вы поймёте, почему одним женщинам мужчина хочет дарить, а другим нет ✨",
      "Слушайте по порядку, можно по 1-2 в день 👇",
    ],
    items: [
      { n: "1️⃣", path: "day/heroine/2", title: "Чем больше даю, тем меньше ценит",
        sub: "Почему мужчина больше ценит ту, в которую вкладывается сам" },
      { n: "2️⃣", path: "day/heroine/10", title: "Наша роль: Девочка",
        sub: "Почему мужчине хочется стараться для той, кто умеет радоваться и принимать" },
      { n: "3️⃣", path: "day/men-needs/1", title: "Сытый, но голодный",
        sub: "Что на самом деле нужно мужчине, чтобы он хотел делать для нас больше" },
      { n: "4️⃣", path: "day/men-needs/2", title: "За что нельзя хвалить мужчину",
        sub: "Как хвалить его, чтобы похвала попадала прямо в цель 🎯 Это тоже важно, чтобы для вас хотели делать БОЛЬШЕ и лучше" },
      { n: "5️⃣", path: "day/relationships/21", title: "Как говорить о своих желаниях",
        sub: "Как сказать ему, чего вы хотите, без намёков и обид" },
    ],
    outro: [
      "Успеваете только один?\nНачните с первого 💛",
      "Все остальные темы открыты для вас на всё время подписки, к ним можно вернуться в любой момент 🤍",
    ],
  },
};
function introHtml(x) {
  const p = (t) => "<p>" + t.split("\n").map((l) => escapeHtml(glueShortWords(l))).join("<br>") + "</p>";
  return '<div class="sprint-intro"><div class="sprint-intro-title">' + escapeHtml(x.title) + "</div>" +
    x.lead.map(p).join("") +
    '<ol class="sprint-intro-list">' + x.items.map((it) =>
      '<li><span class="sprint-intro-n">' + escapeHtml(it.n) + "</span><div>" +
      '<a href="' + DAY_LINK_PREFIX + it.path + '">' + escapeHtml(glueShortWords(it.title)) + "</a>" +
      "<em>" + escapeHtml(glueShortWords(it.sub)) + "</em></div></li>").join("") + "</ol>" +
    x.outro.map(p).join("") + "</div>";
}

// 20.10.2026: демо «Ягодиц» снято, шторка ягодиц зовёт в бесплатный сон, как остальные.
const SPRINT_DEMO = {};

// Винительный падеж названия для фразы "послушать бесплатно «Архитектуру сна»".
// Правило узкое и намеренно тупое: склоняем только первое слово на -а/-я. Остальные
// названия («Омоложение изнутри», «Основы питания», «Биохакинг ягодиц») в винительном
// совпадают с именительным, и трогать их не надо.
function accusative(title) {
  const t = String(title || "");
  const sp = t.indexOf(" ");
  const first = sp < 0 ? t : t.slice(0, sp);
  const rest = sp < 0 ? "" : t.slice(sp);
  if (/а$/.test(first)) return first.slice(0, -1) + "у" + rest;
  if (/я$/.test(first)) return first.slice(0, -1) + "ю" + rest;
  return t;
}

// "11 €". Цена ТОЛЬКО из ответа сервера: своей константы у фронта нет.
function scPrice(p) {
  if (!p || p.amount == null) return "";
  const sign = CUR_SIGN[p.currency] || p.currency || "";
  return sign ? (p.amount + " " + sign) : String(p.amount);
}
// Дата в КИЕВСКОЙ зоне: старт спринта и момент подорожания задаются киевским временем,
// и без явной зоны "30 сентября 00:00" у части женщин печаталось бы 29-м.
function scDateRu(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "Europe/Kyiv" });
}

// ПЛАШКА ПОДОРОЖАНИЯ (24.11.2026). Один текст на витрину, кассу и шторку. Дата ТОЛЬКО из
// price_notice сервера (PRICE_CHANGE_AT в _shared/plans.ts), руками в код не пишется. Сервер перестаёт
// присылать плашку в момент смены; страница, открытая до него, гасит её сама по change_at.
// Текст один для всех поясов, без сумм и без обещания закрепить цену (решение владельца 24.11.2026):
// у Tribute не подтверждено, что сумма продления остаётся прежней.
function priceNoticeText(n) {
  if (!n || !n.first_day) return "";
  const at = Date.parse(n.change_at);
  if (Number.isFinite(at) && Date.now() >= at) return "";
  const day = scDateRu(n.first_day);
  if (!day) return "";
  // Обещание правдиво: WayForPay, Lava и Tribute держат сумму оформления при продлении.
  const cur = n.current && n.current.currency === "EUR" && n.current.amount ? n.current.amount + " €" : "";
  return "С " + day + " подорожание" + (cur ? ". Оформи сейчас, и\u00a0" + cur + " останутся за тобой" : "");
}

// СМЕНА ЦЕНЫ В ОТКРЫТОЙ СТРАНИЦЕ (25.11.2026). publicData.price приходит при загрузке, и в странице,
// открытой до PRICE_CHANGE_AT, она осталась бы старой после смены. priceRoll() в момент change_at
// делает с publicData ровно то, что сервер отдаст после смены: price = price_notice.next, плашки нет.
// Все места с ценой читают её через priceLive(), а таймер priceRollTimer перерисовывает видимое:
// витрину, кассу, открытую шторку, экран курса и финал бесплатного дня. Сумму к оплате всё равно
// назначает сервер, здесь только тексты.
function priceRoll() {
  const n = publicData && publicData.price_notice;
  const at = n ? Date.parse(n.change_at) : NaN;
  if (!Number.isFinite(at) || Date.now() < at || !n.next) return false;
  publicData.price = n.next;
  publicData.price_notice = null;
  return true;
}
function priceLive() {
  priceRoll();
  if (keptPriceOv) return scPrice(keptPriceOv);
  return scPrice(publicData && publicData.price);
}

// ЕЁ ПРЕЖНЯЯ ЦЕНА (01.12.2026, сервер _shared/kept-price.ts). Ставится, когда сервер сказал, что для неё
// сохраняется прежняя сумма: из web-subscription (kept_price) или из ответа кассы price_changed. Тогда все
// места с ценой (priceLive) и плашка кассы показывают её сумму, а не текущую. Сумму к оплате всё равно
// назначает сервер: клиент шлёт shown_amount, и при расхождении заказ не создаётся.
var keptPriceOv = null;   // var, не let: priceLive может позвать её раньше этой строки
function setKeptPrice(p) {
  if (!p && offerState) p = offerState.price;   // обещанная цена из письма (?offer=) держится и после web-subscription
  keptPriceOv = p && p.amount != null && Number(p.amount) > 0 ? { amount: Number(p.amount), currency: p.currency || "EUR" } : null;
}
// Сумма, которую женщина видит на кассе прямо сейчас (для сверки на сервере). Нет цены - не шлём.
function shownAmount() {
  priceRoll();
  const p = keptPriceOv || (publicData && publicData.price);
  return p && p.amount != null ? Number(p.amount) : undefined;
}
// Касса ответила price_changed: перерисовать цену и попросить нажать ещё раз. true = обработано.
function onPriceChanged(data) {
  if (!data || data.error !== "price_changed" || !data.price) return false;
  if (data.kept) setKeptPrice(data.price);
  else { offerState = null; setKeptPrice(null); if (publicData) publicData.price = data.price; }
  checkoutFillPrice();
  // Прежняя цена (17.12.2026): остаёмся на шаге почты, над «Перейти к оплате» встаёт «Твоя цена сохраняется: 11 € /мес»
  // (coStepFill), следующее нажатие создаёт заказ. Цена выросла - назад к кнопкам, где новая сумма.
  if (!data.kept) coStepBack();
  if (data.kept && coLocked()) showFormError("Твоя цена сохраняется: " + scPrice(data.price) + " в месяц. Нажми кнопку оплаты ещё раз.");
  if (!data.kept) showFormError("Цена обновилась: " + scPrice(data.price) + " в месяц. Нажми «Оплатить» ещё раз.");
  track("pay_error", data.kept ? "price_kept" : "price_changed");
  return true;
}
let priceRollTimer = 0;
function priceRollSchedule() {
  clearTimeout(priceRollTimer);
  const n = publicData && publicData.price_notice;
  const at = n ? Date.parse(n.change_at) : NaN;
  if (!Number.isFinite(at)) return;
  const wait = at - Date.now();
  if (wait > 864e5) return;   // дальше суток не ставим: столько страницу не держат, при новой загрузке поставится снова
  priceRollTimer = setTimeout(priceRollRepaint, Math.max(0, wait) + 500);
}
function priceRollRepaint() {
  if (!priceRoll()) return;
  try { if (scShown === publicData) renderShowcase(publicData); } catch (e) {}
  try { checkoutFillPrice(); } catch (e) {}
  try { lockSheetFillPrice(); } catch (e) {}
  try { if (document.querySelector("#view-urok .urok-buy-slot .urok-buy")) fillUrokBuy(); } catch (e) {}
  try {
    const box = document.getElementById("day-buy");
    if (box && !box.hidden && box.innerHTML) box.innerHTML = dayBuyHtml(freeDayPlace(currentDayId));
  } catch (e) {}
}
// Фоновая вкладка: таймеры там тормозят, поэтому проверяем ещё и при возврате на страницу.
document.addEventListener("visibilitychange", () => { if (!document.hidden) priceRollRepaint(); });

async function loadPublic(action, extra) {
  const body = Object.assign({ action }, extra || {});
  // Чтение, идемпотентно -> автоповтор разрешён. Авторизации у витрины нет вовсе.
  return await sbFetch(GET_PUBLIC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, { retry: true });
}

// ===== СНИМОК ВИТРИНЫ (01.10.2026) =====
// Витрина рисуется СРАЗУ из снимка, а живой ответ get-public приезжает в фоне и тихо
// перерисовывает её. Раньше всё ниже Подружки ждало один запрос: p50 1.7 с, а при
// сбое через 27 с женщину выбрасывало на экран старта (замер 30.09, HANDOVER).
//
// Снимков два, берётся более свежий:
//   - вшитый в index.html (#sc-snapshot), собирается tools/showcase/bake_snapshot.py
//     в biohack; он нужен на первый заход, когда своего ещё нет;
//   - последний живой ответ в localStorage.
//
// ЦЕНЫ В СНИМКЕ НЕТ И БЫТЬ НЕ ДОЛЖНО: касса только серверная. Из снимка цена и плашка
// подорожания вырезаются, пока нет живого ответа, витрина пишет «Оформить подписку».
// Бесплатный день тоже открывается только через get-public: id дня из снимка сам по
// себе ничего не открывает, гейт is_free на сервере.
const SC_STORE_KEY = "irenabio_sc_library";
let publicLibPromise = null;

function scValid(d) { return !!(d && d.ok && Array.isArray(d.sprints) && d.sprints.length > 0); }
function scStripPrice(d) { const c = Object.assign({}, d); delete c.price; delete c.price_notice; delete c.price_rub; return c; }

function readShowcaseSnapshot() {
  let baked = null, stored = null;
  try { const el = document.getElementById("sc-snapshot"); if (el) baked = JSON.parse(el.textContent); } catch (e) {}
  try { stored = JSON.parse(localStorage.getItem(SC_STORE_KEY) || "null"); } catch (e) {}
  const b = baked && scValid(baked.data) ? baked : null;
  const s = stored && scValid(stored.data) ? stored : null;
  const pick = b && s ? ((s.at || 0) > (b.at || 0) ? s : b) : (s || b);
  return pick ? scStripPrice(pick.data) : null;
}

// Один запрос библиотеки на всех: витрина, урок и день иначе слали бы по своему.
function loadPublicLibrary() {
  if (publicData) return Promise.resolve(publicData);
  if (!publicLibPromise) {
    publicLibPromise = loadPublic("library").then((r) => {
      const d = r.data || {};
      if (r.state === "ok" && scValid(d)) {
        publicData = d;
        priceRollSchedule();
        lockSheetFillPrice();
        try { localStorage.setItem(SC_STORE_KEY, JSON.stringify({ at: Date.now(), data: scStripPrice(d) })); } catch (e) {}
      }
      return publicData;
    }).finally(() => { publicLibPromise = null; });
  }
  return publicLibPromise;
}

// Шторка, открытая до живого get-public (?goal= сразу при загрузке, витрина из снимка без
// цены), рисуется с «Оформить подписку». Цена приехала: дописываем её в кнопки открытой
// шторки теми же словами, что в openLockSheet (26.10.2026).
function lockSheetFillPrice() {
  const price = priceLive();
  if (!price) return;
  document.querySelectorAll("#lock-panel [data-price-cta]").forEach((b) => {
    b.textContent = (b.getAttribute("data-price-cta") === "one" ? "Открыть за " : "Открыть всё за ") + price + " в месяц";
  });
  // Подпись Подружки с ценой и строка подорожания (после смены её нет): 25.11.2026.
  document.querySelectorAll("#lock-panel [data-price-note]").forEach((el) => {
    el.textContent = "в подписке за " + price + " в месяц · отмена в любой момент";
  });
  if (!priceNoticeText(publicData && publicData.price_notice)) document.querySelectorAll("#lock-panel .price-notice").forEach((el) => el.remove());
}

// Полоска с ценой живёт только вместе с витриной.
function scChrome(on) {
  const bar = document.getElementById("sc-bottom");
  if (bar) bar.hidden = !on;
  document.body.classList.toggle("sc-open", !!on);
  // Высота полоски с ценой уезжает в CSS: над ней встаёт мини-плеер, и под обе
  // панели берётся нижний отступ страницы. Меряем, а не задаём числом: в полоске
  // две строки текста, и на узком экране она выше, чем на широком.
  if (on && bar) {
    const h = Math.round(bar.getBoundingClientRect().height) || 76;
    document.documentElement.style.setProperty("--sc-bar-h", h + "px");
  }
}

async function showShowcase() {
  track("sc_view", "", true);
  hidePayFlowExtra();
  if (siteHeader) siteHeader.hidden = true;   // у витрины своя шапка в герое
  if (siteFooter) siteFooter.hidden = true;
  els.viewHome.hidden = true;
  els.viewCheckout.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
  els.viewPassword.hidden = true;
  els.viewAccess.hidden = true;
  // Экран дня прячем ЗДЕСЬ, а не только в backToHome. Стрелка приложения идёт через
  // hideContentViews и день убирает, а «назад» браузером приходит прямо сюда, мимо неё:
  // до 22.09.2026 день оставался видимым и дорисовывался ПОД витриной во всю длину.
  // На экране это не бросалось в глаза, потому что витрина выше окна, но стоило
  // докрутить до низа - и под «Поддержкой» начинался второй экран.
  const vday = document.getElementById("view-day"); if (vday) vday.hidden = true;
  hideEntryViews();
  const v = document.getElementById("view-showcase");
  if (v) v.hidden = false;
  scMarkShowcase();
  a2hsShow("sc");
  window.scrollTo(0, 0);

  if (publicData) { renderShowcase(publicData); return; }
  // Снимок рисуется сразу, без сети. Живой ответ ниже его заменит.
  const snap = readShowcaseSnapshot();
  if (snap) renderShowcase(snap);
  const data = await loadPublicLibrary();
  // Пока ждали, она могла уйти в день, урок или кассу. Рисовать витрину под ними
  // нельзя: renderShowcase включает полоску с ценой. Данные уже в publicData,
  // следующий showShowcase возьмёт их оттуда.
  const stillHere = v && !v.hidden;
  if (data) { if (stillHere) renderShowcase(data); return; }
  // Живого ответа нет, но снимок на экране: витрина остаётся как есть, без цены.
  // Экран старта только если показать нечего вовсе.
  if (snap) return;
  if (!stillHere) return;
  // Витрина не загрузилась. Экран связи здесь НЕ показываем: он говорит "не смогли
  // проверить ваш доступ", а про доступ гостьи мы ничего и не утверждали. Падаем на
  // СТАРТ - там обе двери, "Войти" и "Оформить подписку", и ничего не обещано.
  if (v) v.hidden = true;
  scChrome(false);
  showStart();
}

// ===== ЛЕНИВЫЕ ПОСТЕРЫ (01.10.2026) =====
// Полка программ ниже первого экрана, а восемь постеров грузились сразу, вместе с
// героем. Теперь адрес лежит в data-bg и ставится в background-image, когда постер
// подъехал к экрану ближе 250 px. Без IntersectionObserver (очень старый браузер) -
// сразу все, как раньше.
let posterObserver = null;
let scShelfHtml = "";
// Что сейчас нарисовано на витрине: живой ответ или снимок. Нажатия на витрине ищут
// программу ЗДЕСЬ, а не только в publicData: пока на экране снимок, publicData ещё null,
// и постер молча не открывался (найдено 01.10.2026). Цена по-прежнему только из publicData.
let scShown = null;
// Снимок как последний запасной источник (25.11.2026): по прямой ссылке ?free= витрина не рисуется,
// scShown пуст, а метке дня (freeDayTag) и призыву «Дальше день 2» состав нужен сразу.
let scSnapCache;
function scSprints() {
  let d = publicData || scShown;
  if (!d) { if (scSnapCache === undefined) scSnapCache = readShowcaseSnapshot(); d = scSnapCache; }
  return (d && d.sprints) || [];
}
function showPosterBg(el) {
  const u = el.getAttribute("data-bg");
  el.removeAttribute("data-bg");
  if (u) el.style.backgroundImage = "url('" + u + "')";
}
function lazyPosters(root) {
  const list = root.querySelectorAll("[data-bg]");
  if (!("IntersectionObserver" in window)) { list.forEach(showPosterBg); return; }
  if (!posterObserver) {
    posterObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        posterObserver.unobserve(e.target);
        showPosterBg(e.target);
      }
    }, { rootMargin: "250px 0px" });
  }
  list.forEach((el) => posterObserver.observe(el));
  fitPosters(root);
}

// ПЛАШКА НЕ ЗАКРЫВАЕТ НАЗВАНИЕ (23.11.2026). Высота плитки задана пропорцией 4:3, а название
// прижато к низу, поэтому длинное название на узком экране заезжало под плашку («идёт сейчас»
// на «Главная» при 360 px), а длинная плашка упиралась в замок. Подгонка ПО ЗАМЕРУ, ступенями:
// сначала плашка ужимается до зазора 6 px с замком (pb1-pb3), потом шрифт названия, пока оно
// не начнётся на 4 px ниже строки с плашкой и замком и не влезет по ширине (pf1-pf4).
// Где и так влезает (390 px и шире), классов нет и вид прежний. Скрытая полка (высота 0)
// пропускается, её подгонит следующий показ, ресайз или догрузка шрифтов.
const POSTER_BADGE_STEPS = ["pb1", "pb2", "pb3"];
const POSTER_TITLE_STEPS = ["pf1", "pf2", "pf3", "pf4"];
function fitPosters(root) {
  (root || document).querySelectorAll(".poster").forEach((p) => {
    p.classList.remove(...POSTER_BADGE_STEPS, ...POSTER_TITLE_STEPS);
    const info = p.querySelector(".poster-info");
    if (!info || !p.offsetHeight) return;
    const badge = p.querySelector(".poster-badge");
    const lock = p.querySelector(".poster-lock");
    if (badge && lock) {
      for (const c of POSTER_BADGE_STEPS) {
        if (badge.getBoundingClientRect().right <= lock.getBoundingClientRect().left - 6) break;
        p.classList.add(c);
      }
    }
    const top = [badge, lock].filter(Boolean);
    const title = info.querySelector("b");
    const fits = () => (!top.length ||
        info.getBoundingClientRect().top >= Math.max(...top.map((e) => e.getBoundingClientRect().bottom)) + 4) &&
      (!title || title.scrollWidth <= info.clientWidth + 1);
    for (const c of POSTER_TITLE_STEPS) {
      if (fits()) break;
      p.classList.add(c);
    }
  });
  // Одна полка = один кегль названий: ступень самой тесной плитки получают все её соседи,
  // иначе на 320 px рядом стояли бы 17 и 12 px. Плашка ужимается у каждой плитки своя.
  const groups = new Map();
  (root || document).querySelectorAll(".poster").forEach((p) => {
    const lvl = POSTER_TITLE_STEPS.filter((c) => p.classList.contains(c)).length;
    const g = groups.get(p.parentElement) || { lvl: 0, list: [] };
    g.lvl = Math.max(g.lvl, lvl); g.list.push(p); groups.set(p.parentElement, g);
  });
  groups.forEach((g) => g.list.forEach((p) => p.classList.add(...POSTER_TITLE_STEPS.slice(0, g.lvl))));
}
let fitPostersTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(fitPostersTimer);
  fitPostersTimer = setTimeout(() => fitPosters(document), 150);
});
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitPosters(document));

function renderShowcase(d) {
  scShown = d;
  const price = d === publicData ? priceLive() : scPrice(d.price);

  // ===== ГЕРОЙ: спринт, в котором есть бесплатные дни =====
  const freeSprint = d.sprints.find((s) => (s.free_days || []).length > 0) || d.sprints[0];
  const freeDay = (freeSprint.free_days || [])[0] || null;
  paintCover(document.getElementById("sc-hero"), freeSprint.cover_slug, "wide", COVER_SHADE_HOME);
  const kick = document.getElementById("sc-kick");
  const headline = document.getElementById("sc-headline");
  if (freeDay) {
    kick.textContent = ((freeSprint.title || "") + " · ДЕНЬ " + freeDay.day_number).toUpperCase();
    setHeadline(headline, dayShortTitle(freeDay.title || ""));
  } else {
    kick.textContent = (freeSprint.title || "").toUpperCase();
    setHeadline(headline, glueShortWords(freeSprint.title || ""));
  }
  const play = document.getElementById("sc-play");
  play.hidden = !freeDay;
  play.onclick = freeDay ? () => openFreeDay(freeDay.id) : null;

  const freeN = (freeSprint.free_days || []).length;
  const totalN = freeSprint.days_total || 0;
  document.getElementById("sc-bar").style.width = totalN > 0 ? Math.round((freeN / totalN) * 100) + "%" : "0";
  document.getElementById("sc-count").textContent = totalN > 0 ? (freeN + " из " + totalN + " открыты") : "";
  // Подпись героя из того же числа, что метка и счётчик: руками её больше не пишем.
  const lead = document.getElementById("sc-lead");
  lead.hidden = freeN === 0;
  lead.textContent = freeLeadText(freeN);
  document.getElementById("sc-alldays").onclick = () => openLockSheet("sprint", freeSprint);

  // ===== ИНСТРУМЕНТЫ =====
  const toolsEl = document.getElementById("sc-tools");
  toolsEl.innerHTML = SC_TOOLS.map((t) => {
    const chip = t.key === "library"
      ? '<span class="sc-chip sc-chip-lock">' + escapeHtml(plurPrograms(d.sprints.length)) + "</span>"
      : t.chip ? '<span class="sc-chip sc-chip-try">' + escapeHtml(t.chip) + "</span>" : "";
    return '<div class="t5" data-tool="' + t.key + '" role="button">' +
      '<img class="t5ic" src="icons/' + t.icon + ".png?v=" + (t.iconV || 1) + '" alt="" width="32" height="32">' +
      chip +
      '<div class="t5n">' + escapeHtml(t.name) + "</div>" +
      '<div class="t5s">' + escapeHtml(t.sub) + "</div></div>";
  }).join("");

  // ===== ПОЛКА ПРОГРАММ =====
  // Та же разметка, что уже на экране (снимок совпал с живым ответом), - не трогаем:
  // пересобранные постеры на кадр остались бы без картинки, и полка мигнула бы.
  const shelfHtml = d.sprints.map(scPosterHtml).join("");
  if (shelfHtml !== scShelfHtml) {
    scShelfHtml = shelfHtml;
    const shelfEl = document.getElementById("sc-shelf");
    shelfEl.innerHTML = shelfHtml;
    lazyPosters(shelfEl);
  }

  // ===== ПРОДАЮЩАЯ КАРТОЧКА И ПОЛОСКА =====
  document.getElementById("sc-buy-title").textContent = price ? ("Всё приложение за " + price + " в месяц") : "Оформить подписку";
  document.getElementById("sc-bottom-price").textContent = price ? (price + " в месяц") : "Подписка";
  scChrome(true);

  // ===== ПЛАШКА ПОДОРОЖАНИЯ =====
  // Сервер присылает её ТОЛЬКО когда обещание правда для обеих касс. Фронт ничего
  // не решает и никаких дат не считает: печатает то, что дали.
  let notice = document.getElementById("sc-notice");
  if (!notice) {
    notice = document.createElement("p");
    notice.id = "sc-notice";
    notice.className = "sc-notice";
    const tools = document.querySelector("#view-showcase .home-tools-h") || document.getElementById("sc-shelf");
    tools.parentNode.insertBefore(notice, tools);
  }
  const nt = priceNoticeText(d.price_notice);
  notice.textContent = nt;
  notice.hidden = !nt;
}

function plurEntries(n) {
  const a = Math.abs(n) % 100, b = a % 10;
  const w = (a > 10 && a < 20) || b === 0 || b > 4 ? "записей" : b === 1 ? "запись" : "записи";
  return n + " " + w;
}

function plurPrograms(n) {
  const a = Math.abs(n) % 100, b = a % 10;
  const w = (a > 10 && a < 20) || b === 0 || b > 4 ? "программ" : b === 1 ? "программа" : "программы";
  return n + " " + w;
}

// Сколько дней В ПРОГРАММЕ, а не сколько залито. Залитых может быть один, и «1 день»
// у 31-дневного спринта обманывал бы в меньшую сторону.
// НОЛЬ значит «число неизвестно» - так у идущего прямо сейчас спринта, где плана ещё
// нет. Тогда число не печатаем вовсе: выдуманное хуже отсутствующего.
function scDaysTotal(s) {
  return s.estimated_days || (s.days_total > 1 ? s.days_total : 0);
}

// «Скоро» (решение владельца 23.09.2026): программа залита не целиком, и это не идущий сейчас
// спринт. План известен (estimated_days), а опубликовано меньше: витрина не продаёт то, чего
// ещё нет в приложении. Дольём все дни - days_total догонит план, и метка сама станет
// «в подписке». Бесплатную программу правило не трогает, идущую сейчас (is_new) тоже.
// Только витрина: у подписчицы библиотека прежняя.
function scIncomplete(s) {
  return !(s.free_days || []).length && !s.is_new &&
    s.estimated_days > 0 && s.days_total < s.estimated_days;
}
// Программа, которой ещё нет: черновик (s.soon от get-public) или вовсе без дней.
// По нажатию та же шторка «Скоро откроется», что у недолитых.
function scNotYet(s) {
  return !!s.soon || (!(s.free_days || []).length && !(s.days_total > 0));
}

// Постер программы. Обложка НЕ гасится: закрытость несут метка и замок.
function scPosterHtml(s) {
  const free = (s.free_days || []).length;
  const cover = coverUrl(s.cover_slug, "poster");
  const startsMs = s.starts_at ? Date.parse(s.starts_at) : NaN;
  const soon = !free && s.days_total === 0 && Number.isFinite(startsMs);
  // Метка на постере - бесплатные дни (решение 30.09). «В подписке», «скоро» и дата
  // старта сняты: закрытость несёт замок. Исключение 03.10: у идущего сейчас спринта
  // (is_new от get-public) метка «сейчас», замок при этом остаётся.
  const start = scStartLabel(s);
  const badge = free
    ? '<span class="poster-badge poster-badge-free">' + escapeHtml(plurDays(free)) + " бесплатно</span>"
    : s.is_new ? '<span class="poster-badge poster-badge-new">идёт сейчас</span>'
    : start ? '<span class="poster-badge poster-badge-new">' + escapeHtml(start) + "</span>" : "";
  const lock = free ? "" : '<span class="poster-lock"><i class="ti ti-lock"></i></span>';
  // У программы, которой ещё нет, строки под названием нет вовсе: «скоро» сказано в
  // шторке, а двухстрочное название с подписью залезало на картинку (30.09).
  const meta = scNotYet(s) ? "" : scDaysTotal(s) > 0 ? plurDays(scDaysTotal(s)) : (soon ? "скоро" : (s.is_new ? "идёт сейчас" : ""));
  return '<div class="poster' + (cover ? "" : " poster-blank") + '" data-sprint="' + escapeHtml(s.id) + '" role="button"' +
      (cover ? ' data-bg="' + cover + '"' : "") + ">" +
    badge + lock +
    '<div class="poster-info"><b>' + escapeHtml(glueShortWords(s.title || "")) + "</b>" + (meta ? "<span>" + escapeHtml(meta) + "</span>" : "") + "</div></div>";
}

// ===================== ШТОРКА ЗАМКА =====================
// Одна шторка на три случая. Кнопка ведёт СРАЗУ в чекаут: женщина уже нажала дважды.
// Метка шторки для счётчика: инструмент по ключу, программа как sp:<cover_slug> (латиница,
// кириллицу маяк вырезает), без обложки sp:<id>. Её же несёт sheet_buy (кнопка покупки в шторке).
let lockSheetTag = "";
function sheetTag(kind, payload) {
  if (kind === "tool") return payload.key;
  if (kind === "podruzhka" || kind === "course" || kind === "handbook") return kind;
  return "sp:" + ((payload && (payload.cover_slug || payload.id)) || "x");
}
// Бесплатный день для счётчика: <cover_slug программы>:<номер дня>, не нашли - id дня.
function freeDayTag(dayId) {
  for (const s of scSprints()) {
    const f = (s.free_days || []).find((x) => x.id === dayId);
    if (f) return (s.cover_slug || "x") + ":" + f.day_number;
  }
  return String(dayId || "");
}
function openLockSheet(kind, payload) {
  lockSheetTag = sheetTag(kind, payload);
  track("sheet", lockSheetTag);
  const panel = document.getElementById("lock-panel");
  const price = priceLive();
  // Цены может ещё не быть: витрина рисуется из снимка без цены, и шторку можно открыть
  // раньше живого get-public. Тогда тексты без числа, а не «Открыть за в месяц» (01.10.2026).
  const buyAll = price ? "Открыть всё за " + price + " в месяц" : "Оформить подписку";
  const buyOne = price ? "Открыть за " + price + " в месяц" : "Оформить подписку";
  const podNote = price ? "в подписке за " + price + " в месяц · отмена в любой момент" : "в подписке · отмена в любой момент";
  const n = publicData && publicData.price_notice;
  const nt = priceNoticeText(n);
  const hurry = nt ? '<div class="price-notice">' + escapeHtml(nt) + "</div>" : "";

  if (kind === "podruzhka") {
    panel.innerHTML =
      '<div class="lock-body" style="margin-top:0;padding-top:18px">' +
        '<div class="lock-head"><img src="icons/podruzhka-card.png?v=1" alt="" width="52" height="52">' +
          "<div><b>ИИ-подружка</b><span>ответит про добавки, анализы и цикл</span></div></div>" +
        '<div class="lock-chat">' +
          '<div class="lock-bub me">Пью железо второй месяц, а ферритин всё равно 18. Что не так?</div>' +
          '<div class="lock-bub her">Чаще всего дело в форме и в режиме. Сульфат усваивается хуже, бисглицинат заметно лучше.</div>' +
          '<div class="lock-bub her">И ежедневный приём мешает усвоению: через день выходит больше, чем каждый день.</div>' +
        "</div>" +
        '<div class="lock-list">' +
          "<div><i>•</i><span>Это не обычный ChatGPT, а наша собственная разработка, лучшая среди ИИ: она опирается на современные исследования в сфере здоровья и биохакинга</span></div>" +
          "<div><i>•</i><span>Присылаешь фото анализов, она разбирает по функциональным нормам</span></div>" +
          "<div><i>•</i><span>Помнит твои добавки, цикл и прошлые вопросы</span></div>" +
        "</div>" +
        hurry + '<button type="button" class="btn btn-primary lock-cta" data-lock-buy>Открыть Подружку</button>' +
        '<div class="lock-note"' + (price ? " data-price-note" : "") + ">" + escapeHtml(podNote) + "</div>" +
      "</div>";
  } else if (kind === "course") {
    // Закрытый урок или сезон курса «Игра в долгую» (экран #urok). Касса вернёт на курс.
    const D = window.DOLGAYA;
    const lessons = gkLessonsCount(D);
    panel.innerHTML =
      '<div class="lock-body" style="margin-top:0;padding-top:18px">' +
        '<div class="lock-head"><img src="icons/dolgaya-card.png?v=1" alt="" width="52" height="52">' +
          "<div><b>Игра в долгую</b><span>курс об отношениях" + (D ? " · " + D.seasons.length + " сезонов" : "") + "</span></div></div>" +
        '<div class="lock-lead">Этот урок открыт по подписке' + (lessons ? ": весь курс, " + lessons + " уроков, методички и задания." : ".") + "</div>" +
        hurry + '<button type="button" class="btn btn-primary lock-cta" data-lock-buy-urok data-price-cta="all">' + escapeHtml(buyAll) + "</button>" +
        '<div class="lock-note">отмена в любой момент</div>' +
      "</div>";
  } else if (kind === "handbook") {
    // Справочники для гостьи (05.10): четыре раздела, у каждого число записей и три строки
    // под замком. Строки - guest раздела HANDBOOK (07.10), без него первые три записи.
    panel.innerHTML =
      '<div class="lock-body" style="margin-top:0;padding-top:18px">' +
        '<div class="lock-head"><img src="icons/handbook.png?v=2" alt="" width="52" height="52">' +
          "<div><b>Справочники</b><span>добавки, анализы, железо, рецепты</span></div></div>" +
        '<div class="lock-lead">Всё, что Ирена рассказывала про добавки, анализы и питание, собрано по темам: ' +
          "каждая запись ведёт в нужный выпуск, шпаргалку или книгу рецептов.</div>" +
        HANDBOOK.map((sec) =>
          '<div class="lock-kick">' + escapeHtml(sec.title) + " · " + escapeHtml(plurEntries(sec.items.length)) + "</div>" +
          handbookGuestRows(sec).map((t) =>
            '<div class="lock-day rest"><i class="ti ti-lock"></i><span>' + escapeHtml(t) + "</span></div>").join("")
        ).join("") +
        hurry + '<button type="button" class="btn btn-primary lock-cta" data-lock-buy data-price-cta="all">' + escapeHtml(buyAll) + "</button>" +
      "</div>";
  } else if (kind === "tool") {
    const t = payload;
    panel.innerHTML =
      '<div class="lock-body" style="margin-top:0;padding-top:18px">' +
        '<div class="lock-title" style="font-size:22px">' + escapeHtml(t.title) + "</div>" +
        (t.lead ? '<div class="lock-lead trc-lead">' + escapeHtml(t.lead) + "</div>" : "") +
        // Карточки программ (04.11.2026, «Тренировки»): открытая ведёт в демо (data-demo),
        // закрытая на кассу (data-lock-buy со своей меткой для счётчика, data-buy-tag).
        (t.cards || []).map((c) => {
          const art = coverUrl(c.cover, "wide");
          const open = !!c.demo;
          return '<button type="button" class="trc' + (open ? "" : " trc-locked") + '"' +
            (open ? ' data-demo="' + escapeHtml(c.demo) + '"' : ' data-lock-buy data-buy-tag="' + escapeHtml(c.buyTag || "") + '"') +
            (art ? ' style="background-image:url(\'' + art + '\')"' : "") + ">" +
            '<span class="trc-body"><span class="trc-kick">Программа тренировок</span>' +
            '<span class="trc-name">' + escapeHtml(c.name) + '</span><span class="trc-sub">' + escapeHtml(c.sub) + "</span></span>" +
            (open ? "" : '<span class="trc-lock"><i class="ti ti-lock"></i></span>') +
            '<span class="sc-chip ' + (open ? "sc-chip-try" : "sc-chip-lock") + '">' + escapeHtml(c.chip) + "</span></button>";
        }).join("") +
        t.items.map((it) => it.locked
          ? '<div class="lock-day rest"><i class="ti ti-lock"></i><span>' + escapeHtml(it.name) +
            (it.desc ? '<small class="lock-day-desc">' + escapeHtml(it.desc) + "</small>" : "") + "</span></div>"
          : it.freeDay
          ? '<div class="lock-day free" data-free-day="' + escapeHtml(it.freeDay) + '"><i class="ti ti-player-play"></i>' +
            "<span>" + escapeHtml(it.name) + "</span><span class=\"sc-chip sc-chip-try\">попробовать</span></div>"
          : '<div class="lock-day free" data-demo="' + escapeHtml(it.demo) + '"><i class="ti ti-player-play"></i>' +
            "<span>" + escapeHtml(it.name) + "</span><span class=\"sc-chip sc-chip-try\">попробовать</span></div>"
        ).join("") +
        hurry + '<button type="button" class="btn btn-primary lock-cta" data-lock-buy data-price-cta="all">' + escapeHtml(buyAll) + "</button>" +
      "</div>";
  } else if ((scIncomplete(payload) || scNotYet(payload)) && !(payload.days_total > 0 && scPlan(payload))) {
    // Идущий спринт с планом тем и хотя бы одним днём уходит в обычную ветку ниже (28.11.2026).
    // Программа ещё не залита целиком: обложка, название и «скоро». Списка дней нет (он был бы
    // из одного дня), кнопки покупки ЭТОЙ программы нет. Кнопка открыть всё остальное остаётся.
    const s = payload;
    // Объявленный спринт без дней (23.11.2026): «старт 28 ноября», темы из SPRINT_ABOUT, если есть.
    const start = scStartLabel(s);
    const about = scIncomplete(s) || start ? SPRINT_ABOUT[s.cover_slug] || "" : "";
    const cover = coverUrl(s.cover_slug, "wide") || coverUrl(s.cover_slug, "poster");
    const parts = aboutParts(about);
    // Объявленный спринт с темами (24.11.2026): устройство обычной закрытой шторки (ветка else ниже) -
    // описание, темы строками 01, 02, 03 с замком, «Открыть за ... в месяц». Без «и ещё N дней»
    // (число дней неизвестно) и без «Сначала послушать бесплатно». С первым днём спринт сюда уже
    // не попадёт: scStartLabel пуст при days_total > 0, и шторка станет обычной со списком дней.
    if (start && parts.topics.length) {
      panel.innerHTML =
        '<div class="lock-cover' + (cover ? "" : " poster-blank") + '" data-cover="' + escapeHtml(s.cover_slug || "") + '"' +
          (cover ? ' style="background-image:url(\'' + cover + '\')"' : "") + '><span class="lock-grab"></span></div>' +
        '<div class="lock-body">' +
          '<div class="lock-kick">' + escapeHtml(start + " · в подписке") + "</div>" +
          '<div class="lock-title">' + escapeHtml(glueShortWords(s.title || "")) + "</div>" +
          (parts.lead ? '<div class="lock-lead">' + escapeHtml(glueShortWords(parts.lead)) + "</div>" : "") +
          '<div class="lock-days">' + parts.topics.map((t, i) =>
            '<div class="lock-day"><i class="n">' + String(i + 1).padStart(2, "0") + "</i>" +
            "<span>" + escapeHtml(glueShortWords(t)) + '</span><i class="ti ti-lock"></i></div>').join("") + "</div>" +
          hurry + '<button type="button" class="btn btn-primary lock-cta" data-lock-buy data-price-cta="one">' + escapeHtml(buyOne) + "</button>" +
        "</div>";
      document.getElementById("lock-sheet").hidden = false;
      return;
    }
    panel.innerHTML =
      '<div class="lock-cover' + (cover ? "" : " poster-blank") + '" data-cover="' + escapeHtml(s.cover_slug || "") + '"' +
        (cover ? ' style="background-image:url(\'' + cover + '\')"' : "") + '><span class="lock-grab"></span></div>' +
      '<div class="lock-body">' +
        '<div class="lock-kick">' + escapeHtml(start ? start + " · в подписке" : about
          ? (scDaysTotal(s) > 0 ? plurDays(scDaysTotal(s)) + " · в подписке" : "в подписке")
          : (scDaysTotal(s) > 0 ? plurDays(scDaysTotal(s)) + " · скоро" : "скоро")) + "</div>" +
        '<div class="lock-title">' + escapeHtml(glueShortWords(s.title || "")) + "</div>" +
        // Недолитая программа с описанием (03.10): о чём она и честная строка про дни.
        // Черновику без описания по-прежнему «Скоро откроется». У объявленного спринта
        // без описания строки нет: дата уже сказана сверху.
        (start
          ? (about ? '<div class="lock-lead">' + aboutHtml(about) + "</div>" : "")
          : about
          ? '<div class="lock-lead">' + aboutHtml(about) + '</div><div class="lock-note lock-note-left">Дни добавляются в приложение постепенно</div>'
          : '<div class="lock-lead">Скоро откроется</div>') +
        hurry + '<button type="button" class="btn btn-primary lock-cta" data-lock-buy data-price-cta="all">' + escapeHtml(buyAll) + "</button>" +
      "</div>";
  } else {
    const s = payload;
    const free = s.free_days || [];
    // План тем (28.11.2026, men-needs): строки 01..N по плану. Опубликованный день берёт название
    // из базы (days_preview, get-public отдаёт первые три), остальные - тему из списка. «и ещё N
    // дней» при плане нет: все дни уже в строках.
    const plan = scPlan(s);
    const known = (s.days_preview || []).concat(free);
    const prev = plan
      ? plan.map((t, i) => known.find((d) => d.day_number === i + 1) || { day_number: i + 1, title: t })
      : free.length > 0 ? free : (s.days_preview || []);
    const rest = plan ? 0 : Math.max(0, scDaysTotal(s) - prev.length);
    const planLead = plan ? aboutParts(SPRINT_ABOUT[s.cover_slug]).lead : "";
    const startsMs = s.starts_at ? Date.parse(s.starts_at) : NaN;
    const kicker = plan ? "идёт сейчас · в подписке"   // спринт может быть длиннее плана (28.11.2026)
      : scDaysTotal(s) > 0
      ? plurDays(scDaysTotal(s)) + " · " + (free.length ? plurDays(free.length) + " бесплатно" : "в подписке")
      : Number.isFinite(startsMs) ? "старт " + scDateRu(s.starts_at)
      : s.days_total > 0 ? "идёт сейчас · в подписке"
      : "скоро";
    const cover = coverUrl(s.cover_slug, "wide") || coverUrl(s.cover_slug, "poster");
    panel.innerHTML =
      '<div class="lock-cover' + (cover ? "" : " poster-blank") + '" data-cover="' + escapeHtml(s.cover_slug || "") + '"' +
        (cover ? ' style="background-image:url(\'' + cover + '\')"' : "") + '><span class="lock-grab"></span></div>' +
      '<div class="lock-body">' +
        '<div class="lock-kick">' + escapeHtml(kicker) + "</div>" +
        '<div class="lock-title">' + escapeHtml(glueShortWords(s.title || "")) + "</div>" +
        '<div class="lock-lead">' + escapeHtml(planLead ? glueShortWords(planLead) : "Один выпуск Ирены в день и одно действие. Проходишь в своём темпе.") + "</div>" +
        (prev.length ? '<div class="lock-days">' + prev.map((p) => {
          const isFree = free.some((f) => f.day_number === p.day_number);
          return '<div class="lock-day' + (isFree ? " free" : "") + '"' + (isFree ? ' data-free-day="' + escapeHtml(p.id) + '"' : "") + ">" +
            '<i class="n">' + String(p.day_number).padStart(2, "0") + "</i>" +
            "<span>" + escapeHtml(plan ? glueShortWords(dayShortTitle(p.title || "")) : dayShortTitle(p.title || "")) + "</span>" +
            (isFree ? '<i class="ti ti-player-play"></i>' : '<i class="ti ti-lock"></i>') + "</div>";
        }).join("") +
        (rest > 0 ? '<div class="lock-day rest"><i class="n">…</i><span>и ещё ' + escapeHtml(plurDays(rest)) + "</span></div>" : "") +
        "</div>" : "") +
        hurry + '<button type="button" class="btn btn-primary lock-cta" data-lock-buy data-price-cta="one">' + escapeHtml(buyOne) + "</button>" +
        (plan ? "" : scAltHtml(s, free)) +   // при плане тем без «Сначала послушать бесплатно», как до дня 1
      "</div>";
  }
  document.getElementById("lock-sheet").hidden = false;
}

// Нижняя ссылка в шторке программы. Есть своё демо - ведём в него; нет - в
// бесплатный спринт. У самой бесплатной программы ссылки нет вовсе: она уже открыта.
function scAltHtml(s, free) {
  if (free.length > 0) return "";
  const own = SPRINT_DEMO[s.cover_slug];
  if (own) return '<span class="lock-alt" data-demo="' + escapeHtml(own.demo) + '">' + escapeHtml(own.text) + "</span>";
  const title = scFreeSprintTitle();
  if (!title) return "";
  return '<span class="lock-alt" data-lock-free>Сначала послушать бесплатно «' + escapeHtml(accusative(title)) + "»</span>";
}

function scFreeSprintTitle() {
  const s = scSprints().find((x) => (x.free_days || []).length > 0);
  return s ? s.title : "";
}

// ===================== БЕСПЛАТНЫЙ ДЕНЬ =====================
// Тот же экран дня, что у подписчицы, но содержимое приезжает из get-public и
// кнопки "пройдено" нет: отмечать прогресс некуда, пока нет аккаунта.
async function openFreeDay(dayId, forceHost, fromHistory) {
  if (!forceHost) track("free_day", freeDayTag(dayId));
  currentDayId = dayId;
  freeDayGuestId = dayId;
  // Кадр в историю: "назад" из дня вернёт на витрину, а не на посторонний адрес.
  // При возврате ПО истории кадр не плодим, иначе "назад" зациклится на дне.
  if (!fromHistory && !forceHost) scPushView("day", dayId);
  const sheet = document.getElementById("lock-sheet"); if (sheet) sheet.hidden = true;
  // Гасим ВСЁ, откуда сюда можно прийти, а не только витрину. Экраны этого приложения
  // не заменяют друг друга, а показываются и прячутся поимённо, и забытый экран не
  // исчезает, а дорисовывается СНИЗУ во всю длину. Так уже было дважды: день оставался
  // под витриной, а с 22.09.2026 из кассы можно вернуться в день, и под ним оставалась
  // касса. hideEntryViews сам прячет витрину и зовёт scChrome(false).
  hideContentViews();
  hidePayFlowExtra();
  els.viewCheckout.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
  els.viewPassword.hidden = true;
  els.viewAccess.hidden = true;
  hideEntryViews();
  document.getElementById("view-day").hidden = false;
  const loading = document.getElementById("day-loading");
  const blocksEl = document.getElementById("day-blocks");
  const doneBtn = document.getElementById("day-done");
  const errEl = document.getElementById("day-error");
  loading.hidden = false; blocksEl.innerHTML = ""; doneBtn.hidden = true; errEl.hidden = true;
  if (!forceHost) window.scrollTo(0, 0);

  const body = { day_id: dayId };
  const seq = ++dayLoadSeq;
  const host = await preferredMediaHost(forceHost);
  if (seq !== dayLoadSeq) return;   // пока решался маршрут, открыли другой день
  if (host) body.force_host = host;
  const r = await withTimeout(loadPublic("day", body), DAY_DEADLINE_MS).catch(() => ({ state: "timeout" }));
  if (seq !== dayLoadSeq) return;   // уже нажали «Повторить» или открыли другой день
  loading.hidden = true;
  if (r.state === "timeout") { showDayTimeout(() => openFreeDay(dayId, forceHost, true)); return; }
  if (r.state === "unreachable") { showConnection(() => openFreeDay(dayId, forceHost)); return; }
  const data = r.data || {};
  if (r.state !== "ok" || !data.ok) {
    errEl.innerHTML = "Не удалось открыть день. Обновите страницу или напишите нам " + supportEmailHtml() + ".";
    errEl.hidden = false; return;
  }
  renderDay(data, { guest: true });
  if (freeLinkEntry) addListenButton();
}

// Прогресс звука бесплатного дня у гостьи (25.11.2026), по образцу od_q демо «Один день»:
// day_q, d = <cover_slug>:<день>:<0|25|50|75|100>. 0 = первый старт («Слушать»), 100 = доиграл.
// Перемотка считается. Каждая отметка раз за загрузку страницы (track once). У подписчицы
// openFreeDay не зовётся, freeDayGuestId пуст, и ничего не пишется.
let freeDayGuestId = null;
function freeDayProgress(audio, started, ended) {
  const cur = player.current();
  if (!freeDayGuestId || !cur || cur.dayId !== freeDayGuestId) return;
  const tag = freeDayTag(freeDayGuestId);
  if (started) { track("day_q", tag + ":0", true); return; }
  if (ended) { track("day_q", tag + ":100", true); return; }
  const dur = audio.duration;
  if (!(dur > 0) || !isFinite(dur)) return;
  const p = audio.currentTime / dur;
  [25, 50, 75].forEach((q) => { if (p >= q / 100) track("day_q", tag + ":" + q, true); });
}

// Звук дня у ПОДПИСЧИЦЫ (01.12.2026): включила (0), 25/50/75, дослушала (100) -> member-event -> member_events.
// Та же логика четвертей, что у гостьи выше, но в нашу базу (ir-funnel людей не знает). Гостья сюда не попадает:
// у неё freeDayGuestId, а без сессии входа getToken() пуст и ничего не шлётся. Каждая отметка раз за загрузку
// страницы на день. Ошибка отправки молча глотается: слушать это не мешает никогда.
const memberQSent = new Set();
function memberDayProgress(audio, started, ended) {
  try {
    const cur = player.current();
    if (!cur || !cur.dayId || freeDayGuestId) return;
    const qs = [];
    if (started) qs.push(0);
    else if (ended) qs.push(100);
    else {
      const dur = audio.duration;
      if (!(dur > 0) || !isFinite(dur)) return;
      const p = audio.currentTime / dur;
      [25, 50, 75].forEach((q) => { if (p >= q / 100) qs.push(q); });
    }
    qs.filter((q) => !memberQSent.has(cur.dayId + ":" + q)).forEach((q) => {
      memberQSent.add(cur.dayId + ":" + q);
      sendMemberAudio(cur.dayId, q);
    });
  } catch (e) {}
}
async function sendMemberAudio(dayId, q) {
  try {
    const token = await getToken();
    if (!token) return;
    await fetch(routeUrl(MEMBER_EVENT_URL), {
      method: "POST", keepalive: true,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: JSON.stringify({ ev: "audio_q", ref: dayId, val: q }),
    });
  } catch (e) {}
}

// ===== ПРЯМАЯ ССЫЛКА В БЕСПЛАТНЫЙ ДЕНЬ (25.11.2026) =====
// Стикер-ссылка в сторис: ?free=<cover_slug>-<номер дня>, например ?free=sleep-1. Гостья попадает
// сразу в день, без витрины (на дне и так нет ни плашки «на экран Домой», ни полосы «Оформить»).
// Открываются ТОЛЬКО бесплатные дни из состава get-public; чужое или платное = обычная витрина.
// Под день кладётся витрина основанием истории, как у #urok: «назад» ведёт на неё, а не прочь.
// src, s0 и did пишутся как обычно (track читает адрес, ?src= остаётся).
const FREE_LINK = (function () {
  try {
    const m = /^([a-z0-9-]+)-(\d{1,2})$/.exec(new URLSearchParams(location.search).get("free") || "");
    return m ? { slug: m[1], n: Number(m[2]) } : null;
  } catch (e) { return null; }
})();
let freeLinkEntry = false;
let freeLinkUsed = false;   // ссылка срабатывает один раз за загрузку: повторный маршрут ведёт как обычно
function findFreeDayId(link) {
  const s = scSprints().find((x) => x.cover_slug === link.slug);
  const f = s && (s.free_days || []).find((x) => x.day_number === link.n);
  return f ? f.id : null;
}
async function openFreeLink(link) {
  freeLinkUsed = true;
  let id = findFreeDayId(link);
  if (!id) { await loadPublicLibrary(); id = findFreeDayId(link); }   // снимка нет или он старый
  try { const u = new URL(location.href); u.searchParams.delete("free"); history.replaceState(history.state, "", u); } catch (e) {}
  if (!id) { showShowcase(); return; }
  freeLinkEntry = true;
  if (siteHeader) siteHeader.hidden = true;   // как у витрины и урока: у дня своя шапка в герое
  scMarkShowcase();
  openFreeDay(id);
}
// Большая кнопка «Слушать» под плеером, как в /oneday-demo/. Только для пришедших по ?free=:
// жмёт тот же круглый play карточки, после первого старта прячется (дальше обычные кнопки).
function addListenButton() {
  const card = document.querySelector("#day-blocks .blk-audio");
  if (!card || card.parentNode.querySelector(".day-listen")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-primary day-listen";
  btn.style.margin = "14px 0 26px";   // в style.css не выносим: одна кнопка, без бампа стилей
  btn.innerHTML = '<i class="ti ti-player-play"></i> Слушать';
  btn.addEventListener("click", () => {
    const play = card.querySelector(".audio-play");
    if (play) play.click();
    btn.remove();
  });
  card.insertAdjacentElement("afterend", btn);
}

// ===================== СОБЫТИЯ ВИТРИНЫ =====================
(function wireShowcase() {
  const view = document.getElementById("view-showcase");
  if (view) {
    view.addEventListener("click", (e) => {
      if (e.target.closest("#sc-login")) { showLogin(); return; }
      if (e.target.closest("#sc-pod")) { openLockSheet("podruzhka"); return; }
      if (e.target.closest("#sc-buy")) { scGoCheckout("sc_buy"); return; }
      const tile = e.target.closest("[data-tool]");
      if (tile) {
        const t = SC_TOOLS.find((x) => x.key === tile.getAttribute("data-tool"));
        if (!t) return;
        // "Все спринты" ведёт не в шторку, а к полке: она прямо ниже и показывает всё.
        if (t.key === "library") { document.getElementById("sc-shelf").scrollIntoView({ behavior: "smooth", block: "start" }); return; }
        if (t.key === "dolgaya") { openUrok(); return; }
        if (t.key === "handbook") { openLockSheet("handbook"); return; }
        openLockSheet("tool", t);
        return;
      }
      const poster = e.target.closest("[data-sprint]");
      if (poster) {
        const s = scSprints().find((x) => x.id === poster.getAttribute("data-sprint"));
        if (s) openLockSheet("sprint", s);
      }
    });
  }
  const sheet = document.getElementById("lock-sheet");
  if (sheet) {
    sheet.addEventListener("click", (e) => {
      if (e.target.closest("[data-sheet-close]")) { sheet.hidden = true; return; }
      // Своя метка у кнопки (data-buy-tag, карточка «Ягодиц») главнее метки шторки.
      const buyEl = e.target.closest("[data-lock-buy]");
      if (buyEl) { const tag = buyEl.getAttribute("data-buy-tag") || lockSheetTag; track("sheet_buy", tag); sheet.hidden = true; scGoCheckout("sheet:" + tag); return; }
      if (e.target.closest("[data-lock-buy-urok]")) { track("sheet_buy", lockSheetTag); sheet.hidden = true; scGoCheckoutFromUrok("sheet:" + lockSheetTag); return; }
      if (e.target.closest("[data-lock-free]")) {
        sheet.hidden = true;
        const s = scSprints().find((x) => (x.free_days || []).length > 0);
        if (s && s.free_days[0]) openFreeDay(s.free_days[0].id);
        return;
      }
      const day = e.target.closest("[data-free-day]");
      if (day) { openFreeDay(day.getAttribute("data-free-day")); return; }
      const demo = e.target.closest("[data-demo]");
      if (demo) {
        const key = demo.getAttribute("data-demo");
        const url = DEMO_LINKS[key];
        // Маяк до ухода: sendBeacon переживает смену страницы, а сами демо маяк не шлют.
        if (url) { track("demo", key); location.href = url; }   // демо открываются без токена и без сессии
      }
    });
  }
  const bar = document.getElementById("sc-bottom-btn");
  if (bar) bar.addEventListener("click", () => scGoCheckout("bar"));
  const dayBuy = document.getElementById("day-buy");
  if (dayBuy) dayBuy.addEventListener("click", (e) => {
    const next = e.target.closest("[data-free-next]");
    if (next) {
      const id = next.getAttribute("data-free-next");
      track("free_next", freeDayTag(id));
      openFreeDay(id);
      return;
    }
    if (e.target.closest("[data-day-buy]")) {
      track("free_buy_day" + (dayBuy.getAttribute("data-free-n") || "x"), freeDayTag(currentDayId));
      scGoCheckoutFromDay("day:" + freeDayTag(currentDayId));
    }
  });
  const sup = document.getElementById("sc-support-btn");
  if (sup) sup.addEventListener("click", () => {
    const box = document.getElementById("sc-support-contacts");
    if (!box) return;
    box.innerHTML = "Напишите нам " + supportTgHtml() + " - ответим и поможем.";
    box.hidden = !box.hidden;
  });
})();

// Призыв в конце бесплатного дня. Показывается ТОЛЬКО гостье: у подписчицы доступ
// уже есть, и предлагать ей купить то, что куплено, значит выглядеть глупо.
//
// Цена берётся из get-public и больше ниоткуда: вписать её сюда руками значит
// завести второй источник правды и разъехаться с кассой в первый же месяц.
//
// 28.10.2026: призыв зависит от номера бесплатного дня. Если за этим днём есть ещё
// бесплатный, зовём в него, а кассу даём мелкой ссылкой. После последнего бесплатного
// говорим, сколько дней впереди, и называем следующие. Число дней и названия тоже из
// get-public: days_total (или план estimated_days) и days_preview. days_preview сейчас
// отдаёт только три первых дня, поэтому после дня 2 назван один следующий, а не два.
// Маяки: free_next, free_buy_day<номер дня>.
function freeDayPlace(dayId) {
  for (const s of scSprints()) {
    const free = s.free_days || [];
    const i = free.findIndex((f) => f.id === dayId);
    if (i >= 0) return { s, free, i };
  }
  return null;
}

function dayBuyHtml(p) {
  const price = priceLive();
  const next = p && p.free[p.i + 1];
  if (next) {
    const n = next.day_number;
    return '<div class="card day-buy-card">' +
        '<div class="day-buy-h">Дальше день ' + n + ", он тоже бесплатный</div>" +
        '<button type="button" class="btn btn-primary day-buy-btn" data-free-next="' + escapeHtml(next.id) + '">Слушать день ' + n + "</button>" +
        '<button type="button" class="day-buy-alt" data-day-buy>' +
          escapeHtml(price ? "или сразу открыть всё за " + price + " в месяц" : "или сразу открыть всё") + "</button>" +
      "</div>";
  }
  const note = price ? "Всё приложение за " + price + " в месяц, отмена в любой момент"
                     : "Откроется сразу после оплаты, отмена в любой момент";
  if (!p) {
    // День не нашёлся среди бесплатных (состава ещё нет): прежний общий призыв.
    return '<div class="card day-buy-card">' +
        '<div class="day-buy-h">Понравилось?</div>' +
        '<button type="button" class="btn btn-primary day-buy-btn" data-day-buy>Открыть полный доступ</button>' +
        '<div class="day-buy-note">' + escapeHtml(note) + "</div>" +
      "</div>";
  }
  const s = p.s;
  const hurry = priceNoticeText(publicData && publicData.price_notice);
  const lastN = p.free[p.free.length - 1].day_number;
  const left = scDaysTotal(s) - lastN;
  // Названия следующих выпусков в строке больше не перечисляем (23.11.2026): только число дней.
  const prog = s.cover_slug === "sleep" ? "программы сна" : "программы «" + (s.title || "") + "»";
  const lead = left > 0 ? "Впереди ещё " + plurDays(left) + " " + prog + "." : "";
  return '<div class="card day-buy-card">' +
      '<div class="day-buy-h">Это был последний бесплатный день</div>' +
      (lead ? '<p class="day-buy-lead">' + escapeHtml(lead) + "</p>" : "") +
      '<button type="button" class="btn btn-primary day-buy-btn" data-day-buy>Продолжить программу</button>' +
      '<div class="day-buy-note">' + escapeHtml(note) + "</div>" +
      // 25.11.2026: строка подорожания под ценой, тот же priceNoticeText; после смены её нет.
      (hurry ? '<div class="price-notice" style="margin:8px 0 0">' + escapeHtml(hurry) + "</div>" : "") +
    "</div>";
}

async function showDayBuy() {
  const box = document.getElementById("day-buy");
  if (!box) return;
  const dayId = currentDayId;
  const fill = () => {
    if (currentDayId !== dayId) return;   // пока догружали, открыли другой день
    const p = freeDayPlace(dayId);
    box.setAttribute("data-free-n", p ? String(p.free[p.i].day_number) : "x");
    box.innerHTML = dayBuyHtml(p);
  };
  fill();
  box.hidden = false;
  // Женщина могла прийти прямо в день по якорю, минуя витрину: тогда состава и цены
  // ещё нет. Догружаем тихо и дописываем цену - блок при этом уже на экране, и без
  // цены он честен, просто беднее.
  if (!publicData && await loadPublicLibrary()) fill();
}

// Из бесплатного дня в кассу. Отличается от scGoCheckout одним: "назад" возвращает
// в ТОТ ЖЕ день, а не на витрину. Женщина ушла покупать с середины материала, и
// выбрасывать её на главную значит заставить искать это место заново.
function scGoCheckoutFromDay(from) {
  checkoutFrom = from || "";
  const sheet = document.getElementById("lock-sheet"); if (sheet) sheet.hidden = true;
  scChrome(false);
  document.getElementById("view-day").hidden = true;
  checkoutBackTo = "day";
  scPushView("checkout");
  showCheckout();
}

// outside (17.12.2026): прямая ссылка на кассу снаружи (сторис, письмо, лендинг) - «Назад» вверху нет. Кадр
// истории кладём и тут: «назад» браузера ведёт на витрину, а не прочь с сайта.
function scGoCheckout(from, outside) {
  checkoutFrom = typeof from === "string" ? from : "";
  const sheet = document.getElementById("lock-sheet"); if (sheet) sheet.hidden = true;
  scChrome(false);
  const v = document.getElementById("view-showcase"); if (v) v.hidden = true;
  checkoutBackTo = outside ? null : "showcase";
  // Запись в историю, чтобы кнопка "назад" в браузере вернула на витрину, а не
  // выкинула из приложения. Своей истории у приложения нет (showCheckout зовёт
  // replaceState), поэтому без этой строки "назад" уводит на предыдущий сайт.
  scPushView("checkout");
  showCheckout();
}

// Подпись героя витрины по числу бесплатных дней: «Первые два дня бесплатно.» (03.10).
function freeLeadText(n) {
  const words = { 2: "два", 3: "три", 4: "четыре", 5: "пять" };
  if (n === 1) return "Первый день бесплатно.";
  return "Первые " + (words[n] || String(n)) + " " + (words[n] ? "дня" : "дней") + " бесплатно.";
}

// ===================== КУРС «ИГРА В ДОЛГУЮ» ДЛЯ ГОСТЬИ (#urok) =====================
// Экран повторяет главную курса dolgaya. Вступление «7 сезонов отношений» открыто ВСЕМ
// без входа (решение владельца, гейта нет ни здесь, ни на сервере; домен app.irenabio.com
// разрешён у ролика в Kinescope). Остальные уроки показаны названиями под замком, их
// ролики гостье не отдаются. Прямая ссылка для сторис: https://app.irenabio.com/#urok
//
// Названия, описания, таймкоды и ролик вступления НЕ дублируются: берутся из content.js
// самого курса. Файл грузится только при открытии экрана, путь как у openMiniApp (свой
// origin при живом воркере, иначе github.io). ?v= держать равным content.js?v= в
// dolgaya/index.html, иначе гостья до 10 минут видит прежний текст.
const DOLGAYA_CONTENT_V = "3";
const UROK_QUALITY = "480p";   // стартовое качество: бережёт трафик

function dolgayaBase() {
  const app = MINI_APPS.dolgaya;
  const swOn = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  return (swOn && app.path) ? app.path : app.url;
}

let dolgayaLoading = null;
function loadDolgaya() {
  if (window.DOLGAYA) return Promise.resolve(window.DOLGAYA);
  if (dolgayaLoading) return dolgayaLoading;
  dolgayaLoading = new Promise((resolve) => {
    const sc = document.createElement("script");
    sc.src = dolgayaBase() + "content.js?v=" + DOLGAYA_CONTENT_V;
    sc.onload = () => resolve(window.DOLGAYA || null);
    sc.onerror = () => { sc.remove(); resolve(null); };
    document.head.appendChild(sc);
  }).then((d) => { if (!d) dolgayaLoading = null; return d; });   // сбой: следующий заход пробует снова
  return dolgayaLoading;
}

function urokSrc(startSec) {
  const D = window.DOLGAYA;
  if (!D || !D.intro || !D.intro.kinescope) return null;
  const q = new URLSearchParams({ quality: UROK_QUALITY });
  if (startSec) { q.set("t", String(startSec)); q.set("autoplay", "1"); }
  return "https://kinescope.io/embed/" + D.intro.kinescope + "?" + q.toString();
}

// Карточка на витрине, над полкой программ. Тексты в разметке (index.html).
function gkLessonsCount(D) {
  return D ? D.seasons.reduce((n, s) => n + s.lessons.length, D.intro ? 1 : 0) : 0;   // с вступлением
}

// Блок продажи на экране курса (под вступлением и в конце). Цена только из get-public.
function fillUrokBuy() {
  const price = priceLive();
  const D = window.DOLGAYA;
  const what = D ? "Все " + D.seasons.length + " сезонов, " + gkLessonsCount(D) + " уроков, методички и задания в подписке."
                 : "Весь курс, методички и задания в подписке.";
  document.querySelectorAll("#view-urok .urok-buy-slot").forEach((slot) => {
    slot.innerHTML =
      '<div class="card urok-buy">' +
        '<p class="urok-buy-lead">' + escapeHtml(what) + "</p>" +
        '<button type="button" class="btn btn-primary urok-buy-btn" data-urok-buy>' +
          (price ? "Оформить подписку за " + escapeHtml(price) + " в месяц" : "Оформить подписку") + "</button>" +
        '<div class="urok-buy-note">откроется сразу после оплаты, отмена в любой момент</div>' +
      "</div>";
  });
}

// Сезоны под замком: название, описание, уроки. Даты открытия гостье не показываем.
function renderGkSeasons(D) {
  document.getElementById("gk-seasons").innerHTML = D.seasons.map((s, i) =>
    '<div class="gk-season" data-gk-lock role="button">' +
      '<div class="gk-season-head">' +
        '<div class="gk-season-num">' + String(i + 1).padStart(2, "0") + "</div>" +
        '<div class="gk-season-titles"><div class="gk-season-name">' + escapeHtml(s.name) + "</div>" +
          (s.desc ? '<div class="gk-season-desc">' + escapeHtml(s.desc) + "</div>" : "") + "</div>" +
        '<div class="gk-season-lock"><i class="ti ti-lock"></i><span>по подписке</span></div>' +
      "</div>" +
      (s.intro ? '<div class="gk-season-intro">' + escapeHtml(s.intro) + "</div>" : "") +
      s.lessons.map((l, j) =>
        '<div class="gk-row"><div class="gk-row-info">' +
          '<div class="gk-row-kind">Урок ' + (j + 1) + "</div>" +
          '<div class="gk-row-name">' + escapeHtml(l.title || "Урок") + "</div>" +
          '<div class="gk-row-dur">по подписке</div></div>' +
          '<div class="gk-row-ic"><i class="ti ti-lock"></i></div></div>'
      ).join("") +
    "</div>"
  ).join("");
}

// Карточка после окончания вступительного урока (28.10.2026). Название следующего урока
// и число уроков из content.js курса. Кнопка та же, что «Оформить подписку» на экране.
function plurLessons(n) {
  const t = n % 100, o = n % 10;
  if (t >= 11 && t <= 14) return n + " уроков";
  if (o === 1) return n + " урок";
  if (o >= 2 && o <= 4) return n + " урока";
  return n + " уроков";
}
function showUrokNext() {
  const box = document.getElementById("urok-next");
  const D = window.DOLGAYA;
  const v = document.getElementById("view-urok");
  if (!box || !D || !v || v.hidden) return;
  const lessons = D.seasons.reduce((a, s) => a.concat(s.lessons), []);
  const first = lessons[0];
  if (!first) return;
  track("urok_end", "", true);
  const rest = lessons.length - 1;
  box.innerHTML =
    '<p class="urok-next-lead">Следующий урок: «' + escapeHtml(first.title || "") + "»." +
      (rest > 0 ? " Он и ещё " + escapeHtml(plurLessons(rest)) + " ждут тебя внутри." : "") + "</p>" +
    '<button type="button" class="btn btn-primary urok-buy-btn" data-urok-buy>Смотреть дальше</button>';
  if (box.hidden) {
    box.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add("show")));
  }
  setTimeout(() => box.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
}
function resetUrokNext() {
  const box = document.getElementById("urok-next");
  if (box) { box.hidden = true; box.classList.remove("show"); box.innerHTML = ""; }
}

function fillUrokContent(D) {
  document.getElementById("urok-label").textContent = "Начни отсюда · " + D.intro.duration;
  document.getElementById("urok-title").textContent = D.intro.title || "";
  document.getElementById("urok-about").textContent = D.intro.about || "";
  const f = document.getElementById("urok-frame");
  if (!f.getAttribute("src")) setUrokFrame(urokSrc(0));
  document.getElementById("urok-toc").innerHTML = (D.intro.timecodes || []).map(([sec, name]) =>
    '<button type="button" class="urok-tc" data-urok-t="' + sec + '"><b>' +
      Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0") + "</b><span>" + escapeHtml(name) + "</span></button>"
  ).join("");
  renderGkSeasons(D);
}

// Плеер НЕ перенаправляем сменой src: каждая навигация iframe пишет кадр в историю
// браузера, и «назад» потом листал плеер, а не экраны (найдено 30.09 на прогоне:
// history.back() с кассы откатывал видео, а касса оставалась). Вместо этого меняем
// сам элемент: первая загрузка нового iframe в историю не попадает.
function setUrokFrame(src) {
  const old = document.getElementById("urok-frame");
  if (!old) return;
  const f = old.cloneNode(false);
  if (src) f.src = src; else f.removeAttribute("src");
  old.replaceWith(f);
}

function hideUrok() {
  const v = document.getElementById("view-urok");
  if (v && !v.hidden) {
    v.hidden = true;
    setUrokFrame(null);   // иначе видео играло бы дальше за другим экраном
  }
}

async function openUrok(fromHistory) {
  if (!fromHistory) { scPushView("urok"); resetUrokNext(); }
  track("urok", "", true);
  const sheet = document.getElementById("lock-sheet"); if (sheet) sheet.hidden = true;
  // Гасим ВСЁ, откуда сюда можно прийти (правило экранов, см. openFreeDay).
  hideContentViews();
  hidePayFlowExtra();
  els.viewCheckout.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
  els.viewPassword.hidden = true;
  els.viewAccess.hidden = true;
  hideEntryViews();
  if (siteHeader) siteHeader.hidden = true;
  if (siteFooter) siteFooter.hidden = true;
  const v = document.getElementById("view-urok");
  const photo = document.getElementById("gk-cover-photo");
  if (!photo.getAttribute("src")) photo.src = dolgayaBase() + "cover.jpg?v=1";
  fillUrokBuy();
  v.hidden = false;
  window.scrollTo(0, 0);
  const fail = document.getElementById("gk-fail");
  fail.hidden = true;
  const D = await loadDolgaya();
  if (D) { fillUrokContent(D); fillUrokBuy(); }
  else fail.hidden = false;
  // Пришла по прямой ссылке мимо витрины: цены ещё нет, догружаем тихо.
  if (!publicData && await loadPublicLibrary()) fillUrokBuy();
}

// Из урока в кассу: «назад» вернёт на урок, а не на витрину.
function scGoCheckoutFromUrok(from) {
  checkoutFrom = from || "";
  scChrome(false);
  hideUrok();
  checkoutBackTo = "urok";
  scPushView("checkout");
  showCheckout();
}

(function wireUrok() {
  const v = document.getElementById("view-urok");
  if (v) v.addEventListener("click", (e) => {
    if (e.target.closest("[data-urok-buy]")) { scGoCheckoutFromUrok("urok"); return; }
    if (e.target.closest("[data-gk-lock]")) { openLockSheet("course"); return; }
    if (e.target.closest("#gk-retry")) { openUrok(true); return; }
    const tc = e.target.closest("[data-urok-t]");
    if (tc) {
      const src = urokSrc(parseInt(tc.getAttribute("data-urok-t"), 10) || 0);
      if (src) setUrokFrame(src);
      document.getElementById("urok-frame").scrollIntoView({ behavior: "smooth", block: "center" });
    }
  });
  const back = document.getElementById("urok-back");
  if (back) back.addEventListener("click", () => { hideUrok(); showShowcase(); });
  // Запуск видео урока (27.10.2026): плеер Kinescope сам шлёт странице postMessage
  // KINESCOPE_PLAYER_PLAY_EVENT (проверено живым прогоном). Берём только от нашего iframe урока.
  // Окончание (28.10.2026, живой прогон): своего события конца Kinescope сам НЕ шлёт.
  // Плеер говорит по протоколу player.js: присылает строку JSON {context:"player.js",
  // event:"ready"}, и после подписки (method addEventListener, value "ended") присылает
  // {event:"ended"}. Подписываемся на каждый ready: setUrokFrame меняет сам iframe.
  window.addEventListener("message", (e) => {
    if (e.origin !== "https://kinescope.io") return;
    const f = document.getElementById("urok-frame");
    if (!f || e.source !== f.contentWindow) return;
    let m = e.data;
    if (typeof m === "string" && m.charAt(0) === "{") { try { m = JSON.parse(m); } catch (err) { m = null; } }
    if (!m || typeof m !== "object") return;
    if (m.type === "KINESCOPE_PLAYER_PLAY_EVENT") { track("urok_play", "", true); return; }
    if (m.context !== "player.js") return;
    if (m.event === "ready") {
      f.contentWindow.postMessage(JSON.stringify({ context: "player.js", version: m.version || "0.0.11",
        method: "addEventListener", value: "ended", listener: "urok_end" }), "https://kinescope.io");
    } else if (m.event === "ended") {
      showUrokNext();
    }
  });
})();

// ===== ИСТОРИЯ ГОСТЬИ =====
// Приложение своей истории не вело вообще: все переходы - это показ и скрытие
// секций, адрес не менялся. Поэтому "назад" из дня уходил на ПРЕДЫДУЩИЙ адрес в
// стеке браузера - у владельца это был ?plan=1m от прошлого захода на чекаут, и он
// грузился заново, с нуля, упираясь в каркас дома.
//
// Теперь у гостьи есть свой стек: витрина - день - чекаут. Возврат внутри него
// НЕ перезагружает страницу, поэтому подкаст в мини-плеере продолжает играть.
// true, пока якорь меняем МЫ. Отличает "женщина нажала назад" от "мы открыли экран".
let scHashSelf = false;
// ⚠️ ЯКОРЬ, А НЕ pushState. История гостьи держится на #day в адресе, и это
// принципиально: смена ЯКОРЯ никогда не уводит со страницы, поэтому "назад" из дня
// ГАРАНТИРОВАННО остаётся в этом документе и приходит к нам событием. pushState такой
// гарантии не даёт: 21.09 у владельца "назад" ушёл в другой документ (старый ?plan=1m
// из bfcache) мимо нашего popstate, и витрина не показывалась ничем.
function scPushView(view, arg) {
  const want = view === "day" ? "#day" : view === "checkout" ? "#checkout" : view === "urok" ? "#urok" : view === "search" ? "#search" : "";
  try {
    history.replaceState({ sc: view, arg: arg || null }, "", location.href);
  } catch (e) {}
  if (location.hash !== want) {
    // Присвоение hash = НОВАЯ запись в истории, всегда, во всех браузерах.
    // Свой же hashchange глушим: иначе постановка якоря тут же снова открыла бы день.
    scHashSelf = true;
    try { location.hash = want; } catch (e) {}
    setTimeout(() => { scHashSelf = false; }, 0);
  }
}
// Витрина - основание стека. Заодно убираем из адреса ?plan: он остаётся от
// чекаута и не имеет к витрине никакого отношения.
function scMarkShowcase() {
  try {
    const url = new URL(location.href);
    // Якорь #day/#checkout снимаем: витрина - основание, и адрес обязан это отражать,
    // иначе перезагрузка страницы откроет день, с которого женщина уже ушла.
    url.searchParams.delete("plan");
    url.hash = "";                       // витрина - основание, якоря у неё нет
    history.replaceState({ sc: "showcase" }, "", url);
  } catch (e) {}
}

// Куда вести по текущему якорю. Один разбор на оба события - и popstate, и hashchange:
// браузеры шлют их в разном порядке и не всегда оба.
let scRouting = false;
function scRouteByHash(from) {
  if (scHashSelf) return;
  if (sb && hasStoredSession()) return;
  if (scRouting) return;               // popstate и hashchange на одно действие
  scRouting = true;
  setTimeout(() => { scRouting = false; }, 0);
  const h = location.hash;
  if (h === "#day") {
    const st = history.state || {};
    const id = st.arg || currentDayId;
    if (id) { openFreeDay(id, null, true); return; }
  }
  if (h === "#urok") { openUrok(true); return; }
  if (h === "#search") { openSearch(true); return; }   // поиск гостьи (04.12.2026)
  if (h === "#checkout") { hideUrok(); showCheckout(); return; }
  hideUrok();
  showShowcase();
}

window.addEventListener("hashchange", () => scRouteByHash("hashchange"));
// Уход со страницы: если после "назад" логов больше нет, эта строка - последняя, и она
// говорит, что документ покинули (то есть "назад" увёл в другой документ).

window.addEventListener("popstate", (e) => {
  if (coStepSkipPop) { coStepSkipPop = false; return; }   // кадр шага сняли мы сами
  if (coStep) { coStepBack(true); return; }               // «назад» браузера с шага почты - к кнопкам
  scRouteByHash("popstate");
});

// Возврат Назад из другой вкладки (демо-копия) отдаёт страницу из bfcache: скрипт
// заново не выполняется, и экран остаётся таким, каким его покинули. Если это был
// каркас дома, ждущий вердикта, ждать больше нечего - запрос оборвали при уходе.
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  if (sb && hasStoredSession()) return;
  const loadingStuck = els.viewHome && !els.viewHome.hidden;
  const showcaseGone = !document.getElementById("view-showcase") || document.getElementById("view-showcase").hidden;
  const onCheckout = els.viewCheckout && !els.viewCheckout.hidden;
  if (loadingStuck || (showcaseGone && !onCheckout)) showShowcase();
});

function showStart() {
  hidePayFlowExtra();
  if (siteHeader) siteHeader.hidden = false;
  if (siteFooter) siteFooter.hidden = false;
  els.viewHome.hidden = true;
  els.viewCheckout.hidden = true;
  if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
  els.viewPassword.hidden = true;
  els.viewAccess.hidden = true;
  const vl = document.getElementById("view-login"); if (vl) vl.hidden = true;
  const vr0 = document.getElementById("view-reset"); if (vr0) vr0.hidden = true;
  const vc0 = document.getElementById("view-claim"); if (vc0) vc0.hidden = true;
  const vd1 = document.getElementById("view-showcase"); if (vd1) vd1.hidden = true;
  scChrome(false);
  const vs = document.getElementById("view-start"); if (vs) vs.hidden = false;
  window.scrollTo(0, 0);
}
// Экран входа переиспользуется без перезагрузки: после удачного входа doLogin оставляет
// кнопку "Входим..." (disabled) и поля с почтой и паролем, их никто не чистил. Любой
// повторный показ (Выйти с дома -> Войти, "Войти другой почтой" с чекаута) открывал
// залипшую форму. Сброс здесь, в единственной точке показа. Новые точки показа экрана
// входа обязаны идти через showLogin, а не снимать hidden с секции сами.
// Ссылка из нашего письма (?from=mail, 14.12.2026: кнопки «С чего начать» и писем неактивным). Без входа такая
// женщина видит экран входа, а не витрину с продающей шторкой: письма уходят только тем, у кого есть доступ.
// Цель ссылки (#/day/..., #/sprint/...) держит takeDeepLinkFromHash до входа, как и раньше. Гостей без признака не касается.
function fromMail() {
  try { return new URLSearchParams(location.search).get("from") === "mail"; } catch (e) { return false; }
}
function resetLoginForm() {
  const em = document.getElementById("login-email"); if (em) em.value = "";
  const pw = document.getElementById("login-password"); if (pw) { pw.value = ""; pw.type = "password"; }
  const eye = document.getElementById("login-eye"); if (eye) eye.textContent = "показать";
  const btn = document.getElementById("btn-login"); if (btn) { btn.disabled = false; btn.textContent = "Войти"; }
}
let loginFormEl = null;   // ссылка на форму входа: после удачного входа её нет в DOM (formDone)
function showLogin() {
  formBack(loginFormEl);
  hidePayFlowExtra();
  if (siteHeader) siteHeader.hidden = false;
  if (siteFooter) siteFooter.hidden = false;
  // Витрину гасим ЗДЕСЬ. Функция написана до витрины и знала только про старт:
  // с 22.09.2026 «Войти» в герое показывала форму входа ПОД витриной, за экраном,
  // а заодно поднимала шапку сайта над героем. Со стороны женщины кнопка просто
  // не работала. scChrome(false) убирает полоску с ценой и класс sc-open.
  const vsc = document.getElementById("view-showcase"); if (vsc) vsc.hidden = true;
  scChrome(false);
  const vs = document.getElementById("view-start"); if (vs) vs.hidden = true;
  els.viewCheckout.hidden = true;
  const vr0 = document.getElementById("view-reset"); if (vr0) vr0.hidden = true;
  const vc0 = document.getElementById("view-claim"); if (vc0) vc0.hidden = true;
  const vn0 = document.getElementById("view-newpw"); if (vn0) vn0.hidden = true;
  const vl = document.getElementById("view-login"); if (vl) vl.hidden = false;
  showLoginError("");
  resetLoginForm();
  // Пришла по ссылке из нашего письма: строка «вход для тех, у кого уже есть доступ» и крупная кнопка
  // «Нет пароля? Войти по ссылке на почту» вместо мелкой ссылки (она та же: showReset).
  const mail = fromMail();
  const mn = document.getElementById("login-mail-note"); if (mn) mn.hidden = !mail;
  const ml = document.getElementById("login-mail-link"); if (ml) ml.hidden = !mail;
  const mr = document.getElementById("login-to-reset-row"); if (mr) mr.hidden = mail;
  const em = document.getElementById("login-email"); if (em) em.focus();
  window.scrollTo(0, 0);
}
function showLoginError(msg, html) {
  const el = document.getElementById("login-error");
  if (!el) return;
  if (html) el.innerHTML = html; else el.textContent = msg || "";
  el.hidden = !(msg || html);
}
// Срок на вход целиком. Нормальный худший путь ~20 с (проба 4+8 с и запрос 8 с), но
// signInWithPassword ждёт инициализацию supabase-js, а та умеет не завершаться вовсе.
const LOGIN_DEADLINE_MS = 25000;
async function doLogin() {
  const btn = document.getElementById("btn-login");
  const email = normalizeEmail(document.getElementById("login-email").value);
  const password = document.getElementById("login-password").value || "";
  showLoginError("");
  // Номер заказа в поле «Пароль» (28.11.2026, две покупательницы 27.11): в GoTrue не ходим,
  // ведём в общую форму с подставленными почтой и номером. Форматы: WayForPay, Tribute, Lava.
  if (looksLikeOrderRef(password)) {
    openOrderPassword(email, password.trim(), "Похоже, это номер заказа. Придумайте пароль здесь.");
    return;
  }
  if (!emailValid(email)) { showLoginError(EMAIL_HINT); document.getElementById("login-email").focus(); return; }
  rememberEmail(email);
  if (password.length < 1) { showLoginError("Введите пароль."); document.getElementById("login-password").focus(); return; }
  if (!sb) { showLoginError("Не удалось загрузить вход. Обновите страницу."); return; }
  btn.disabled = true; btn.textContent = "Входим...";
  try {
    const { data, error } = await withTimeout(sb.auth.signInWithPassword({ email, password }), LOGIN_DEADLINE_MS);
    // Обрыв связи -> честно про связь. Иначе показали бы "неверный пароль" на верном пароле.
    if (isAuthNetworkError(error)) {
      showLoginError(NET_MSG);
      btn.disabled = false; btn.textContent = "Повторить";
      return;
    }
    if (error || !data || !data.session) {
      // GoTrue не различает "нет аккаунта" и "неверный пароль". Развилка: первый раз после оплаты -> claim (НЕ платить снова!),
      // иначе оформить. Оба пути явные, чтобы уже оплативший не ушёл во вторую оплату.
      showLoginError(null, "Неверная почта или пароль. Первый раз после оплаты? <a href=\"#\" id=\"login-err-claim\" style=\"color:inherit;text-decoration:underline\">Создайте пароль</a>. Ещё нет подписки? <a href=\"#\" id=\"login-err-signup\" style=\"color:inherit;text-decoration:underline\">Оформить</a>.");
      const lc = document.getElementById("login-err-claim");
      if (lc) lc.addEventListener("click", (e) => { e.preventDefault(); showReset(email); });
      const l = document.getElementById("login-err-signup");
      if (l) l.addEventListener("click", (e) => { e.preventDefault(); checkoutBackTo = "login"; showCheckout(); });
      btn.disabled = false; btn.textContent = "Войти";
      return;
    }
    // сессия есть -> общий роутинг: активная подписка -> ДОМ; нет -> чекаут (продление)
    track("login_ok");
    formDone(document.getElementById("login-form"));
    await routeHomeOrCheckout();
  } catch {
    showLoginError(NET_MSG);
    btn.disabled = false; btn.textContent = "Повторить";
  }
}

// ===================== ПАРОЛЬ ПО ССЫЛКЕ НА ПОЧТУ (02.12.2026) =====================
// «Нет пароля или забыли его?»: одно поле почты -> reset-password {email}. Ответ сервера всегда один
// и тот же, есть почта или нет, поэтому и экран один: «Если эта почта есть у нас, мы отправили на неё
// ссылку». Письмо уходит готовой учётке (новый пароль) и оплатившей без учётки (первый пароль).
// Ссылка ведёт на #reset=<токен>: index.html снимает токен из адреса, экран «Новый пароль» шлёт
// {token, password}. Смена пароля по номеру заказа закрыта (дыра 01.12); номер заказа остался только
// для первого пароля (экран claim, claim-account), учётке с паролем он отказывает.
let resetFormEl = null;   // ссылка на форму: после отправки её нет в DOM (formDone)
let newpwFormEl = null;
function hideAuthViews() {
  ["view-start", "view-login", "view-claim", "view-reset", "view-newpw"].forEach((id) => {
    const v = document.getElementById(id); if (v) v.hidden = true;
  });
  els.viewCheckout.hidden = true;
}
function showReset(email) {
  formBack(resetFormEl);
  hidePayFlowExtra();
  if (siteHeader) siteHeader.hidden = false;
  if (siteFooter) siteFooter.hidden = false;
  const vsc = document.getElementById("view-showcase"); if (vsc) vsc.hidden = true;
  scChrome(false);
  hideAuthViews();
  const vr = document.getElementById("view-reset"); if (vr) vr.hidden = false;
  const sent = document.getElementById("reset-sent"); if (sent) sent.hidden = true;
  const btn = document.getElementById("btn-reset"); if (btn) { btn.disabled = false; btn.textContent = RESET_BTN; }
  showResetError("");
  const em = document.getElementById("reset-email");
  if (em) { if (email) em.value = email; em.focus(); }
  window.scrollTo(0, 0);
}
const RESET_BTN = "Прислать ссылку";
// Подсказка про номер заказа (экран claim). Пример обезличенный.
function orderHintHtml() {
  return "Номер заказа есть в письме «Добро пожаловать» от Ирены и на экране сразу после оплаты. Он начинается с wfp_ или trb_, например wfp_1795…_3f9a…, а при оплате через Lava это длинный код с дефисами. Не находите - напишите " + supportTgHtml() + ", откроем вручную.";
}
// Номер заказа вместо пароля: wfp_<цифры>_<hex> (WayForPay), trb_<hex> (Tribute), UUID (Lava).
function looksLikeOrderRef(v) {
  const s = String(v || "").trim();
  return /^wfp_\d+_[0-9a-f]+$/i.test(s) || /^trb_[0-9a-f]+$/i.test(s)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
// Первый пароль по номеру заказа (экран claim) с тем, что уже известно. notice - вместо вводной строки.
function openOrderPassword(email, order, notice) {
  showClaim();
  const em = document.getElementById("claim-email"); if (em && email) em.value = email;
  const or = document.getElementById("claim-order"); if (or && order) or.value = order;
  const lead = document.getElementById("claim-lead"); if (lead && notice) lead.textContent = notice;
  const next = !(em && em.value) ? em : !(or && or.value) ? or : document.getElementById("claim-password");
  if (next) next.focus();
}
function showResetError(msg, html) {
  const el = document.getElementById("reset-error");
  if (!el) return;
  if (html) el.innerHTML = html; else el.textContent = msg || "";
  el.hidden = !(msg || html);
}
async function doReset() {
  const btn = document.getElementById("btn-reset");
  const email = normalizeEmail(document.getElementById("reset-email").value);
  showResetError("");
  if (!emailValid(email)) { showResetError(EMAIL_HINT); document.getElementById("reset-email").focus(); return; }
  btn.disabled = true; btn.textContent = "Отправляем...";
  // БЕЗ автоповтора: лимит 5/мин на адрес и 3 письма в час на почту. Повторяет человек.
  const r = await sbFetch(RESET_PASSWORD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (r.state === "unreachable") { showResetError(netMsg(r)); btn.disabled = false; btn.textContent = RESET_BTN; return; }
  if (r.status === 429) { showResetError("Слишком много попыток. Подождите минуту и попробуйте снова."); btn.disabled = false; btn.textContent = RESET_BTN; return; }
  // Любой другой исход - один и тот же экран: так никто не узнает, чья почта у нас есть.
  formDone(resetFormEl);
  const sent = document.getElementById("reset-sent"); if (sent) sent.hidden = false;
}

function showNewPassword() {
  formBack(newpwFormEl);
  hidePayFlowExtra();
  if (siteHeader) siteHeader.hidden = false;
  if (siteFooter) siteFooter.hidden = false;
  const vsc = document.getElementById("view-showcase"); if (vsc) vsc.hidden = true;
  scChrome(false);
  hideAuthViews();
  const v = document.getElementById("view-newpw"); if (v) v.hidden = false;
  showNewpwError("");
  const btn = document.getElementById("btn-newpw"); if (btn) { btn.disabled = false; btn.textContent = NEWPW_BTN; }
  const pw = document.getElementById("newpw-password"); if (pw) pw.focus();
  window.scrollTo(0, 0);
}
const NEWPW_BTN = "Сохранить пароль и войти";
function showNewpwError(msg, html) {
  const el = document.getElementById("newpw-error");
  if (!el) return;
  if (html) el.innerHTML = html; else el.textContent = msg || "";
  el.hidden = !(msg || html);
}
function newpwExpired() {
  showNewpwError(null, "Ссылка устарела. <a href=\"#\" id=\"newpw-again\" style=\"color:inherit;text-decoration:underline\">Запросите новую</a>.");
  const a = document.getElementById("newpw-again");
  if (a) a.addEventListener("click", (e) => { e.preventDefault(); showReset(); });
}
async function doNewPassword() {
  const btn = document.getElementById("btn-newpw");
  const token = window.__irenaResetToken || "";
  const password = document.getElementById("newpw-password").value || "";
  const password2 = document.getElementById("newpw-password2").value || "";
  showNewpwError("");
  if (!token) { newpwExpired(); return; }
  if (password.length < 8) { showNewpwError("Пароль минимум 8 символов."); document.getElementById("newpw-password").focus(); return; }
  if (password !== password2) { showNewpwError("Пароли не совпадают."); document.getElementById("newpw-password2").focus(); return; }
  if (!sb) { showNewpwError("Не удалось загрузить вход. Обновите страницу."); return; }
  btn.disabled = true; btn.textContent = "Сохраняем...";
  // БЕЗ автоповтора: ссылка одноразовая, повтор после обрыва ответил бы «устарела».
  const r = await sbFetch(RESET_PASSWORD_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, password }),
  });
  const done = () => { btn.disabled = false; btn.textContent = NEWPW_BTN; };
  if (r.state === "unreachable") { showNewpwError(netMsg(r)); done(); return; }
  const data = r.data || {};
  if (r.state === "ok" && data.ok && data.email) {
    window.__irenaResetToken = "";
    btn.textContent = "Входим...";
    const inn = await sb.auth.signInWithPassword({ email: data.email, password });
    if (inn.data && inn.data.session) {
      // Смена пароля (не первый пароль): выходим на остальных устройствах. Сбой не мешает войти.
      if (data.kind === "reset") {
        try { await withTimeout(sb.auth.signOut({ scope: "others" }), 8000); } catch (e) {}
      }
      formDone(newpwFormEl);
      const v = document.getElementById("view-newpw"); if (v) v.hidden = true;
      await routeHomeOrCheckout();
      return;
    }
    showNewpwError(null, "Пароль сохранён. Войдите с ним.");
    setTimeout(() => { showLogin(); const em = document.getElementById("login-email"); if (em) em.value = data.email; }, 1400);
    return;
  }
  if (data.reason === "link_expired") { window.__irenaResetToken = ""; newpwExpired(); done(); return; }
  if (data.reason === "password_rejected") { showNewpwError("Этот пароль не подходит, придумайте другой."); done(); return; }
  if (r.status === 429) { showNewpwError("Слишком много попыток. Подождите минуту и попробуйте снова."); done(); return; }
  showNewpwError(NET_MSG); done();
}

// ============ ПЕРВЫЙ ВХОД ПОСЛЕ ОПЛАТЫ: создать пароль по номеру заказа (auth-аккаунта ещё нет) ============
function showClaim() {
  hidePayFlowExtra();
  if (siteHeader) siteHeader.hidden = false;
  if (siteFooter) siteFooter.hidden = false;
  const vs = document.getElementById("view-start"); if (vs) vs.hidden = true;
  const vl = document.getElementById("view-login"); if (vl) vl.hidden = true;
  const vr = document.getElementById("view-reset"); if (vr) vr.hidden = true;
  const vn = document.getElementById("view-newpw"); if (vn) vn.hidden = true;
  els.viewCheckout.hidden = true;
  const vc = document.getElementById("view-claim"); if (vc) vc.hidden = false;
  const hint = document.getElementById("claim-hint");
  if (hint) hint.innerHTML = orderHintHtml();
  showClaimError("");
  const em = document.getElementById("claim-email"); if (em) em.focus();
  window.scrollTo(0, 0);
}
function showClaimError(msg, html) {
  const el = document.getElementById("claim-error");
  if (!el) return;
  if (html) el.innerHTML = html; else el.textContent = msg || "";
  el.hidden = !(msg || html);
}
async function doClaim() {
  const btn = document.getElementById("btn-claim");
  const email = normalizeEmail(document.getElementById("claim-email").value);
  const order = (document.getElementById("claim-order").value || "").trim();
  const password = document.getElementById("claim-password").value || "";
  const password2 = document.getElementById("claim-password2").value || "";
  showClaimError("");
  if (!emailValid(email)) { showClaimError(EMAIL_HINT); document.getElementById("claim-email").focus(); return; }
  if (!order) { showClaimError("Введите номер заказа."); document.getElementById("claim-order").focus(); return; }
  if (password.length < 8) { showClaimError("Пароль минимум 8 символов."); document.getElementById("claim-password").focus(); return; }
  if (password !== password2) { showClaimError("Пароли не совпадают."); document.getElementById("claim-password2").focus(); return; }
  if (!sb) { showClaimError("Не удалось загрузить вход. Обновите страницу."); return; }
  btn.disabled = true; btn.textContent = "Проверяем...";
  {
    // БЕЗ автоповтора: создаёт аккаунт + лимит 5/мин. Повторяет человек.
    const r = await sbFetch(CLAIM_ACCOUNT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, orderReference: order, password }),
    });
    if (r.state === "unreachable") {
      showClaimError(netMsg(r));
      btn.disabled = false; btn.textContent = "Создать пароль и войти";
      return;
    }
    const res = { ok: r.state === "ok", status: r.status };
    const data = r.data || {};
    if (res.ok && data.ok) {
      // аккаунт создан на сервере -> входим тем же паролем -> в приложение
      btn.textContent = "Входим...";
      const inn = await sb.auth.signInWithPassword({ email, password });
      if (inn.data && inn.data.session) { a2hsAfterPw = true; showPaidDone(email, order); return; }
      showClaimError(null, "Пароль создан. Войдите с ним.");
      setTimeout(showLogin, 1400);
      return;
    }
    if (data && data.reason === "already_registered") {
      // аккаунт уже есть -> обычный вход (там же "Забыли пароль?")
      showClaimError(null, "У вас уже есть аккаунт с этой почтой. <a href=\"#\" id=\"claim-to-login\" style=\"color:inherit;text-decoration:underline\">Войдите</a>, а если забыли пароль - восстановите его там.");
      const l = document.getElementById("claim-to-login");
      if (l) l.addEventListener("click", (e) => { e.preventDefault(); showLogin(); });
      btn.disabled = false; btn.textContent = "Создать пароль и войти";
      return;
    }
    if (data && data.reason === "no_active_subscription") {
      showClaimError(null, "По этому заказу нет активной подписки. Если срок вышел - оформите заново, или напишите " + supportTgHtml() + ".");
      btn.disabled = false; btn.textContent = "Создать пароль и войти";
      return;
    }
    if (res.status === 429) {
      showClaimError("Слишком много попыток. Подождите минуту и попробуйте снова.");
    } else {
      // анти-энумерация: единый текст на промах заказ/почта
      showClaimError(null, "Почта и номер заказа не совпали. Не сходится - напишите " + supportTgHtml() + ".");
    }
    btn.disabled = false; btn.textContent = "Создать пароль и войти";
  }
}
(function wireEntry() {
  const bind = (id, fn) => { const e = document.getElementById(id); if (e) e.addEventListener("click", fn); };
  bind("start-login", (e) => { e.preventDefault(); showLogin(); });
  bind("start-signup", (e) => { e.preventDefault(); checkoutBackTo = "start"; showCheckout(); });
  loginFormEl = document.getElementById("login-form");   // <form>: кнопка отправляет, doLogin тот же
  if (loginFormEl) loginFormEl.addEventListener("submit", (e) => { e.preventDefault(); doLogin(); });
  // «Назад» с формы входа ведёт на ВИТРИНУ: это домашний экран незалогиненной.
  // Старт остался запасным экраном - на него падает сама showShowcase, если
  // витрина не загрузилась. До 22.09.2026 здесь был showStart, и женщина,
  // передумавшая входить, попадала не туда, откуда пришла.
  bind("login-back", (e) => { e.preventDefault(); showShowcase(); });
  bind("login-mail-link", (e) => { e.preventDefault(); showReset(normalizeEmail((document.getElementById("login-email") || {}).value || "")); });
  bind("login-to-signup", (e) => { e.preventDefault(); checkoutBackTo = "login"; showCheckout(); });
  // «Нет пароля или забыли его?» (02.12.2026): ссылка на почту, почта из поля входа.
  bind("login-to-reset", (e) => { e.preventDefault(); showReset(normalizeEmail(document.getElementById("login-email").value)); });
  resetFormEl = document.getElementById("reset-form");   // <form>: кнопка отправляет, doReset тот же
  if (resetFormEl) resetFormEl.addEventListener("submit", (e) => { e.preventDefault(); doReset(); });
  bind("reset-back", (e) => { e.preventDefault(); showLogin(); });
  bind("reset-to-claim", (e) => { e.preventDefault(); openOrderPassword(normalizeEmail(document.getElementById("reset-email").value)); });
  const re0 = document.getElementById("reset-email");
  if (re0) re0.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submitForm(resetFormEl, doReset); } });
  newpwFormEl = document.getElementById("newpw-form");   // <form>: браузер предложит сохранить новый пароль
  if (newpwFormEl) newpwFormEl.addEventListener("submit", (e) => { e.preventDefault(); doNewPassword(); });
  bind("newpw-back", (e) => { e.preventDefault(); showLogin(); });
  const neye = document.getElementById("newpw-eye");
  const npw = document.getElementById("newpw-password");
  if (neye && npw) neye.addEventListener("click", () => {
    const m = npw.type === "password"; npw.type = m ? "text" : "password"; neye.textContent = m ? "скрыть" : "показать";
  });
  ["newpw-password", "newpw-password2"].forEach((id) => {
    const e = document.getElementById(id);
    if (e) e.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submitForm(newpwFormEl, doNewPassword); } });
  });
  bind("btn-claim", (e) => { e.preventDefault(); doClaim(); });
  bind("claim-back", (e) => { e.preventDefault(); showStart(); });
  const ceye = document.getElementById("claim-eye");
  const cpw = document.getElementById("claim-password");
  if (ceye && cpw) ceye.addEventListener("click", () => {
    const m = cpw.type === "password"; cpw.type = m ? "text" : "password"; ceye.textContent = m ? "скрыть" : "показать";
  });
  ["claim-email", "claim-order", "claim-password", "claim-password2"].forEach((id) => {
    const e = document.getElementById(id);
    if (e) e.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); doClaim(); } });
  });
  const eye = document.getElementById("login-eye");
  const pw = document.getElementById("login-password");
  if (eye && pw) eye.addEventListener("click", () => {
    const masked = pw.type === "password";
    pw.type = masked ? "text" : "password";
    eye.textContent = masked ? "скрыть" : "показать";
  });
  const em = document.getElementById("login-email");
  const lf = loginFormEl;
  if (pw) pw.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submitForm(lf, doLogin); } });
  if (em) em.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submitForm(lf, doLogin); } });
})();

// Роутинг: сессия -> get-home -> ДОМ или ЧЕКАУТ. Нет сессии -> СТАРТ (выбор войти/оформить).
// opts.paidFallback - что делать, если доступа/сессии НЕТ, а в адресе висит ?paid=1&order=:
// вместо чекаута или старта отдаём женщину экрану пароля (её обычный путь после оплаты).
// Порядок принципиален: сначала проверяем доступ, и только потом читаем адрес.
// Возврат из мини-аппа, открытого меткой внутри дня: ?open_day=<id> (см. dayReturnUrl).
// Параметр снимаем СРАЗУ: иначе перезагрузка или следующий заход снова уводили бы в день.
// Чужое значение (не uuid) молча игнорируем - женщина просто остаётся на доме.
function openReturnDay() {
  let id = null;
  try {
    const url = new URL(location.href);
    id = url.searchParams.get("open_day");
    if (!id) return;
    url.searchParams.delete("open_day");
    history.replaceState(history.state, "", url);
  } catch (e) { return; }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) openDay(id);
}

// ?buy=1 (кнопка «оформить доступ» с лендинга и демо). Читаем один раз при загрузке и
// гасим после первого использования: адрес с ?buy=1 остаётся в истории, а routeHomeOrCheckout
// зовётся повторно (Повторить, возврат), и касса не должна открываться каждый раз.
// Метка кассы для ?buy=1 (10.11.2026): из демо ?from=demo-<апп>[-end], иначе buy_link (лендинг и
// прочие ссылки). Адрес читается один раз при загрузке: дальше writePlanToUrl его переписывает.
const BUY_FROM = (function () {
  try { const f = new URLSearchParams(location.search).get("from") || ""; return /^demo-[a-z]+(-end)?$/.test(f) ? f : "buy_link"; }
  catch (e) { return "buy_link"; }
})();
function buyFromTag() { return BUY_FROM; }
// Из наших демо (?from=demo-...) она пришла изнутри: ей «Назад» на витрину остаётся.
function buyOutside() { return BUY_FROM === "buy_link"; }
let buyIntent = (function () {
  try { return new URLSearchParams(location.search).get("buy") === "1"; } catch (e) { return false; }
})();
// ?renew=1 (02.12.2026): кнопка «Оплатить» в письме «Оплата за приложение Ирены не прошла» (renewal-fail-email).
// Вошедшая в отсрочке (grace) - сразу касса (как «Оплатить» на экране подписки: цену с сохранённой ставит
// web-subscription), уже оплатившая (active) - обычный дом, кассы нет. Без входа - касса гостьи (как ?buy=1:
// прежнюю цену сервер ставит на первом нажатии). Флаг гасится после первого использования, как buyIntent.
let renewIntent = (function () {
  try { return new URLSearchParams(location.search).get("renew") === "1"; } catch (e) { return false; }
})();
// ?offer=<token> (03.12.2026, письмо «цена 11 € пока за тобой», сервер promised-offer). Ведёт на кассу, как ?buy=1.
// По токену сервер отдаёт её почту и обещанную цену: касса сразу ставит почту, 11 € и зелёную плашку. Сумму к оплате
// всё равно решает касса на сервере (promised_prices по почте). Неверный или просроченный токен - обычная касса.
// Токен убираем из адреса (не уйдёт дальше при пересылке ссылки) и держим в sessionStorage до конца вкладки.
// grp (A-D) нужна кассе для подписей: C - «Оплатить картой через другой сервис», D - «Оплатить другой картой».
const OFFER_KEY = "irenabio_offer";
var offerState = null;   // {price, grp}; var: setKeptPrice зовут и раньше этой строки
const OFFER_TOKEN = (function () {
  try {
    const u = new URL(location.href);
    const q = (u.searchParams.get("offer") || "").trim().toLowerCase();
    if (/^[0-9a-f]{32}$/.test(q)) {
      sessionStorage.setItem(OFFER_KEY, q);
      u.searchParams.delete("offer"); history.replaceState(history.state, "", u.pathname + u.search + u.hash);
      return q;
    }
    const k = sessionStorage.getItem(OFFER_KEY) || "";
    return /^[0-9a-f]{32}$/.test(k) ? k : "";
  } catch (e) { return ""; }
})();
if (OFFER_TOKEN) buyIntent = true;
function offerGrp() { return offerState ? offerState.grp : ""; }
async function loadOffer() {
  if (!OFFER_TOKEN) return;
  try {
    const r = await sbFetch(PROMISED_OFFER_URL, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: OFFER_TOKEN }) }, { retry: true });
    const d = r.state === "ok" ? r.data : null;
    if (!d || !d.ok || !d.price) {
      if (d && d.ok === false) { try { sessionStorage.removeItem(OFFER_KEY); } catch (e) {} }
      track("offer_open", d && d.expired ? "expired" : "none");
      return;
    }
    offerState = { price: { amount: Number(d.price.amount), currency: d.price.currency || "EUR" }, grp: String(d.grp || "") };
    setKeptPrice(offerState.price);
    if (els.email && !els.email.readOnly && !normalizeEmail(els.email.value) && d.email) { els.email.value = d.email; coEmailSync(); }
    track("offer_open", offerState.grp);
    try { applyCountryPay(); } catch (e) {}
    try { checkoutFillPrice(); } catch (e) {}
  } catch (e) {}
}
setTimeout(loadOffer, 0);   // после разбора всего файла: sbFetch и маршрут объявлены ниже
// Протухший вход + ?buy=1 (24.10.2026). Раньше такая женщина попадала на витрину: ветка
// ?buy=1 стоит только у «ключа сессии нет вовсе». Мёртвый ключ снимаем локально, без сети,
// иначе hasStoredSession продолжит врать и «назад» с кассы (scRouteByHash) не вернёт на витрину.
async function buyWithDeadSession() {
  try { await sb.auth.signOut({ scope: "local" }); } catch (e) {}
  scGoCheckout(buyFromTag(), buyOutside());
}

// opts.after(где): вернулась с оплаты вошедшей (28.12.2026). "home" - дом нарисован, иначе причина отказа в доступе;
// что показать дальше, решает payBack*.
async function routeHomeOrCheckout(opts) {
  const after = opts && typeof opts.after === "function" ? opts.after : null;
  const paidFallback = opts && typeof opts.paidFallback === "function" ? opts.paidFallback : null;
  const again = () => routeHomeOrCheckout(opts);
  // reason от get-home: expired -> экран подписки "ЗАКОНЧИЛАСЬ" без дома (карта, дата,
  // "прогресс сохранён", кнопка оформить). no_account / no_subscription -> чекаут: у них
  // строки подписки нет, экрану подписки показывать нечего. paidFallback по-прежнему первый.
  const noAccess = (reason) => {
    if (reason === "expired") coMember = true;
    if (after) return after(reason || "none");
    if (paidFallback) return paidFallback();
    // Вошла, но доступа нет, и пришла по стикеру ?free= (25.11.2026): бесплатный день публичный,
    // открываем его, как гостье. Касса и «ЗАКОНЧИЛАСЬ» - на следующих заходах, как раньше.
    if (FREE_LINK && !freeLinkUsed) { openFreeLink(FREE_LINK); return; }
    if (reason === "expired" && !renewIntent) { openSubscription({ standalone: true }); return; }
    renewIntent = false;
    checkoutBackTo = null; showCheckout();
  };
  // Незалогиненная (и та, у кого сессия протухла) видит ВИТРИНУ, а не голый старт:
  // это её домашний экран, и кнопка "Войти" стоит прямо в герое.
  const noSession = () => {
    if (paidFallback) return paidFallback();
    if (readLavaReturn()) { showPayWait(); return; }
    if (buyIntent || renewIntent) { buyIntent = false; renewIntent = false; buyWithDeadSession(); return; }
    // Протухший вход + ?free= (25.11.2026): ключ сессии в localStorage остался, сервер её не
    // признал. Она такая же гостья, и стикер обязан открыть день, а не витрину.
    if (FREE_LINK && !freeLinkUsed) { openFreeLink(FREE_LINK); return; }
    // Ссылка из письма, сессия протухла: вход, а не витрина. Каркас дома (showHomeShell) прячем сами:
    // showLogin его не знает, и через 12 с сторож каркаса (homeWaitWatch) включил бы витрину поверх входа.
    if (fromMail()) { if (els.viewHome) els.viewHome.hidden = true; showLogin(); return; }
    showShowcase();
  };

  // Синхронный пик сохранённой сессии -> прячем чекаут сразу, без мигания.
  // Сессии НЕТ вообще -> человек не залогинен, это не сетевая ситуация -> старт.
  if (!sb || !hasStoredSession()) { noSession(); return; }

  showHomeShell(); // чекаут скрыт, показываем загрузку дома, пока проверяем доступ
  const s = await getSessionState({ retry: true, onAttempt: homeProgress });
  if (s.state === "unreachable") { showConnection(again); return; }
  // Сессия честно истекла. НЕ чекаут: у платящей женщины ключ в localStorage есть,
  // поэтому ранняя ветка showStart выше не сработала, и она упиралась в предложение
  // купить второй раз - без единой кнопки "Войти". Старт даёт обе двери сразу.
  if (s.state !== "ok") { noSession(); return; }

  // get-home - чтение, идемпотентно -> автоповтор разрешён
  const r = await sbFetch(GET_HOME_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + s.token },
  }, { retry: true, onAttempt: homeProgress });

  if (r.state === "ok") {
    const home = r.data || {};
    // Доступ открыт -> чистим ?paid=1&order= СРАЗУ. Иначе адрес живёт в истории и на каждом
    // заходе снова показывает "Оплата прошла, задайте пароль" залогиненной женщине.
    if (home.access) {
      stripPaidParams(); renderHome(home);
      if (after) { renewIntent = false; after("home"); return; }
      if (renewIntent && home.status === "grace") { renewIntent = false; checkoutBackTo = "subscription"; setCoSubGrace(true); showCheckout(); return; }
      renewIntent = false;
      const dl = takePendingDeepLink();   // прямая ссылка на раздел (#/day/..., #/relax...), в т.ч. после входа
      const back = new URLSearchParams(location.search).has("open_day");   // возврат в день из мини-аппа
      if (dl) openDeepLink(dl); else openReturnDay();
      watchPaid();
      // Ссылка в мини-апп или на окно отключения: там своё, покажем при следующем открытии.
      if (!dl || !["off", "relax", "podruzhka"].includes(dl.key)) maybePayFail();
      if (!dl && !back) maybeBig();
      return;
    }
    noAccess(home.reason);       // сервер ответил и сказал: доступа нет
    return;
  }
  // ГЛАВНОЕ МЕСТО ЗАДАЧИ: вердикта не было -> НИКАКОГО чекаута.
  // Раньше тут стоял "безопасный дефолт: чекаут", и платящая подписчица при обрыве
  // видела экран оплаты и могла заплатить второй раз.
  if (r.state === "unreachable") { showConnection(again); return; }
  // sbFetch схлопывает 401 и 403 в одно "denied", а get-home их различает строго:
  //   403 - токен живой, вердикт "доступа нет" (no_account / no_subscription / expired) -> чекаут;
  //   401 - токен пуст или не принят GoTrue, то есть СЕССИЯ МЕРТВА -> нужна кнопка "Войти".
  // Без этого деления платящая женщина с протухшим токеном снова упирается в оплату:
  // getSessionState отдаёт "ok" (токен в хранилище есть), и ранняя развилка не срабатывает.
  if (r.state === "denied" && r.status === 403) { noAccess((r.data || {}).reason); return; }
  if (r.state === "denied") { noSession(); return; }
  // Всё остальное - неожиданный 4xx, кривой ответ - это НЕ вердикт о подписке.
  // По правилу v57: нет вердикта - нет чекаута.
  showConnection(again);
}

// ===================== ЭКРАНЫ ДЕНЬ / СПРИНТ =====================
// Данные спринта/дней берём из ответа get-home (homeData). Контент дня -> get-day.
// Экраны дня по mockups.html: шапка (назад + кикер СПРИНТ·ДЕНЬ N + заголовок) + блоки по order_index + кнопка "пройдено".
let homeData = null;
let currentDayId = null;
// Срок на загрузку дня целиком: проба маршрута, сессия и get-day с ретраями. Сетевой
// слой конечен, но цепочка длинная (проба 4+8 с, три попытки по 8 с, пересмотр маршрута
// и ещё заход), до ~80 с. 04.10.2026 гостья смотрела в «Загрузка…» больше минуты.
// Ответ, приехавший после срока или после «Повторить», отбрасываем по номеру загрузки.
const DAY_DEADLINE_MS = 20000;
let dayLoadSeq = 0;
function showDayTimeout(retryFn) {
  track("day_timeout");
  const errEl = document.getElementById("day-error");
  errEl.textContent = "Не получилось загрузить. Проверьте интернет и попробуйте ещё раз.";
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "btn btn-primary"; btn.textContent = "Повторить";
  btn.addEventListener("click", retryFn);
  errEl.appendChild(btn);
  errEl.hidden = false;
}

// ===================== АВТОФОЛБЭК ХРАНИЛИЩА ЗВУКА =====================
// Гео-выбор хранилища в get-day идёт по cf-connecting-ip. При работе через прокси
// Cloudflare видит IP Vercel, а не телефон подписчицы -> россиянку может увести в
// MinIO Алматы, который у неё мёртв (замер 05.08: Timeweb 329мс OK, MinIO 8004мс FAIL).
// Лечим по факту: не загрузилось -> сами повторяем get-day с другим force_host.

const AUDIO_WATCHDOG_MS  = 4000;  // тишина дольше -> хост считаем мёртвым (живой отвечает за ~0.3с)
const AUDIO_SPINNER_MS   = 800;   // раньше не мигаем, позже тишина читается как "сломалось"
const AUDIO_FAST_FAIL_MS = 2000;  // отказ быстрее -> похоже на протухшую подпись, а не на мёртвый хост
const AUDIO_HOST_KEY     = "irenabio_audio_host";

// ===================== СКОРОСТЬ ВОСПРОИЗВЕДЕНИЯ =====================
// Записи по 10-15 минут, на 1.5 экономится треть времени. Ниже 1 не нужно, выше 2
// речь неразборчива.
// Ключ в localStorage, а НЕ в sessionStorage (в отличие от выбора хранилища): выбор
// обязан пережить и переход на следующий день, и возврат из мини-аппа - а возврат это
// полная перезагрузка страницы, потому что уход туда идёт через location.href.
const AUDIO_RATE_KEY = "irenabio_audio_rate";
const AUDIO_RATES = [1, 1.25, 1.5, 1.75, 2];
function readAudioRate() {
  try {
    const v = parseFloat(localStorage.getItem(AUDIO_RATE_KEY));
    return AUDIO_RATES.indexOf(v) >= 0 ? v : 1;   // мусор в ключе -> обычная скорость
  } catch (e) { return 1; }
}
function saveAudioRate(r) { try { localStorage.setItem(AUDIO_RATE_KEY, String(r)); } catch (e) {} }
function fmtRate(r) { return r + "x"; }

// sessionStorage, НЕ localStorage: женщина включает и выключает VPN, ездит. Прибитый
// навсегда хост однажды окажется мёртвым. Память значит "работал", а не "навсегда".
function rememberedAudioHost() {
  try { const v = sessionStorage.getItem(AUDIO_HOST_KEY); return (v === "timeweb" || v === "minio") ? v : null; }
  catch (e) { return null; }
}
// Хранилище, которое просим у get-day / get-file сами (03.11.2026). Через sb-ru функции видят
// IP сервера 179.252.219.13, его нет в ru_ip_ranges (проверено 03.11), и без подсказки отдали бы
// MinIO Алматы, мёртвый у тех же женщин, что сидят на sb-ru: звук ждал бы 4 с сторожа, а у
// картинок и pdf запасного хранилища нет вовсе. На Timeweb лежат все файлы (HEAD 03.11: 220 аудио,
// 48 картинок, 28 pdf, 31 файл справочников, отсутствующих 0). Память сессии сильнее подсказки:
// если Timeweb не отвечает, лестница звука переключит на MinIO и запомнит это.
// ensureRoute ДО решения: при открытии дня по ссылке маршрут мог ещё не определиться.
async function preferredMediaHost(forceHost) {
  if (forceHost) return forceHost;
  const mem = rememberedAudioHost();
  if (mem) return mem;
  return (await ensureRoute()) === "ru" ? "timeweb" : null;
}
function rememberAudioHost(h) {
  if (h !== "timeweb" && h !== "minio") return;
  try { sessionStorage.setItem(AUDIO_HOST_KEY, h); } catch (e) {}
}
// blockId -> {tried:Set, refreshed:Set}. Держит лестницу от качелей: больше двух хостов не бывает.
const audioTries = new Map();
function resetAudioTries() { audioTries.clear(); }

// ===================== ГЛОБАЛЬНЫЙ ПЛЕЕР (один <audio> над экранами + мини-плеер) =====================
// track = {dayId, blockId, title, url, host, duration}. Блок дня и мини-плеер управляют ОДНИМ аудио.
const player = (function () {
  let audio = null, track = null;
  // ЕДИНСТВЕННЫЙ источник правды по скорости: и плеер дня, и мини-плеер читают её
  // отсюда и сюда же пишут, поэтому расходиться им нечем.
  let rate = readAudioRate();
  let wdTimer = null, spinTimer = null, aliveSeen = false, srcAt = 0, failedOnce = false;
  let onFailure = null, onAlive = null;
  const g = (id) => document.getElementById(id);
  function fmt(x) { x = Math.max(0, Math.floor(Number(x) || 0)); const m = Math.floor(x / 60), s = x % 60; return m + ":" + String(s).padStart(2, "0"); }
  function playTrack(t) {
    if (!audio || !t || !t.url) return;
    if (track && track.blockId === t.blockId) { toggle(); return; }
    // Осознанный тап = свежий шанс: если лестница по этому блоку уже исчерпана,
    // а связь с тех пор починилась, повторное нажатие не должно сдаваться молча.
    audioTries.delete(t.blockId);
    track = t; audio.src = t.url; armWatchdog();
    // NotAllowedError - политика автоплея, а не отказ хранилища. Хостом это не считаем.
    audio.play().catch((e) => { if (e && e.name !== "NotAllowedError") failNow("play_rejected"); });
    show(); renderAll();
  }
  // preservesPitch ОБЯЗАТЕЛЕН. Без него голос Ирены на ускорении уезжает вверх и
  // становится мультяшным - это главная деталь, из-за которой такие кнопки выходят
  // плохо. Имён у свойства три: стандартное, вебкитовское (Safari) и старое мозилловское;
  // ставим все, лишние движок молча проигнорирует.
  // defaultPlaybackRate тоже обязателен: по спецификации при загрузке НОВОГО источника
  // playbackRate сбрасывается именно к нему, иначе скорость слетала бы на каждом подкасте.
  function applyRate() {
    if (!audio) return;
    try {
      audio.preservesPitch = true;
      audio.webkitPreservesPitch = true;
      audio.mozPreservesPitch = true;
      audio.defaultPlaybackRate = rate;
      audio.playbackRate = rate;
    } catch (e) {}
  }
  function cycleRate() {
    const i = AUDIO_RATES.indexOf(rate);
    rate = AUDIO_RATES[(i + 1) % AUDIO_RATES.length];
    saveAudioRate(rate);
    applyRate();
    renderAll();
  }
  function toggle() { if (!audio || !track) return; if (audio.paused) audio.play().catch(() => {}); else audio.pause(); }
  function seek(d) { if (!audio || !track) return; const dur = isFinite(audio.duration) ? audio.duration : (track.duration || 1e9); audio.currentTime = Math.max(0, Math.min(dur, audio.currentTime + d)); }
  function seekTo(ratio) { if (!audio || !track || !isFinite(audio.duration)) return; audio.currentTime = ratio * audio.duration; }
  function dismiss() { if (!audio) return; clearWatchdog(); audio.pause(); track = null; hide(); renderAll(); }
  function show() { const m = g("mini-player"); if (m) { m.hidden = false; document.body.classList.add("has-mini"); } }
  function hide() { const m = g("mini-player"); if (m) { m.hidden = true; document.body.classList.remove("has-mini"); } }
  function renderMini() {
    // Подпись скорости ставим ДО выхода по "трека нет": иначе после перезагрузки на
    // кнопке висело бы 1x при реально сохранённых 1.75 - панель скрыта, но состояние врёт.
    const rb = g("mp-rate"); if (rb && rb.textContent !== fmtRate(rate)) rb.textContent = fmtRate(rate);
    if (!track) { hide(); return; }
    const tt = g("mp-title-text"); if (tt) tt.textContent = track.title || "Аудио";
    const pb = g("mp-play"); const pi = pb && pb.querySelector("i"); if (pi) pi.className = audio.paused ? "ti ti-player-play" : "ti ti-player-pause";
  }
  function renderDayBlock() {
    document.querySelectorAll("#day-blocks .blk-audio").forEach((card) => {
      const isCur = track && card.getAttribute("data-block-id") === track.blockId;
      const icon = card.querySelector(".audio-play i");
      const fill = card.querySelector(".audio-bar-fill");
      const cur = card.querySelector(".audio-cur");
      const dur = card.querySelector(".audio-dur");
      // Скорость общая, поэтому подпись обновляем на ВСЕХ карточках дня, а не только
      // на играющей. Сверка с текущим текстом - чтобы не дёргать DOM на каждом timeupdate.
      const rb = card.querySelector(".audio-rate");
      if (rb && rb.textContent !== fmtRate(rate)) rb.textContent = fmtRate(rate);
      if (isCur) {
        if (icon) icon.className = audio.paused ? "ti ti-player-play" : "ti ti-player-pause";
        if (isFinite(audio.duration)) { if (fill) fill.style.width = (audio.currentTime / audio.duration * 100) + "%"; if (cur) cur.textContent = fmt(audio.currentTime); if (dur) dur.textContent = fmt(audio.duration); }
      } else {
        if (icon) icon.className = "ti ti-player-play";
        if (fill) fill.style.width = "0%";
        if (cur) cur.textContent = "0:00";
      }
    });
  }
  function renderAll() { renderMini(); renderDayBlock(); }
  // force_host: подмена источника текущего трека с сохранением позиции (host сменился)
  function swapCurrentUrl(blockId, newUrl, newHost) {
    if (!audio || !track || track.blockId !== blockId || !newUrl || audio.src === newUrl) return;
    const pos = audio.currentTime, wasPlaying = !audio.paused;
    track.url = newUrl; track.host = newHost; audio.src = newUrl;
    armWatchdog();   // новый источник тоже может оказаться мёртвым - сторож нужен и здесь
    const once = () => { try { audio.currentTime = pos; } catch (e) {} if (wasPlaying) audio.play().catch(() => {}); audio.removeEventListener("loadedmetadata", once); };
    audio.addEventListener("loadedmetadata", once);
  }

  // ---- сторож тишины ----
  // Мёртвый хост НЕ бросает error, он молчит (замер: 8с без единого байта). Поэтому
  // отказ ловим не событием, а отсутствием признаков жизни. Любой байт сбрасывает сторож,
  // поэтому медленный-но-живой хост не пострадает и женщину с него не уведут.
  function setLoading(on) {
    const card = track && document.querySelector('#day-blocks .blk-audio[data-block-id="' + track.blockId + '"]');
    if (card) card.classList.toggle("loading", !!on);
    const mp = g("mini-player"); if (mp) mp.classList.toggle("loading", !!on);
  }
  function armWatchdog() {
    clearWatchdog();
    aliveSeen = false; failedOnce = false; srcAt = Date.now();
    spinTimer = setTimeout(() => { if (!aliveSeen) setLoading(true); }, AUDIO_SPINNER_MS);
    wdTimer = setTimeout(() => { if (!aliveSeen) failNow("silence"); }, AUDIO_WATCHDOG_MS);
  }
  function clearWatchdog() {
    if (wdTimer) clearTimeout(wdTimer);
    if (spinTimer) clearTimeout(spinTimer);
    wdTimer = null; spinTimer = null;
    setLoading(false);
  }
  function markAlive() {
    if (aliveSeen) return;
    aliveSeen = true; clearWatchdog();
    if (track && onAlive) onAlive({ blockId: track.blockId, host: track.host });
  }
  function failNow(reason) {
    if (!track || failedOnce) return;   // сторож и error могут прийти оба - лестницу запускаем один раз
    failedOnce = true;
    const elapsed = Date.now() - srcAt;
    clearWatchdog();
    const info = { dayId: track.dayId, blockId: track.blockId, host: track.host, reason: reason, elapsed: elapsed };
    if (onFailure) onFailure(info);
  }
  // оба хранилища мертвы: не оставляем вид "играет", когда не играет
  function failStop() { clearWatchdog(); if (audio) audio.pause(); renderAll(); }
  function setHandlers(h) { onFailure = h && h.onFailure; onAlive = h && h.onAlive; }
  function init() {
    audio = g("app-audio"); if (!audio) return;
    applyRate();   // сохранённая скорость действует с первой же секунды первого трека
    // Новый источник сбрасывает playbackRate к defaultPlaybackRate, а часть движков
    // забывает и preservesPitch - возвращаем оба на каждой загрузке.
    audio.addEventListener("loadedmetadata", applyRate);
    audio.addEventListener("play", applyRate);
    audio.addEventListener("play", renderAll);
    audio.addEventListener("pause", renderAll);
    audio.addEventListener("ended", renderAll);
    audio.addEventListener("loadedmetadata", renderAll);
    audio.addEventListener("timeupdate", renderDayBlock);
    audio.addEventListener("play", () => freeDayProgress(audio, true));
    audio.addEventListener("timeupdate", () => freeDayProgress(audio));
    audio.addEventListener("ended", () => freeDayProgress(audio, false, true));
    audio.addEventListener("play", () => memberDayProgress(audio, true));
    audio.addEventListener("timeupdate", () => memberDayProgress(audio));
    audio.addEventListener("ended", () => memberDayProgress(audio, false, true));
    // признаки жизни хранилища: любой из них снимает сторож
    ["progress", "loadedmetadata", "canplay", "playing", "timeupdate"].forEach((ev) => audio.addEventListener(ev, markAlive));
    // MEDIA_ERR_ABORTED (code 1) прилетает от НАШЕЙ же подмены src в swapCurrentUrl.
    // Считать это отказом хранилища значит запустить лестницу на себя же.
    audio.addEventListener("error", () => {
      if (audio.error && audio.error.code === 1) return;
      failNow("error");
    });
    const bind = (id, fn) => { const e = g(id); if (e) e.addEventListener("click", (ev) => { ev.preventDefault(); fn(); }); };
    bind("mp-play", toggle);
    bind("mp-back", () => seek(-15));
    bind("mp-fwd", () => seek(15));
    bind("mp-close", dismiss);
    bind("mp-rate", cycleRate);
    bind("mp-title", () => { if (track) navTo("day", track.dayId); });
    renderMini();   // подпись на кнопке скорости верна ещё до первого трека
  }
  init();
  return { playTrack, toggle, seek, seekTo, dismiss, renderAll, swapCurrentUrl, current: () => track, setHandlers, failStop,
           cycleRate, rate: () => rate };
})();

// Лестница фолбэка. Функции объявлены ниже по файлу (function declaration -> подняты).
player.setHandlers({ onFailure: onAudioFailure, onAlive: onAudioAlive });

// Токен для внутренних экранов. Сохранена прежняя сигнатура (null = токена нет),
// но теперь вызывающий может отличить "сессии нет" от "не смогли обновить" через
// getSessionState. getToken оставлен для мест, где различие не нужно.
async function getToken() {
  const s = await getSessionState({ retry: true });
  return s.state === "ok" ? s.token : null;
}
function hideContentViews() {
  els.viewHome.hidden = true;
  scChrome(false);
  const vss = document.getElementById("view-sprints"); if (vss) vss.hidden = true;
  const vhb = document.getElementById("view-handbook"); if (vhb) vhb.hidden = true;
  const vs = document.getElementById("view-sprint"); if (vs) vs.hidden = true;
  const vd = document.getElementById("view-day"); if (vd) vd.hidden = true;
  const vsub = document.getElementById("view-subscription"); if (vsub) vsub.hidden = true;
  hideProfile();
  hideUrok();
  hideSearchView();
}
function backToHome() {
  // ⚠️ У ГОСТЬИ ДОМА НЕТ. Она попала сюда стрелкой приложения из бесплатного дня, и
  // раньше упиралась в пустой каркас дома с текстом «Проверяем доступ…», оставшимся
  // от пробы маршрута на загрузке. Событий браузера при этом нет (адрес не меняется),
  // поэтому ни popstate, ни сторож её не спасали: сторож взводится только в
  // showHomeShell, а сюда приходят мимо него. Найдено 21.09 по журналу владельца.
  if (!homeData) {
    hideContentViews();
    showShowcase();
    return;
  }
  hideContentViews();
  renderHome(homeData);                 // перерисовка -> прогресс обновится после "пройдено"
  els.viewHome.hidden = false;
  window.scrollTo(0, 0);
}

// --- утилиты рендера блоков ---
function fmtDur(sec) { sec = Math.max(0, Math.floor(Number(sec) || 0)); const m = Math.floor(sec / 60), s = sec % 60; return m + ":" + String(s).padStart(2, "0"); }
// Мини-разметка контентных текстов: пустая строка = абзац, **жирный**, [текст](http/https-ссылка).
// Работает ПОВЕРХ escapeHtml - HTML из БД никогда не исполняется; url уже экранирован (кавычки -> &quot;).
function mdLite(s) {
  const esc = escapeHtml(s).replace(/\r\n?/g, "\n");
  const inline = (t) => t
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return esc.split(/\n{2,}/).map((p) => "<p>" + inline(p).replace(/\n/g, "<br>") + "</p>").join("");
}

function renderBlock(b) {
  switch (b.block_type) {
    case "audio": {
      const url = b.url ? escapeHtml(b.url) : "";
      const host = escapeHtml(b.host || "");
      const title = escapeHtml(b.title || "Подкаст дня");
      const durTxt = b.duration_seconds ? fmtDur(b.duration_seconds) : "0:00";
      // Контроллер (без своего <audio>): играет ОДИН глобальный app-audio через player.
      return '<div class="card blk-audio" data-block-id="' + escapeHtml(b.id) + '" data-url="' + url + '" data-host="' + host + '" data-title="' + title + '" data-duration="' + (b.duration_seconds || 0) + '">' +
        '<div class="audio-title">' + title + '</div>' +
        '<div class="audio-progress-row"><span class="audio-cur">0:00</span>' +
        '<div class="audio-bar"><div class="audio-bar-fill"></div></div>' +
        '<span class="audio-dur">' + durTxt + '</span>' +
        // Скорость стоит СПРАВА ОТ ТАЙМИНГОВ, а не в ряду управления: play и перемотка
        // важнее, их ряд трогать нельзя. Подпись проставит renderDayBlock.
        '<button type="button" class="audio-rate" aria-label="Скорость воспроизведения">1x</button>' +
        '</div>' +
        '<div class="audio-controls">' +
        '<button type="button" class="audio-seek" data-seek="-15" aria-label="Назад 15 секунд">−15</button>' +
        '<button type="button" class="audio-play" aria-label="Слушать"><i class="ti ti-player-play"></i></button>' +
        '<button type="button" class="audio-seek" data-seek="15" aria-label="Вперёд 15 секунд">+15</button>' +
        '</div>' +
        '<div class="audio-hosthint" data-host="' + host + '">Звук не грузится? Нажмите здесь</div>' +
        '</div>';
    }
    case "text":
      return '<div class="blk-text"><div class="blk-text-body">' + mdLite(b.content_text || "") + '</div>' +
        '<button type="button" class="blk-text-more" hidden>Читать дальше</button></div>';
    case "image": {
      const url = b.url ? escapeHtml(b.url) : "";
      const cap = b.content_text ? '<div class="blk-image-cap">' + mdLite(b.content_text) + '</div>' : "";
      return '<div class="card blk-image">' + (url ? '<img src="' + url + '" alt="' + escapeHtml(b.title || "") + '" loading="lazy">' : "") + cap + '</div>';
    }
    case "video": {
      const raw = b.content_url || "";
      const src = /^https?:\/\//.test(raw) ? raw : ("https://kinescope.io/embed/" + encodeURIComponent(raw));
      const title = b.title ? '<div class="blk-video-title">' + escapeHtml(b.title) + '</div>' : "";
      return '<div class="card blk-video"><div class="blk-video-frame">' +
        '<iframe src="' + escapeHtml(src) + '" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>' +
        // Подпись по смыслу ролика (03.10): рецепт в дне Питания не «тренировка дня».
        '<div class="blk-video-cap"><div class="blk-video-kick">' + (/трениров/i.test(b.title || "") ? "Тренировка дня" : "Видео") + '</div>' + title + '</div></div>';
    }
    case "task":
      return '<div class="blk-task"><div class="blk-task-h"><i class="ti ti-pin"></i><span>ЗАДАНИЕ ДНЯ</span></div>' +
        (b.title ? '<div class="blk-task-title">' + escapeHtml(b.title) + '</div>' : "") +
        '<div class="blk-task-text">' + mdLite(b.content_text || "") + '</div></div>';
    case "pdf": {
      const url = b.url ? escapeHtml(b.url) : "";
      if (!url) return "";
      const label = escapeHtml(b.title || "Скачать памятку");
      const cap = b.content_text ? '<div class="blk-pdf-cap">' + mdLite(b.content_text) + '</div>' : "";
      return '<div class="card blk-pdf"><a class="blk-pdf-link" href="' + url + '" target="_blank" rel="noopener">' +
        '<i class="ti ti-file-type-pdf"></i><span>' + label + '</span></a>' + cap + '</div>';
    }
    default:
      return "";
  }
}

// Оживляем блоки: аудиоплеер (play/пауза/прогресс/перемотка), строка force_host, "читать дальше".
function wireBlocks(root) {
  root.querySelectorAll(".blk-audio").forEach((card) => {
    const bid = card.getAttribute("data-block-id");
    const title = card.getAttribute("data-title");
    const duration = Number(card.getAttribute("data-duration")) || 0;
    // url и host читаем из DOM В МОМЕНТ КЛИКА, а не при навешивании: автофолбэк
    // подменяет их прямо в атрибутах, и замороженное в замыкании значение играло бы мёртвое.
    const urlNow = () => card.getAttribute("data-url");
    const trackOf = () => ({ dayId: currentDayId, blockId: bid, title, url: urlNow(), host: card.getAttribute("data-host"), duration });
    const playBtn = card.querySelector(".audio-play");
    if (playBtn) playBtn.addEventListener("click", () => { if (urlNow()) player.playTrack(trackOf()); });
    card.querySelectorAll(".audio-seek").forEach((sb) => sb.addEventListener("click", () => {
      const d = Number(sb.getAttribute("data-seek")) || 0;
      const cur = player.current();
      if (cur && cur.blockId === bid) player.seek(d);
      else if (urlNow()) { player.playTrack(trackOf()); player.seek(d); }
    }));
    // Скорость меняется и когда карточка ещё не играет: женщина выставляет её заранее.
    const rateBtn = card.querySelector(".audio-rate");
    if (rateBtn) rateBtn.addEventListener("click", (e) => { e.stopPropagation(); player.cycleRate(); });
    const bar = card.querySelector(".audio-bar");
    if (bar) bar.addEventListener("click", (e) => {
      const cur = player.current();
      if (!(cur && cur.blockId === bid)) return;
      const r = bar.getBoundingClientRect();
      player.seekTo(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
    });
    // force_host: неприметное ручное переключение хранилища (без слов про хостинги)
    const hint = card.querySelector(".audio-hosthint");
    if (hint) hint.addEventListener("click", () => {
      if (hint.classList.contains("busy")) return;
      const used = hint.getAttribute("data-host");
      track("audio_hint", used || "");   // 25.11.2026: d = хранилище, с которого уходим
      const other = used === "timeweb" ? "minio" : "timeweb";
      hint.classList.add("busy");
      hint.textContent = "Переключаем, попробуйте ещё раз…";
      // Женщина сама подтвердила выбор -> запоминаем на сессию. Счётчики попыток
      // сбрасываем, иначе исчерпанная лестница молча съест следующий отказ.
      rememberAudioHost(other);
      resetAudioTries();
      console.log("[audio] ручное переключение на " + other);
      openDay(currentDayId, other);
    });
  });
  // "читать дальше" - сворачиваем только реально длинный текст
  root.querySelectorAll(".blk-text").forEach((wrap) => {
    const body = wrap.querySelector(".blk-text-body");
    const more = wrap.querySelector(".blk-text-more");
    requestAnimationFrame(() => {
      const linePx = parseFloat(getComputedStyle(body).lineHeight) || 22;
      if (body.scrollHeight > linePx * 7.5) {
        body.classList.add("clamped");
        more.hidden = false;
        more.addEventListener("click", () => {
          const clamped = body.classList.toggle("clamped");
          more.textContent = clamped ? "Читать дальше" : "Свернуть";
        });
      }
    });
  });
  player.renderAll();   // отразить живое состояние глоб. аудио на перерисованных блоках
}

let dayIsEpisode = false;   // открыт выпуск из «Отдельных выпусков»: подписи про выпуск, не про день
function setDoneState(btn, done) {
  const what = dayIsEpisode ? ["Выпуск прослушан", "Отметить выпуск прослушанным"] : ["День пройден", "Отметить день пройденным"];
  if (done) { btn.classList.add("done"); btn.disabled = true; btn.innerHTML = '<i class="ti ti-check"></i> ' + what[0]; }
  else { btn.classList.remove("done"); btn.disabled = false; btn.innerHTML = '<i class="ti ti-circle-check"></i> ' + what[1]; }
}

function renderDay(data, opts) {
  const day = data.day || {};
  // Шапка дня = широкая обложка ЕГО спринта. Слаг берём из homeData по day.sprint_id.
  const daySprint = sprintById(day.sprint_id);
  paintCover(document.getElementById("day-hero"), daySprint && daySprint.cover_slug, "wide", COVER_SHADE_DAY);
  // dayShortTitle ОБЯЗАТЕЛЕН и здесь: в базе 70 из 71 заголовка начинаются с "День N.",
  // а номер уже стоит в кикере - без него экран печатал "ДЕНЬ 1" и следом "День 1. ...".
  const dayShort = dayShortTitle(day.title || "");
  const daySprintTitle = day.sprint_title || "";
  const dayDup = sameTitle(dayShort, daySprintTitle);   // имя дня = имя спринта -> имя спринта в кикере лишнее
  dayIsEpisode = isSideSprint(daySprint);
  // Кикер: справочник - «СПРАВОЧНИК» (упражнения - «УПРАЖНЕНИЯ»), общая полка - «ОТДЕЛЬНЫЙ ВЫПУСК»,
  // мини-серия («Новая ветка вероятности») - её название и номер выпуска.
  // У гостьи daySprint нет (контейнер не на витрине), бесплатное упражнение узнаём по названию.
  const isExercise = (daySprint && daySprint.cover_slug === "exercises") || daySprintTitle === EXERCISES_SPRINT_TITLE;
  document.getElementById("day-kicker").textContent =
    isExercise ? "УПРАЖНЕНИЯ"
    : daySprint && daySprint.kind === "handbook" ? "СПРАВОЧНИК"
    : dayIsEpisode ? (daySprintTitle === "Отдельные выпуски"
        ? "ОТДЕЛЬНЫЙ ВЫПУСК" : (daySprintTitle + " · ВЫПУСК " + (day.day_number || "")).toUpperCase())
    : ((dayDup || !daySprintTitle ? "" : daySprintTitle + " · ") + "ДЕНЬ " + (day.day_number || "")).toUpperCase();
  setHeadline(document.getElementById("day-title"), dayShort);
  const blocksEl = document.getElementById("day-blocks");
  const blocks = (data.blocks || []).slice().sort((a, b) => a.order_index - b.order_index);
  blocksEl.innerHTML = blocks.map(renderBlock).join("");
  wireBlocks(blocksEl);
  // force_host: текущий трек из этого дня и сменилось хранилище -> подменить источник, сохранив позицию
  const curTrk = player.current();
  if (curTrk && curTrk.dayId === day.id) {
    const el = blocksEl.querySelector('.blk-audio[data-block-id="' + curTrk.blockId + '"]');
    if (el && el.getAttribute("data-host") !== curTrk.host) player.swapCurrentUrl(curTrk.blockId, el.getAttribute("data-url"), el.getAttribute("data-host"));
  }
  const doneBtn = document.getElementById("day-done");
  // Гостья: отмечать прогресс некуда, аккаунта ещё нет. Кнопку не показываем вовсе,
  // а не гасим - неработающая кнопка хуже её отсутствия.
  if (opts && opts.guest) { doneBtn.hidden = true; showDayBuy(); return; }
  const dayBuy = document.getElementById("day-buy"); if (dayBuy) dayBuy.hidden = true;
  const completed = new Set((homeData && homeData.progress && homeData.progress.completed_day_ids) || []);
  doneBtn.hidden = false;
  setDoneState(doneBtn, completed.has(day.id));
}

// ===================== ЛЕСТНИЦА ФОЛБЭКА ЗВУКА =====================
// Тихий перезапрос дня: НЕ трогает DOM и не показывает "загрузка". Намеренно не
// переиспользует openDay - тот чистит блоки и перерисовывает день, то есть мигает.
async function fetchDaySilently(dayId, forceHost) {
  const s = await getSessionState({ retry: true });
  if (s.state !== "ok") return null;
  const r = await sbFetch(GET_DAY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + s.token },
    body: JSON.stringify({ day_id: dayId, force_host: forceHost }),
  }, { retry: true });   // get-day - чтение, идемпотентно
  const data = r.data || {};
  return (r.state === "ok" && data.access) ? data : null;
}

// Подменяем ссылки во ВСЕХ аудио-карточках дня, а не только в упавшей: следующий
// подкаст должен открыться с живого хранилища сразу, без ещё одного сторожа.
function patchDayAudio(data, dayId) {
  if (currentDayId !== dayId) return;   // женщина уже ушла на другой день
  const root = document.getElementById("day-blocks");
  if (!root) return;
  for (const b of (data.blocks || [])) {
    if (!b || !b.url || b.block_type !== "audio") continue;
    const card = root.querySelector('.blk-audio[data-block-id="' + b.id + '"]');
    if (!card) continue;
    card.setAttribute("data-url", b.url);
    card.setAttribute("data-host", b.host || "");
    // подсказку тоже: иначе ручное переключение после автоподмены уведёт не туда
    const hint = card.querySelector(".audio-hosthint");
    if (hint) hint.setAttribute("data-host", b.host || "");
  }
}

async function retryAudioWithHost(info, host) {
  const data = await fetchDaySilently(info.dayId, host);
  if (!data) return false;
  patchDayAudio(data, info.dayId);
  const blk = (data.blocks || []).find((b) => b && b.id === info.blockId);
  if (!blk || !blk.url) return false;
  // сохраняет позицию и play/pause и сам заводит сторож на новый источник
  player.swapCurrentUrl(info.blockId, blk.url, blk.host || host);
  return true;
}

function audioGiveUp(blockId) {
  player.failStop();
  const root = document.getElementById("day-blocks");
  const card = root && root.querySelector('.blk-audio[data-block-id="' + blockId + '"]');
  const hint = card && card.querySelector(".audio-hosthint");
  if (hint) { hint.classList.remove("busy"); hint.textContent = "Звук не загрузился. Проверьте связь или нажмите здесь."; }
}

function onAudioAlive(info) {
  console.log("[audio] играет с " + info.host);
  rememberAudioHost(info.host);
  audioTries.delete(info.blockId);
}

// Лестница: 1) как есть -> 2) то же хранилище со свежей ссылкой (только на быстрый
// отказ: presign живёт 3600с и протухает) -> 3) другое хранилище -> 4) сдаёмся.
async function onAudioFailure(info) {
  let st = audioTries.get(info.blockId);
  if (!st) { st = { tried: new Set(), refreshed: new Set() }; audioTries.set(info.blockId, st); }
  st.tried.add(info.host);

  const fastFail = (info.reason === "error" || info.reason === "play_rejected") && info.elapsed < AUDIO_FAST_FAIL_MS;
  if (fastFail && !st.refreshed.has(info.host)) {
    st.refreshed.add(info.host);
    console.log("[audio] быстрый отказ " + info.host + " за " + info.elapsed + "мс (" + info.reason + ") -> свежая ссылка того же хранилища");
    if (await retryAudioWithHost(info, info.host)) return;
  }

  const other = info.host === "timeweb" ? "minio" : "timeweb";
  if (st.tried.has(other)) {
    console.log("[audio] оба хранилища не отвечают, сдаёмся");
    audioGiveUp(info.blockId);
    return;
  }
  console.log("[audio] " + info.host + " не отвечает (" + info.reason + ", " + info.elapsed + "мс) -> переключаемся на " + other);
  if (!(await retryAudioWithHost(info, other))) {
    console.log("[audio] переключиться на " + other + " не удалось");
    audioGiveUp(info.blockId);
  }
}

// Сессия + get-day одной цепочкой: срок DAY_DEADLINE_MS должен покрывать обе.
async function fetchDay(dayId, forceHost) {
  const s = await getSessionState({ retry: true });
  if (s.state === "unreachable") return { state: "unreachable" };
  if (s.state !== "ok") return { state: "expired" };
  const body = { day_id: dayId };
  // Запомненное за сессию живое хранилище подставляем сами: иначе на каждом подкасте
  // придётся заново ждать сторож. Явный ручной выбор всегда сильнее памяти.
  const host = await preferredMediaHost(forceHost);
  if (host) body.force_host = host;
  // get-day - чтение, идемпотентно -> автоповтор разрешён
  return sbFetch(GET_DAY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + s.token },
    body: JSON.stringify(body),
  }, { retry: true });
}

// Открыть день: get-day -> рендер блоков. forceHost (timeweb|minio) - ручное переключение хранилища.
async function openDay(dayId, forceHost) {
  currentDayId = dayId;
  hideContentViews();
  document.getElementById("view-day").hidden = false;
  const loading = document.getElementById("day-loading");
  const blocksEl = document.getElementById("day-blocks");
  const doneBtn = document.getElementById("day-done");
  const errEl = document.getElementById("day-error");
  loading.hidden = false; blocksEl.innerHTML = ""; doneBtn.hidden = true; errEl.hidden = true;
  if (!forceHost) window.scrollTo(0, 0);
  const seq = ++dayLoadSeq;
  const r = await withTimeout(fetchDay(dayId, forceHost), DAY_DEADLINE_MS).catch(() => ({ state: "timeout" }));
  if (seq !== dayLoadSeq) return;   // уже нажали «Повторить» или открыли другой день
  loading.hidden = true;
  if (r.state === "timeout") { showDayTimeout(() => openDay(dayId, forceHost)); return; }
  // развели два случая: связи нет -> экран связи; сервер ответил "нет доступа" -> прежний текст
  if (r.state === "unreachable") { showConnection(() => openDay(dayId, forceHost)); return; }
  if (r.state === "expired") { errEl.textContent = "Сессия истекла. Обновите страницу."; errEl.hidden = false; return; }
  const data = r.data || {};
  if (r.state !== "ok" || !data.access) {
    errEl.innerHTML = "Не удалось открыть день. Обновите страницу или напишите нам " + supportEmailHtml() + ".";
    errEl.hidden = false; return;
  }
  renderDay(data);
}

async function markDone() {
  const btn = document.getElementById("day-done");
  if (btn.classList.contains("done") || btn.disabled) return;
  const dayId = currentDayId; if (!dayId) return;
  const errEl = document.getElementById("day-error");
  errEl.hidden = true;                       // ретрай прячет прошлую ошибку
  // ОПТИМИСТИЧНО: галочка сразу (done + disabled -> повторные тапы в полёте отсечены).
  setDoneState(btn, true);
  // ОТКАТ при любой неудаче: галочку снять, честно сказать. Ложный зелёный не оставляем:
  // homeData мутируется ТОЛЬКО после подтверждения сервером (ниже), поэтому за пределами
  // этой кнопки оптимизм никуда не протекает (список спринта рисуется из homeData).
  const rollback = () => {
    setDoneState(btn, false);
    errEl.innerHTML = "Не сохранилось - проверьте интернет и нажмите ещё раз. Не помогает - напишите нам " + supportEmailHtml() + ".";
    errEl.hidden = false;
  };
  const token = await getToken();
  if (!token) { rollback(); return; }
  {
    // БЕЗ автоповтора (см. список в шапке). Таймаут теперь общий, 15с вместо прежних 12с:
    // висящий запрос не должен оставить ложную галочку навсегда.
    const r = await sbFetch(MARK_DAY_DONE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: JSON.stringify({ day_id: dayId }),
    });
    const res = { ok: r.state === "ok" };
    const data = r.data || {};
    if (res.ok && data.ok) {
      // подтверждено сервером - фиксируем прогресс (галочка уже стоит)
      if (homeData) {
        homeData.progress = homeData.progress || { completed_day_ids: [], completed_count: 0 };
        const s = new Set(homeData.progress.completed_day_ids || []);
        s.add(dayId);
        homeData.progress.completed_day_ids = Array.from(s);
        homeData.progress.completed_count = s.size;
      }
    } else {
      rollback();
    }
  }
}

// Имя дня для карточки списка спринта: срезаем префикс "День N." (номер уже в сером eyebrow).
// Без префикса возвращает title как есть; пустой результат -> фолбэк на оригинал.
function dayShortTitle(title) {
  const t = (title || "").trim();
  return t.replace(/^День\s*\d+\.?\s*/i, "").trim() || t;
}

// Экран спринта: список дней из homeData (доступные по publish_at уже отфильтрованы get-home).
function openSprint(sprintId) {
  const sprint = homeSprints(homeData).find((s) => s.id === sprintId) || null;
  if (!sprint) return;
  hideContentViews();
  document.getElementById("view-sprint").hidden = false;
  // Объявленный спринт без дней (23.11.2026): обложка, «Старт 28 ноября», без счётчика,
  // без «Ещё не начат» и без кнопки выбора: пустой спринт не должен встать в герой дома.
  const start = homeStartLabel(sprint);
  const days = (sprint.days || []).slice().sort((a, b) => a.day_number - b.day_number);
  const completed = new Set((homeData.progress && homeData.progress.completed_day_ids) || []);
  const completedVisible = days.filter((d) => completed.has(d.id)).length;
  const nextDay = days.find((d) => !completed.has(d.id)) || null;
  // Обложка спринта в шапке списка дней - широкая картинка ЭТОГО спринта.
  paintCover(document.getElementById("sprint-hero"), sprint.cover_slug, "wide", COVER_SHADE_SPRINT);
  const ep = isEpisodes(sprint);
  document.getElementById("sprint-kicker").textContent = ep ? "ВЫПУСКИ" : sprint.status === "active" ? "СПРИНТ" : "АРХИВ";
  setHeadline(document.getElementById("sprint-title"), glueShortWords(sprint.title || ""));
  document.getElementById("sprint-sub").textContent = ep
    ? (sprint.description || "Подкасты Ирены между спринтами")
    : start ? start.charAt(0).toUpperCase() + start.slice(1)
    : "Авторская методика · проходите в своём темпе";
  const meta = document.getElementById("sprint-badge").parentElement;
  if (meta) meta.hidden = !!start;
  const denom = sprint.estimated_days || days.length || 0;
  // Тильда - только при заявленном плане (estimated_days): «~25» значит «около 25». У идущего
  // спринта без плана знаменатель = вышедшие дни, и «из ~3» читалось как «всего около трёх».
  // Без плана пишем «0 из 3», как шапка дома.
  const tilde = sprint.status === "active" && sprint.estimated_days ? "~" : "";
  document.getElementById("sprint-badge").textContent = completedVisible + " из " + tilde + denom;
  // То же правило, что и на доме: при нуле пройденных полосы нет, есть строка-статус.
  const started = completedVisible > 0;
  const track = document.getElementById("sprint-progress");
  const empty = document.getElementById("sprint-progress-empty");
  if (track) track.hidden = !started;
  if (empty) empty.hidden = started;
  if (started) {
    const pct = denom > 0 ? Math.max(2, Math.min(100, Math.round(completedVisible / denom * 100))) : 100;
    document.getElementById("sprint-bar").style.width = pct + "%";
  }
  let html = "";
  days.forEach((d) => {
    const done = completed.has(d.id);
    const isNext = nextDay && d.id === nextDay.id;
    const cls = "sprint-day" + (done ? " done-day" : "") + (isNext ? " next" : "");
    const icon = done ? "ti-check" : (isNext ? "ti-player-play" : "ti-circle-dot");
    const badge = done ? (ep ? "Прослушан" : "Пройден") : (isNext ? "Продолжить" : "");
    html += '<div class="' + cls + '" data-day-id="' + escapeHtml(d.id) + '">' +
      '<div class="sprint-day-ic"><i class="ti ' + icon + '"></i></div>' +
      '<div class="sprint-day-main"><div class="sprint-day-num">' + (ep ? "Выпуск " : "День ") + d.day_number + '</div>' +
      '<div class="sprint-day-title">' + escapeHtml(dayShortTitle(d.title)) + '</div>' +
      (d.subtitle && d.subtitle.trim() ? '<div class="sprint-day-sub">' + escapeHtml(d.subtitle.trim()) + '</div>' : '') +
      '</div>' +
      (badge ? '<div class="sprint-day-badge">' + badge + '</div>' : "") +
      '</div>';
  });
  if (start && SPRINT_ABOUT[sprint.cover_slug]) html = '<div class="sprint-about">' + aboutHtml(SPRINT_ABOUT[sprint.cover_slug]) + "</div>" +
    (SPRINT_INTRO[sprint.cover_slug] ? introHtml(SPRINT_INTRO[sprint.cover_slug]) : "");
  document.getElementById("sprint-days").innerHTML = html;
  // Выбор: у ТЕКУЩЕГО спринта плашка, у остальных кнопка. "Текущий" здесь -
  // действующий (явный выбор либо фолбэк), а не только сохранённый в базе: иначе
  // на спринте, который и так показан в герое, предлагалось бы его "начать".
  const chooseBtn = document.getElementById("sprint-choose");
  const curBadge = document.getElementById("sprint-current");
  const chooseErr = document.getElementById("sprint-choose-err");
  const isCurrent = currentSprintId === sprint.id;
  if (chooseErr) chooseErr.hidden = true;
  if (chooseBtn) {
    chooseBtn.hidden = isCurrent || ep || !!start;   // выпуски и спринт без дней текущим не становятся
    chooseBtn.disabled = false;
    chooseBtn.textContent = "Проходить этот спринт";
    chooseBtn.setAttribute("data-sprint-id", sprint.id);
  }
  if (curBadge) curBadge.hidden = !isCurrent;
  window.scrollTo(0, 0);
}

// ===================== СПРАВОЧНИКИ (03.10.2026) =====================
// Статичный каталог: своего контента у справочника нет. Запись ведёт либо в существующий
// день (спринт по cover_slug + номер дня, как в канале), либо в файл из files/.
// Выпуски про добавки лежат в скрытом контейнере kind=handbook (cover_slug "handbook"):
// 1 витамин C, 2 B12, 3 как пить добавки, 4 ежовик, 5 B9, 6 B2 и B6, 7 арабиногалактан. Каждая новая «Добавка
// недели» заливается туда же (--sprint hb) и получает строку здесь (правило 05.10.2026).
// Ненайденный день (ещё не залит или не опубликован) просто не показывается, поэтому
// каталог можно выкатывать раньше дней. Порядок добавок как в меню канала (пост 33).
const HANDBOOK = [
  // guest (07.10.2026) - три строки превью для гостьи на витрине (handbookGuestRows), подписчице
  // не видны. {n} = число записей раздела без общих (general: true), то есть самих добавок.
  // Без guest берутся первые три записи.
  { title: "Добавки", guest: ["Как пить добавки эффективно", "Шпаргалка по приёму добавок", "Все БАДы: {n}"], items: [
    { t: "Как пить добавки эффективно", day: ["handbook", 3], general: true },
    { t: "Шпаргалка по приёму добавок", file: "files/shpargalka-dobavki.png", general: true },
    { t: "Магний", day: ["sleep", 6] },
    { t: "Таурин", day: ["sleep", 13] },
    { t: "Мелатонин", day: ["antichaos", 7] },
    { t: "Омега-3", day: ["gut-body", 3] },
    { t: "Витамин D", day: ["gut-body", 10] },
    { t: "Псиллиум", day: ["gut-body", 17] },
    { t: "Пробиотики", day: ["gut-body", 24] },
    { t: "Берберин", day: ["gut-body", 31] },
    { t: "Электролиты", day: ["nutrition", 6] },
    { t: "Коллаген", day: ["nutrition", 27] },
    { t: "Витамин C", day: ["handbook", 1] },
    { t: "Креатин", day: ["glutes", 14] },
    { t: "Глицин", day: ["glutes", 21] },
    { t: "SPF", day: ["glutes", 28] },
    { t: "Сахарозаменители", day: ["glutes", 42] },
    { t: "Ресвератрол", day: ["glutes", 49] },
    { t: "Коэнзим Q10", day: ["rejuvenation", 11] },
    { t: "Кальций", day: ["rejuvenation", 18] },
    { t: "Витамин B12", day: ["handbook", 2] },
    { t: "Витамин B9: фолат, фолиевая, метилфолат", day: ["handbook", 5] },
    { t: "Витамины B2 и B6", day: ["handbook", 6] },
    { t: "Железо", day: ["nutrition", 13] },
    { t: "Цинк", day: ["nutrition", 20] },
    { t: "Протеин", day: ["glutes", 7] },
    { t: "Инозитол", day: ["glutes", 35] },
    { t: "Ежовик", day: ["handbook", 4] },
    { t: "Арабиногалактан", day: ["handbook", 7] },
    { t: "Астаксантин", day: ["handbook", 8] },
    { t: "Глутатион vs NAC", day: ["handbook", 9] },
    { t: "Спирулина", day: ["handbook", 10] },
    { t: "Ашваганда", day: ["handbook", 11] },
    { t: "5-HTP", day: ["handbook", 12] },
  ] },
  { title: "Анализы", items: [
    { t: "Какие анализы и когда сдавать", day: ["nutrition", 2] },
    { t: "Расшифровщик анализов: нормы", day: ["nutrition", 3] },
    { t: "Что делать с результатами: 4 зоны", day: ["nutrition", 4] },
    { t: "Анализы на дефициты", file: "files/analizy-na-defitsity.pdf" },
    { t: "Шпаргалка по анализам крови", file: "files/shpargalka-po-analizam-krovi.pdf" },
  ] },
  { title: "Ферритин и железо", items: [
    { t: "Ферритин: моя история", day: ["nutrition", 12] },
    { t: "Всё о железе: как поднять и как принимать", day: ["nutrition", 13] },
    { t: "Железная бомба: питание для поднятия ферритина", day: ["nutrition", 14] },
    { t: "Шпаргалка по железу", file: "files/shpargalka-zhelezo.pdf" },
    { t: "Книга рецептов «Железная бомба»", file: "files/kniga-receptov-zheleznaya-bomba.pdf" },
  ] },
  { title: "Рецепты", guest: ["15 завтраков по-женски", "15 обедов по-женски", "15 ужинов по-женски"], items: [
    { t: "15 завтраков по-женски", file: "files/15-zavtrakov-po-zhenski.pdf" },
    { t: "Тост с авокадо и скрембл", day: ["nutrition", 8] },
    { t: "15 обедов по-женски", file: "files/15-obedov-po-zhenski.pdf" },
    { t: "15 ужинов по-женски", file: "files/15-uzhinov-po-zhenski.pdf" },
    { t: "Книга рецептов «Железная бомба»", file: "files/kniga-receptov-zheleznaya-bomba.pdf" },
  ] },
];

function plurReviews(n) {
  const a = Math.abs(n) % 100, b = a % 10;
  const w = (a > 10 && a < 20) || b === 0 || b > 4 ? "разборов" : b === 1 ? "разбор" : "разбора";
  return n + " " + w;
}
// ===================== УПРАЖНЕНИЯ (13.10.2026) =====================
// Тот же экран, что у справочников, другой каталог. Строки - дни скрытого контейнера
// «Справочник: упражнения» (kind=handbook, cover_slug "exercises"), порядок групп как в меню
// упражнений канала (пост 32). Запись app - не день, а мини-апп (вакуум и МТД живут в
// «Женском теле»). Открывается карточкой в листе «Тренировки» и меткой #/exercises.
// День 2 «Правильное дыхание животом» был пробным на витрине до 20.10.2026; в базе is_free
// у него пока true, то есть get-public по id его ещё отдаёт.
const EXERCISES = [
  { title: "Начните с этого: дыхание и тазовое дно", items: [
    { t: "Подкаст: техника дыхания и тазовое дно", day: ["exercises", 1] },
    { t: "Правильное дыхание животом", day: ["exercises", 2] },
    { t: "Проверка мышц тазового дна", day: ["exercises", 3] },
    { t: "Как определить диастаз", day: ["exercises", 4] },
    { t: "Вакуум и тренировка МТД", app: "workout", sub: "в программе «Женское тело»" },
  ] },
  { title: "Осанка", items: [
    { t: "Как правильно стоять", day: ["exercises", 5] },
    { t: "Как правильно сидеть", day: ["exercises", 6] },
    { t: "Как правильно вставать", day: ["exercises", 7] },
  ] },
  { title: "Лимфа и утро", items: [
    { t: "Подкаст: запуск лимфы", day: ["exercises", 8] },
    { t: "Тараканчик", day: ["exercises", 9] },
    { t: "Прыжки для лимфы", day: ["exercises", 10] },
    { t: "Утренняя зарядка", day: ["exercises", 11] },
  ] },
  { title: "Самомассаж", items: [
    { t: "Самомассаж живота", day: ["exercises", 12] },
    { t: "Самомассаж гуаша для живота", day: ["exercises", 13] },
  ] },
];
const CATALOG_HEAD = {
  handbook: { cat: HANDBOOK, title: "Справочники", sub: "Добавки, анализы, железо и рецепты: всё, что Ирена разбирала в канале" },
  exercises: { cat: EXERCISES, title: "Упражнения", sub: "Дыхание, тазовое дно, осанка, лимфа и самомассаж: база, с которой Ирена советует начинать" },
};

function handbookGuestRows(sec) {
  if (!sec.guest) return sec.items.slice(0, 3).map((it) => it.t);
  const n = sec.items.filter((it) => !it.general).length;
  return sec.guest.map((t) => t.replace("{n}", plurReviews(n)));
}

function handbookDay(ref) {
  const s = homeSprints(homeData).find((x) => x.cover_slug === ref[0]);
  return s ? (s.days || []).find((d) => d.day_number === ref[1]) || null : null;
}

function openHandbook(which) {
  const head = CATALOG_HEAD[which] || CATALOG_HEAD.handbook;
  hideContentViews();
  const view = document.getElementById("view-handbook");
  view.hidden = false;
  view.querySelector(".lib-title").textContent = head.title;
  view.querySelector(".lib-sub").textContent = head.sub;
  const completed = new Set((homeData && homeData.progress && homeData.progress.completed_day_ids) || []);
  let html = "";
  for (const sec of head.cat) {
    let rows = "";
    for (const it of sec.items) {
      if (it.app) {
        rows += '<div class="sprint-day hb-row" data-hb-app="' + escapeHtml(it.app) + '" role="button">' +
          '<div class="sprint-day-ic"><i class="ti ti-barbell"></i></div>' +
          '<div class="sprint-day-main"><div class="sprint-day-title">' + escapeHtml(it.t) + "</div>" +
          (it.sub ? '<div class="sprint-day-sub">' + escapeHtml(it.sub) + "</div>" : "") +
          "</div></div>";
      } else if (it.day) {
        const d = handbookDay(it.day);
        if (!d) continue;
        const done = completed.has(d.id);
        rows += '<div class="sprint-day hb-row' + (done ? " done-day" : "") + '" data-day-id="' + escapeHtml(d.id) + '" role="button">' +
          '<div class="sprint-day-ic"><i class="ti ' + (done ? "ti-check" : "ti-player-play") + '"></i></div>' +
          '<div class="sprint-day-main"><div class="sprint-day-title">' + escapeHtml(it.t) + "</div>" +
          (d.subtitle && d.subtitle.trim() ? '<div class="sprint-day-sub">' + escapeHtml(d.subtitle.trim()) + "</div>" : "") +
          "</div></div>";
      } else {
        // Файл (20.10.2026): лежит в закрытом хранилище, ссылку на час даёт get-file после
        // проверки подписки. Строка рисуется без адреса, signHandbookFiles вставит его сам.
        const isPdf = /\.pdf$/i.test(it.file);
        rows += '<a class="sprint-day hb-row" data-hb-file="' + escapeHtml(hbFileSlug(it.file)) + '" target="_blank" rel="noopener">' +
          '<div class="sprint-day-ic"><i class="ti ' + (isPdf ? "ti-file-type-pdf" : "ti-books") + '"></i></div>' +
          '<div class="sprint-day-main"><div class="sprint-day-title">' + escapeHtml(it.t) + "</div>" +
          '<div class="sprint-day-sub">' + (isPdf ? "PDF" : "Картинка") + "</div></div></a>";
      }
    }
    if (rows) html += '<div class="hb-sec-h">' + escapeHtml(sec.title) + "</div>" + rows;
  }
  document.getElementById("handbook-list").innerHTML = html || '<p class="home-loading">Скоро здесь появятся записи.</p>';
  window.scrollTo(0, 0);
  signHandbookFiles();
}

// "files/shpargalka-zhelezo.pdf" -> "shpargalka-zhelezo" (slug в club_files).
function hbFileSlug(path) {
  return String(path || "").split("/").pop().replace(/\.[a-z0-9]+$/i, "");
}
// Ссылки на файлы справочника одним запросом на весь экран. Живут час: экран подписывает
// их при каждом открытии и заново, если вкладка простояла дольше HB_FILES_FRESH_MS.
// Сбой - строки остаются без адреса, нажатие повторяет запрос.
const HB_FILES_FRESH_MS = 45 * 60 * 1000;
let hbFilesAt = 0;
let hbFilesBusy = null;
function signHandbookFiles() {
  const rows = Array.from(document.querySelectorAll("#handbook-list [data-hb-file]"));
  if (!rows.length) return Promise.resolve(false);
  if (hbFilesBusy) return hbFilesBusy;
  hbFilesBusy = (async () => {
    const slugs = Array.from(new Set(rows.map((r) => r.getAttribute("data-hb-file"))));
    const s = await getSessionState({ retry: true });
    if (s.state !== "ok") return false;
    const fileBody = { slugs, ttl: 3600 };
    // Только на sb-ru: на других путях get-file подсказки не получал никогда, так и оставляем.
    if ((await ensureRoute()) === "ru") fileBody.force_host = await preferredMediaHost(null);
    const r = await sbFetch(GET_FILE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + s.token },
      body: JSON.stringify(fileBody),
    }, { retry: true });   // чтение, идемпотентно
    const files = r.state === "ok" && r.data && r.data.ok ? (r.data.files || {}) : null;
    if (!files) { console.warn("get-file:", r.state, r.status, r.data && r.data.error); return false; }
    rows.forEach((row) => {
      const f = files[row.getAttribute("data-hb-file")];
      if (f && f.url) row.setAttribute("href", f.url); else row.removeAttribute("href");
    });
    hbFilesAt = Date.now();
    return true;
  })().finally(() => { hbFilesBusy = null; });
  return hbFilesBusy;
}
document.addEventListener("visibilitychange", () => {
  const view = document.getElementById("view-handbook");
  if (document.visibilityState === "visible" && view && !view.hidden && Date.now() - hbFilesAt > HB_FILES_FRESH_MS) signHandbookFiles();
});

function plurEpisodes(n) {
  const t = n % 100, o = n % 10;
  if (t >= 11 && t <= 14) return n + " выпусков";
  if (o === 1) return n + " выпуск";
  if (o >= 2 && o <= 4) return n + " выпуска";
  return n + " выпусков";
}

function plurDays(n) {
  const t = n % 100, o = n % 10;
  if (t >= 11 && t <= 14) return n + " дней";
  if (o === 1) return n + " день";
  if (o >= 2 && o <= 4) return n + " дня";
  return n + " дней";
}

// Библиотека = полка постеров 2 в ряд, ОДИН хронологический список без деления на
// группы. Текущий спринт помечен плашкой "ТЫ ЗДЕСЬ", а не отдельной секцией.
// Обложка постера - covers/{slug}-poster.webp. Затемнение под текст рисует
// .poster::before, в background-image его дублировать не нужно. Нет слага ->
// остаётся заглушечный градиент из CSS.
// НЕЗАЛИТЫЕ (status === "draft") рисуются, но НЕ НАЖИМАЮТСЯ. Признак нажимаемости -
// сам атрибут data-sprint-id: делегированный обработчик ищет ".poster[data-sprint-id]",
// поэтому черновику достаточно его не выдавать, и трогать обработчик не нужно.
// role="button" и курсор тоже снимаем - иначе постер обещает действие, которого нет,
// а женщина попадала бы в пустой спринт и думала, что сломалось.
// .poster-empty черновику НЕ вешаем: там background-shorthand, который сбрасывает
// background-size/position и разваливает кадрирование обложки.
// Спринт объявлен, дней ещё нет (23.11.2026): «старт 28 ноября» из starts_at (get-home).
// Уходит сам с первым опубликованным днём. Черновику не положено: у него своё «Скоро».
function homeStartLabel(s) {
  if (!s || s.status === "draft" || (s.days || []).length || !s.starts_at || isEpisodes(s)) return "";
  const d = scDateRu(s.starts_at);
  return d ? "старт " + d : "";
}
function posterHtml(s, isCurrent) {
  const days = s.days || [];
  const isSoon = s.status === "draft";
  const start = homeStartLabel(s);
  const total = s.estimated_days || days.length || 0;
  const meta = start ? "" : isSoon || total <= 0 ? "скоро" : isEpisodes(s) ? plurEpisodes(days.length) : plurDays(total);
  const cover = coverUrl(s.cover_slug, "poster");
  const cls = "poster" + (isSoon ? " poster-soon" : days.length || start ? "" : " poster-empty");
  return '<div class="' + cls + '"' +
      (isSoon ? ' aria-disabled="true"' : ' data-sprint-id="' + escapeHtml(s.id) + '" role="button"') +
      (cover ? ' data-bg="' + cover + '"' : "") + ">" +
    (isSoon ? '<span class="poster-badge poster-badge-soon">Скоро</span>'
            : isCurrent ? '<span class="poster-badge">Ты здесь</span>'
            : start ? '<span class="poster-badge poster-badge-new">' + escapeHtml(start) + "</span>" : "") +
    '<div class="poster-info">' +
      "<b>" + escapeHtml(glueShortWords(s.title || "")) + "</b>" +
      (meta ? "<span>" + escapeHtml(meta) + "</span>" : "") +
    "</div></div>";
}

function openSprints() {
  const completed = new Set((homeData && homeData.progress && homeData.progress.completed_day_ids) || []);
  const all = homeSprints(homeData);
  const current = pickCurrentSprint(all, completed, homeData && homeData.current_sprint_id);
  // ХРОНОЛОГИЯ КАНАЛА: order_index растёт от самого раннего спринта к позднему, поэтому
  // сортируем ПО ВОЗРАСТАНИЮ. На выбор героя это не влияет: он берётся из
  // pickCurrentSprint по status === "active", order_index там не участвует.
  const shelf = all.filter((s) => !isSideSprint(s)).sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
  // Текущий спринт первым (03.10), остальные в прежнем порядке.
  const curIdx = current ? shelf.findIndex((s) => s.id === current.id) : -1;
  if (curIdx > 0) shelf.unshift(shelf.splice(curIdx, 1)[0]);
  hideContentViews();
  document.getElementById("view-sprints").hidden = false;
  let html = "";
  for (const s of shelf) html += posterHtml(s, !!current && s.id === current.id);
  if (!html) html = '<p class="home-loading">Пока ни одного спринта.</p>';
  // Полка «Отдельные выпуски» внизу (03.10.2026). Нет выпусков - нет и полки.
  const episodes = all.filter((s) => isEpisodes(s) && (s.days || []).length > 0)
    .sort((a, b) => (a.order_index || 0) - (b.order_index || 0));
  if (episodes.length) {
    html += '<div class="lib-shelf-h">Отдельные выпуски</div>';
    for (const s of episodes) html += posterHtml(s, false);
  }
  document.getElementById("sprints-list").innerHTML = html;
  lazyPosters(document.getElementById("sprints-list"));
  window.scrollTo(0, 0);
}

// ===================== СТЕК ЭКРАНОВ =====================
// Возврат ведёт на ПРЕДЫДУЩИЙ экран, а не всегда на дом. Кадр = {view, arg}.
// Дом - основание: пустой стек значит "мы дома", отдельным кадром он не лежит.
// Новый экран стоит одной строки в NAV_VIEWS.
// ===================== ПОИСК (04.12.2026, шаг 1: на клиенте) =====================
// Ищет по названиям и подзаголовкам дней, спринтам, PDF, урокам курса и практикам.
// Тексты дней и расшифровки здесь не участвуют: их в браузер не отдаём (шаг 2, на сервере).
//
// Словарь тем: стем с "=" спереди совпадает только целым словом ("=сна" не ловит «снаружи»),
// без "=" - началом слова ("магни" ловит «магний», «магния»). Слово запроса, попавшее в тему,
// ищет все стемы темы: «сон» находит «сна», «спать», «засыпание», «мелатонин».
const SEARCH_TOPICS = [
  ["сон", "сон", "=сна", "=сну", "=сном", "=сне", "=снов", "сновиден", "спат", "спит", "спал", "засып", "бессон", "мелатон", "пробужд", "снотвор"],
  ["железо", "=железо", "=железа", "=железом", "=железу", "железн", "железосодерж", "феррит", "ферит", "гемоглоб", "анеми"],
  ["щитовидка", "щитовид", "щитовидк", "тиреои", "=ттг", "гипотире", "тирокс", "йод"],
  ["отеки", "отек", "отеч", "лимф"],
  ["магний", "магни"],
  ["кортизол", "кортизол", "стресс", "надпочеч"],
  ["тревога", "тревог", "паник", "беспокой", "спокойств"],
  ["перименопауза", "перименопауз", "менопауз", "климакс", "=приливы", "=приливов", "=приливами"],
  ["гормоны", "гормон", "эстроген", "прогестерон", "тестостерон"],
  ["цикл", "цикл", "менстру", "месячн", "=пмс", "овуляц"],
  ["кишечник", "=жкт", "кишечн", "микробиом", "пищевар", "вздут", "запор"],
  ["пробиотики", "пробиот", "пребиот", "фермент"],
  ["клетчатка", "клетчат", "псиллиум", "арабиногалакт"],
  ["витамин d", "=d3", "=д3", "витамин d", "витамин д"],
  ["b12", "=b12", "=в12", "=б12", "кобаламин"],
  ["омега", "омег", "рыбий"],
  ["белок", "белок", "белк", "протеин"],
  ["сахар", "сахар", "инсулин", "глюкоз", "сладк", "берберин"],
  ["вес", "похуд", "=вес", "=веса", "=весе", "=весом", "стройн", "жир", "висцер"],
  ["ягодицы", "ягодиц", "ягодичк", "=попа", "=попы", "=попу", "=попой", "попк"],
  ["тазовое дно", "тазов", "=мтд", "недерж"],
  ["диастаз", "диастаз", "живот", "пресс", "вакуум"],
  ["осанка", "осанк", "спин"],
  ["кожа", "кож", "морщин", "коллаген", "молодост", "омолож", "старен", "стареем"],
  ["волосы", "волос", "выпаден"],
  ["энергия", "энерг", "устал", "митохондр", "бодр"],
  ["отношения", "отношен", "=муж", "мужа", "мужу", "мужем", "мужчин", "партнер", "брак", "любов", "любв", "страст", "близост", "ссор", "обид", "ревн", "=либидо"],
  ["медитация", "медитац", "расслаб"],
  ["дыхание", "дыхан", "дыши", "вдох"],
  ["давление", "давлен", "сердц", "сердеч", "сосуд"],
  ["кости", "=кости", "=кость", "костей", "костн", "кальци", "остеопор"],
  ["мозг", "мозг", "=память", "=памяти", "=памятью", "туман", "концентрац"],
  ["питание", "питан", "=еда", "=еды", "=еду", "ужин", "завтрак", "обед", "рецепт"],
  ["добавки", "добавк", "=бад", "=бады", "=бадов"],
  ["анализы", "анализ", "=кровь", "=крови"],
  ["кофе", "=кофе", "кофеин"],
  ["тренировки", "трениров", "спорт", "зарядк", "упражнен"],
  ["иммунитет", "иммун", "простуд", "вирус"],
  ["самооценка", "самооцен", "самоценн", "уверенн", "внешност"],
  ["мигрень", "мигрен", "головн"],
  ["настроение", "настроен", "раздраж", "апати"],
  ["печень", "=печень", "=печени", "=печенью", "детокс", "глутатион"],
];
// Популярные темы и «Попробуй другие темы»: показываем только те, по которым СЕЙЧАС есть результаты.
const SEARCH_POPULAR = ["сон", "железо", "щитовидка", "отёки", "магний", "кортизол", "перименопауза",
  "тазовое дно", "отношения", "кишечник", "кожа", "энергия", "тревога", "белок"];
const SEARCH_STOP = new Set(["и", "в", "во", "на", "для", "при", "про", "как", "что", "с", "со", "о", "об", "от", "по", "не", "или", "у", "к"]);
const SEARCH_ENDINGS = ["ями", "ами", "ого", "его", "ому", "ему", "ыми", "ими", "ая", "яя", "ое", "ее", "ые", "ие", "ую", "юю",
  "ой", "ей", "ий", "ый", "ом", "ем", "ам", "ям", "ах", "ях", "ов", "ев", "ою", "а", "я", "ы", "и", "у", "ю", "е", "о", "ь"];

function srchNorm(s) {
  return String(s || "").toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
}
function srchWords(s) { const n = srchNorm(s); return n ? n.split(" ") : []; }
// Грубый стеммер для слов вне словаря: срезаем одно окончание, оставляя хотя бы 4 буквы.
function srchStem(w) {
  if (w.length <= 4 || /\d/.test(w)) return w;
  for (const e of SEARCH_ENDINGS) if (w.endsWith(e) && w.length - e.length >= 4) return w.slice(0, -e.length);
  return w;
}
function srchStemHit(word, stem) {
  if (stem.indexOf(" ") > 0) return stem.split(" ").includes(word);   // слово фразы (для подсветки)
  return stem[0] === "=" ? word === stem.slice(1) : word.startsWith(stem);
}
// Совпадение стема в поле: фраза («витамин d») - слова подряд целиком, иначе любое слово поля.
function srchFieldHit(ws, stem) {
  if (stem.indexOf(" ") > 0) return (" " + ws.join(" ") + " ").includes(" " + stem + " ");
  return ws.some((x) => srchStemHit(x, stem));
}
// Слово запроса -> тема словаря (или null). Совпадение по стему темы или по её названию.
function srchTopicOf(tok) {
  for (const t of SEARCH_TOPICS) {
    for (let i = 1; i < t.length; i++) {
      const s = t[i];
      if (s.indexOf(" ") > 0) continue;   // фразы ищем парой слов в srchParse
      if (s[0] === "=") { if (tok === s.slice(1)) return t; }
      else if (tok.startsWith(s) || (tok.length >= 4 && s.startsWith(tok))) return t;
    }
  }
  return null;
}
// Расстояние Дамерау-Левенштейна (оптимальное выравнивание строк), для опечаток.
function srchDist(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) { d[i] = [i]; }
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    const c = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

// Готовит записи: у каждой поля words по весам. items: [{ ...любые данные, f: [[текст, вес], ...] }]
function srchPrepare(items) {
  const vocab = new Set();
  for (const it of items) {
    it._f = it.f.map(([txt, w]) => { const ws = srchWords(txt); ws.forEach((x) => vocab.add(x)); return [ws, w]; });
  }
  return { items, vocab: Array.from(vocab) };
}

// Разбор запроса: [{ stems, label }], плюс fixed - исправленное слово при опечатке.
function srchParse(q, vocab) {
  const toks = srchWords(q).filter((w) => !SEARCH_STOP.has(w));
  const terms = [];
  let fixed = null;
  // «витамин d» и подобное: пробуем пару слов целиком как тему
  for (let i = 0; i < toks.length; i++) {
    let tok = toks[i];
    let topic = srchTopicOf(tok);
    // «витамин d», «витамин д3», «витамин b12»: пара слов = одна тема
    if (tok === "витамин" && toks[i + 1] && /^(d|д|d3|д3|b12|в12|б12)$/.test(toks[i + 1])) {
      const vt = SEARCH_TOPICS.find((x) => x[0] === (/12$/.test(toks[i + 1]) ? "b12" : "витамин d"));
      terms.push({ stems: vt.slice(1), label: tok + " " + toks[i + 1] }); i++; continue;
    }
    // direct - само слово запроса: совпадение им самим поднимаем выше совпадения по синониму темы
    if (topic) { terms.push({ stems: topic.slice(1), direct: srchStem(tok), label: tok }); continue; }
    const st = srchStem(tok);
    const hit = vocab.some((w) => w.startsWith(st));
    if (hit || st.length < 5) { terms.push({ stems: [st], label: tok }); continue; }
    // Опечатка: ближайшие слова словаря по началу той же длины (±1)
    const lim = st.length >= 8 ? 2 : 1;
    const near = new Set();
    for (const w of vocab) {
      for (const L of [st.length - 1, st.length, st.length + 1]) {
        if (w.length < L) continue;
        if (srchDist(st, w.slice(0, L)) <= lim) { near.add(w.slice(0, L)); break; }
      }
    }
    if (near.size) {
      // исправленное слово тоже проверяем по словарю тем: «феритин» -> «ферритин» -> тема «железо»
      const best = Array.from(near).sort((a, b) => srchDist(st, a) - srchDist(st, b))[0];
      const t2 = srchTopicOf(best);
      terms.push({ stems: t2 ? t2.slice(1) : Array.from(near), label: tok });
      fixed = fixed || best;
    } else terms.push({ stems: [st], label: tok });
  }
  return { terms, fixed };
}

// Поиск: каждое слово запроса обязано совпасть хотя бы в одном поле. Очки: сумма лучших весов.
function srchRun(prep, q) {
  const { terms, fixed } = srchParse(q, prep.vocab);
  if (!terms.length) return { hits: [], fixed: null };
  const hits = [];
  for (const it of prep.items) {
    let score = 0, ok = true;
    for (const t of terms) {
      let best = 0;
      let direct = false;
      for (const [ws, w] of it._f) {
        if (w > best && t.stems.some((s) => srchFieldHit(ws, s))) best = w;
        if (t.direct && w >= 2 && ws.some((x) => x.startsWith(t.direct))) direct = true;
      }
      if (!best) { ok = false; break; }
      score += best + (direct ? 0.5 : 0);
    }
    if (ok) hits.push({ it, score });
  }
  hits.sort((a, b) => b.score - a.score || (a.it.order || 0) - (b.it.order || 0));
  return { hits, fixed };
}


// ----- экран поиска -----
// Оглавление приходит из функции search (GET): спринты, дни (название, подзаголовок), PDF, уроки курса.
// Одно на гостью и подписчицу, тексты дней и расшифровки в нём НЕ лежат. Не ответила - ищем по тому,
// что уже есть: у подписчицы get-home (все дни), у гостьи снимок витрины (первые дни каждого спринта).
// Журнал (POST search): итог набора через 1.5 с тишины, Enter или нажатие на тему; повтор того же не пишем.
// Подписчица ходит по стеку navTo("search"), гостья - по якорю #search (scPushView), как день и касса.
const SEARCH_URL = SUPABASE_URL + "/functions/v1/search";
const SEARCH_RECENT_KEY = "irena_search_recent";
const SEARCH_PAGE = 5;            // строк в группе до «Ещё N»
// Практики и тренировки статичны (как витрина SC_TOOLS). kw - скрытые слова для поиска по теме.
// app - ключ MINI_APPS у подписчицы; без него открывается Студия целиком.
const SEARCH_PRACTICES = [
  { t: "Глубокий сон", sub: "ночная медитация, 15 мин", app: "sleep", kw: "сон засыпание" },
  { t: "Глубокое расслабление", sub: "дневная медитация, 15 мин", app: "meditation", kw: "расслабление стресс" },
  { t: "Внутреннее спокойствие", sub: "медитация от тревожности, 19 мин", app: "anxiety", kw: "тревога стресс" },
  { t: "Медитация «Один день»", sub: "ценность момента, 25 мин", app: "oneday", kw: "медитация" },
  { t: "Дыхание 4·7·8", sub: "на сон и при тревоге", kw: "дыхание сон тревога" },
  { t: "Дыхание 4·4·6", sub: "для дня и фокуса", app: "breathing446", kw: "дыхание стресс тревога" },
  { t: "Медитация стройности", sub: "медитация, 17 мин", kw: "вес стройность" },
  { t: "Идеальная реальность", sub: "визуализация, 25 мин", kw: "медитация" },
  { t: "Горит внутри", sub: "активная медитация, 16 мин", kw: "энергия медитация" },
  { t: "Детская медитация", sub: "для детей 7-12 лет, 20 мин", kw: "дети медитация" },
  { t: "Митохондрии", sub: "медитация для детей 7-12 лет, 23 мин", kw: "дети энергия митохондрии" },
  { t: "Мне можно всё", sub: "медитация про желания, 14 мин + музыка для сна", kw: "подарки желания изобилие сон медитация" },
  { t: "Медитация счастливых отношений", sub: "медитация", kw: "отношения" },
  { t: "Настройка на день", sub: "медитация", kw: "утро медитация" },
  { t: "Отпускание контроля", sub: "медитация", kw: "контроль тревога" },
  { t: "Медитация чувственности", sub: "медитация", kw: "чувственность отношения" },
];
const SEARCH_TRAININGS = [
  { t: "Женское тело", sub: "7 тренировок: плоский живот и тазовое дно", app: "workout", kw: "живот диастаз тазовое дно тренировка" },
  { t: "Биохакинг ягодиц", sub: "10 тренировок и 20 разборов техники", app: "glutes", kw: "ягодицы тренировка" },
];
const SEARCH_GROUPS = [
  ["sprint", "Спринт"], ["day", "Дни спринтов"], ["episodes", "Отдельные выпуски"], ["handbook", "Справочники"],
  ["practice", "Медитации и дыхание"], ["training", "Тренировки"], ["course", "Курс «Игра в долгую»"], ["pdf", "PDF"],
];
let srchIndex = null;             // ответ функции на сессию
let srchIndexP = null;
let srchPrepKey = "";             // для кого собраны записи: "g" гостья / "m" подписчица, + есть ли оглавление
let srchPrep = null;
let srchQuery = "";
let srchMore = {};                // раскрытые группы
let srchLogTimer = null;
let srchLastLogged = "";
let srchLastCount = 0;

function srchGuest() { return !homeData; }

async function srchLoadIndex() {
  if (srchIndex) return srchIndex;
  if (!srchIndexP) {
    srchIndexP = (async () => {
      const r = await sbFetch(SEARCH_URL, { method: "GET" }, { retry: true });
      if (r.state === "ok" && r.data && r.data.ok) srchIndex = r.data;
      srchIndexP = null;
      return srchIndex;
    })();
  }
  return srchIndexP;
}

// Записи для поиска. Поле f: [текст, вес]; вес 3 - название, 2 - подзаголовок, 1 - скрытые слова.
function srchBuild() {
  const guest = srchGuest();
  const key = (guest ? "g" : "m") + (srchIndex ? "1" : "0");
  if (srchPrep && srchPrepKey === key) return srchPrep;
  const items = [];
  let order = 0;
  const sprintsById = {};
  if (srchIndex) {
    for (const s of srchIndex.sprints || []) sprintsById[s.id] = { id: s.id, title: s.t, cover_slug: s.c, kind: s.k };
    for (const s of Object.values(sprintsById)) {
      if (s.kind === "sprint") items.push({ type: "sprint", id: s.id, title: s.title, sp: s, order: order++, f: [[s.title, 3]] });
    }
    for (const d of srchIndex.days || []) {
      const sp = sprintsById[d.s]; if (!sp) continue;
      const type = sp.kind === "episodes" ? "episodes" : sp.kind === "handbook" ? "handbook" : "day";
      items.push({ type, id: d.id, n: d.n, title: d.t, sub: d.st, free: d.f, audio: d.a, sp, order: order++, f: [[d.t, 3], [d.st, 2]] });
    }
    for (const p of srchIndex.pdfs || []) {
      const d = (srchIndex.days || []).find((x) => x.id === p.d);
      const sp = d && sprintsById[d.s];
      items.push({ type: "pdf", id: p.d, title: p.t, sp, free: !!(d && d.f), order: order++, f: [[p.t, 3]] });
    }
    for (const t of srchIndex.course || []) items.push({ type: "course", title: t, order: order++, f: [[t, 3]] });
  } else if (!guest) {
    for (const s of homeSprints(homeData)) {
      const sp = { id: s.id, title: s.title, cover_slug: s.cover_slug, kind: s.kind || "sprint" };
      if (sp.kind === "sprint") items.push({ type: "sprint", id: s.id, title: s.title, sp, order: order++, f: [[s.title, 3]] });
      const type = sp.kind === "episodes" ? "episodes" : sp.kind === "handbook" ? "handbook" : "day";
      for (const d of s.days || []) items.push({ type, id: d.id, n: d.day_number, title: d.title || "", sub: d.subtitle || "", sp, order: order++, f: [[d.title, 3], [d.subtitle, 2]] });
    }
  } else {
    for (const s of scSprints()) {
      const sp = { id: s.id, title: s.title, cover_slug: s.cover_slug, kind: "sprint" };
      items.push({ type: "sprint", id: s.id, title: s.title, sp, order: order++, f: [[s.title, 3]] });
      const free = new Set((s.free_days || []).map((x) => x.day_number));
      for (const d of s.days_preview || []) {
        const fd = (s.free_days || []).find((x) => x.day_number === d.day_number);
        items.push({ type: "day", id: fd ? fd.id : null, n: d.day_number, title: d.title || "", sub: "", sp, free: free.has(d.day_number), order: order++, f: [[d.title, 3]] });
      }
    }
  }
  SEARCH_PRACTICES.forEach((p) => items.push({ type: "practice", title: p.t, sub: p.sub, app: p.app, order: order++, f: [[p.t, 3], [p.sub, 2], [p.kw, 1]] }));
  SEARCH_TRAININGS.forEach((p) => items.push({ type: "training", title: p.t, sub: p.sub, app: p.app, order: order++, f: [[p.t, 3], [p.sub, 2], [p.kw, 1]] }));
  srchPrep = srchPrepare(items);
  srchPrepKey = key;
  return srchPrep;
}

// Недавние запросы: localStorage может быть недоступен (приватный режим, переполнение) - тогда без них.
function srchRecent() {
  try { const a = JSON.parse(localStorage.getItem(SEARCH_RECENT_KEY) || "[]"); return Array.isArray(a) ? a.filter((x) => typeof x === "string").slice(0, 5) : []; }
  catch (e) { return []; }
}
function srchRemember(q) {
  try {
    const a = [q].concat(srchRecent().filter((x) => x !== q)).slice(0, 5);
    localStorage.setItem(SEARCH_RECENT_KEY, JSON.stringify(a));
  } catch (e) {}
}

function srchLog(q, n) {
  q = srchNorm(q).slice(0, 100);
  if (q.length < 2 || q === srchLastLogged) return;
  srchLastLogged = q;
  if (n > 0) srchRemember(q);
  try {
    fetch(routeUrl(SEARCH_URL), {
      method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ q, n, g: srchGuest() }),
    }).catch(() => {});
  } catch (e) {}
}
function srchLogSoon() {
  clearTimeout(srchLogTimer);
  const q = srchQuery, n = srchLastCount;
  srchLogTimer = setTimeout(() => srchLog(q, n), 1500);
}
function srchLogNow() {
  clearTimeout(srchLogTimer);
  srchLog(srchQuery, srchLastCount);
}

// Темы-подсказки: только те, по которым прямо сейчас есть результаты.
function srchLiveTopics(list, skip) {
  const prep = srchBuild();
  return list.filter((t) => t !== skip && srchRun(prep, t).hits.length > 0);
}

function srchChips(words) {
  return '<div class="srch-chips">' + words.map((w) =>
    '<button type="button" class="srch-chip" data-srch-q="' + escapeHtml(w) + '">' + escapeHtml(w) + "</button>").join("") + "</div>";
}

function srchIcon(it, done) {
  if (srchGuest() && !it.free && it.type !== "sprint") return '<i class="ti ti-lock"></i>';
  if (done) return '<i class="ti ti-check"></i>';
  if (it.type === "pdf") return '<i class="ti ti-file-type-pdf"></i>';
  if (it.type === "practice") return '<i class="ti ti-moon"></i>';
  if (it.type === "training") return '<i class="ti ti-barbell"></i>';
  if (it.type === "course") return '<i class="ti ti-player-play"></i>';
  if (it.type === "handbook") return '<i class="ti ti-books"></i>';
  return '<i class="ti ti-headphones"></i>';
}

// Подсветка совпавших слов в строке (по тем же стемам, что искали).
function srchMark(text, terms) {
  const src = String(text || "");
  return src.split(/(\s+)/).map((w) => {
    const n = srchNorm(w);
    const hit = n && n.split(" ").some((x) => terms.some((t) => t.stems.some((s) => srchStemHit(x, s))));
    return hit ? "<mark>" + escapeHtml(w) + "</mark>" : escapeHtml(w);
  }).join("");
}

function srchKicker(it) {
  if (it.type === "practice") return "Расслабление";
  if (it.type === "training") return "Тренировки";
  if (it.type === "course") return "Игра в долгую";
  if (it.type === "pdf") return it.sp ? it.sp.title : "PDF";
  const sp = it.sp ? (it.sp.kind === "handbook" ? it.sp.title.replace(/^Справочник:\s*/i, "Справочник · ") : it.sp.title) : "";
  if (it.type === "handbook") return sp;
  if (it.type === "episodes") return sp + (it.n ? " · выпуск " + it.n : "");
  return sp + (it.n != null ? " · день " + it.n : "");
}

function srchRender() {
  const box = document.getElementById("srch-body");
  if (!box) return;
  const q = srchQuery.trim();
  const clr = document.getElementById("srch-clear"); if (clr) clr.hidden = !q;
  if (srchNorm(q).length < 2) {
    srchLastCount = 0;
    const recent = srchRecent();
    box.innerHTML =
      '<div class="srch-h">Популярные темы</div>' + srchChips(srchLiveTopics(SEARCH_POPULAR)) +
      (recent.length ? '<div class="srch-h">Ты недавно искала</div>' + srchChips(recent) : "") +
      '<p class="srch-note">Ищем по названиям спринтов, выпусков, справочников, PDF, медитаций и уроков курса «Игра в долгую».</p>';
    return;
  }
  const prep = srchBuild();
  const { hits, fixed } = srchRun(prep, q);
  const terms = srchParse(q, prep.vocab).terms;
  srchLastCount = hits.length;
  if (!hits.length) {
    const g = srchGuest();
    box.innerHTML =
      '<div class="srch-empty"><div class="srch-empty-ic"><i class="ti ti-search"></i></div>' +
      "<h2>Пока ничего не нашлось</h2>" +
      "<p>По «" + escapeHtml(q) + "» в названиях выпусков пока ничего нет. Мы видим, что ищут, и подскажем Ирене эту тему.</p></div>" +
      '<div class="srch-cta" id="srch-pod" role="button">' +
      '<img src="icons/podruzhka-card.png?v=1" alt="" width="48" height="48">' +
      "<div><b>Спросить ИИ-подружку</b><span>" + (g ? "в подписке · подскажет, с чего начать" : "она подскажет, с чего начать") + "</span></div>" +
      '<i class="ti ' + (g ? "ti-lock" : "ti-chevron-right") + '"></i></div>' +
      '<div class="srch-h">Попробуй другие темы</div>' + srchChips(srchLiveTopics(SEARCH_POPULAR).slice(0, 6));
    return;
  }
  const completed = new Set((homeData && homeData.progress && homeData.progress.completed_day_ids) || []);
  const by = {};
  hits.forEach((h) => { (by[h.it.type] = by[h.it.type] || []).push(h.it); });
  const parts = [];
  const groups = SEARCH_GROUPS.filter(([k]) => by[k]);
  parts.push('<div class="srch-count">Нашлось ' + hits.length + (fixed ? " · показываем «" + escapeHtml(fixed) + "»" : "") + "</div>");
  for (const [k, label] of groups) {
    const list = by[k];
    const shown = srchMore[k] ? list : list.slice(0, SEARCH_PAGE);
    parts.push('<div class="srch-h">' + label + "</div>");
    for (const it of shown) {
      const idx = prep.items.indexOf(it);
      if (k === "sprint") {
        const total = (srchIndex ? (srchIndex.days || []).filter((d) => d.s === it.id).length : 0);
        const doneN = srchIndex && !srchGuest() ? (srchIndex.days || []).filter((d) => d.s === it.id && completed.has(d.id)).length : 0;
        parts.push('<div class="srch-sprint" data-srch-i="' + idx + '" role="button">' +
          '<div class="srch-cov" data-cover="' + escapeHtml(it.sp.cover_slug || "") + '"' +
          (it.sp.cover_slug ? ' style="background-image:url(\'covers/' + encodeURIComponent(it.sp.cover_slug) + '-poster.webp\')"' : "") + "></div>" +
          "<div><b>" + srchMark(it.title, terms) + "</b><span>" +
          (total ? total + " " + srchPlural(total, "день", "дня", "дней") + (doneN ? " · пройдено " + doneN : "") : (srchGuest() ? "в подписке" : "")) +
          "</span></div>" + '<i class="ti ' + (srchGuest() ? "ti-lock" : "ti-chevron-right") + '"></i></div>');
        continue;
      }
      const done = it.id && completed.has(it.id) && (k === "day" || k === "episodes" || k === "handbook");
      parts.push('<div class="sprint-day srch-row' + (done ? " done-day" : "") + '" data-srch-i="' + idx + '" role="button">' +
        '<div class="sprint-day-ic">' + srchIcon(it, done) + "</div>" +
        '<div class="sprint-day-main"><div class="sprint-day-num">' + escapeHtml(srchKicker(it)) + "</div>" +
        '<div class="sprint-day-title">' + srchMark(dayShortTitle(it.title), terms) + "</div>" +
        (it.sub ? '<div class="sprint-day-sub">' + srchMark(it.sub, terms) + "</div>" : "") + "</div></div>");
    }
    if (!srchMore[k] && list.length > SEARCH_PAGE) {
      const rest = list.length - SEARCH_PAGE;
      parts.push('<button type="button" class="srch-more" data-srch-more="' + k + '">Ещё ' + rest + " ›</button>");
    }
  }
  box.innerHTML = parts.join("");
}

function srchPlural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

// Открыть экран. fromHistory - пришли «назад» браузером (у гостьи), кадр истории не ставим.
function openSearch(fromHistory) {
  const guest = srchGuest();
  if (guest) {
    if (!fromHistory) scPushView("search");
    // Прячем всё, откуда гостья могла прийти «назад» браузером: день, касса, урок (как showShowcase).
    hidePayFlowExtra();
    els.viewHome.hidden = true;
    els.viewCheckout.hidden = true;
    if (els.viewLavaReturn) els.viewLavaReturn.hidden = true;
    els.viewPassword.hidden = true;
    els.viewAccess.hidden = true;
    const vday = document.getElementById("view-day"); if (vday) vday.hidden = true;
    hideEntryViews();
    const sheet = document.getElementById("lock-sheet"); if (sheet) sheet.hidden = true;
  } else {
    hideContentViews();
  }
  const v = document.getElementById("view-search");
  if (v) v.hidden = false;
  const inp = document.getElementById("srch-input");
  if (inp && inp.value !== srchQuery) inp.value = srchQuery;
  srchRender();
  window.scrollTo(0, 0);
  // Свежий заход (не «назад» из выпуска): поле в фокус, клавиатура сразу.
  if (!fromHistory && inp && !srchQuery) { try { inp.focus(); } catch (e) {} }
  srchLoadIndex().then(() => { if (v && !v.hidden) srchRender(); });
}
function hideSearchView() { const v = document.getElementById("view-search"); if (v) v.hidden = true; }

// Нажатие на результат.
function srchOpen(it, el) {
  srchLogNow();
  const guest = srchGuest();
  if (!guest) {
    if (it.type === "sprint") { navTo("sprint", it.id); return; }
    if (it.type === "practice" || it.type === "training") { openMiniApp(it.app || "relax", el, { ret: "https://app.irenabio.com/" }); return; }
    if (it.type === "course") { openMiniApp("dolgaya", el); return; }
    if (it.id) navTo("day", it.id);
    return;
  }
  // Гостья: бесплатное открываем, остальное - та же шторка с замком, что на витрине, из неё касса.
  if (it.free && it.id) { openFreeDay(it.id); return; }
  if (it.type === "course") { openUrok(); return; }
  if (it.type === "practice" || it.type === "training") {
    const t = SC_TOOLS.find((x) => x.key === (it.type === "practice" ? "relax" : "trainings"));
    if (t) { openLockSheet("tool", t); return; }
  }
  if (it.type === "handbook" || (it.sp && it.sp.kind === "handbook")) { openLockSheet("handbook"); return; }
  const s = it.sp && scSprints().find((x) => x.id === it.sp.id);
  if (s) { openLockSheet("sprint", s); return; }
  scGoCheckout("search");   // «Отдельные выпуски»: своей шторки у гостьи нет, сразу касса
}

(function wireSearch() {
  const go = (e) => { if (e.target.closest("[data-srch-open]")) { e.preventDefault(); if (homeData) navTo("search"); else openSearch(); } };
  const home = document.getElementById("view-home"); if (home) home.addEventListener("click", go);
  const sc = document.getElementById("view-showcase"); if (sc) sc.addEventListener("click", go, true);
  const v = document.getElementById("view-search");
  if (!v) return;
  const inp = document.getElementById("srch-input");
  if (inp) {
    inp.addEventListener("input", () => { srchQuery = inp.value.slice(0, 100); srchMore = {}; srchRender(); srchLogSoon(); });
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); srchLogNow(); try { inp.blur(); } catch (x) {} } });
  }
  v.addEventListener("click", (e) => {
    if (e.target.closest("#srch-back")) {
      srchLogNow();
      if (homeData) { navBack(); return; }
      if (location.hash === "#search") { history.back(); return; }
      hideSearchView(); showShowcase(); return;
    }
    if (e.target.closest("#srch-clear")) { srchQuery = ""; srchMore = {}; if (inp) { inp.value = ""; try { inp.focus(); } catch (x) {} } srchRender(); return; }
    const chip = e.target.closest("[data-srch-q]");
    if (chip) { srchQuery = chip.getAttribute("data-srch-q"); if (inp) inp.value = srchQuery; srchMore = {}; srchRender(); srchLogNow(); return; }
    const more = e.target.closest("[data-srch-more]");
    if (more) { srchMore[more.getAttribute("data-srch-more")] = true; srchRender(); return; }
    if (e.target.closest("#srch-pod")) {
      srchLogNow();
      if (homeData) openMiniApp("podruzhka", e.target.closest("#srch-pod")); else openLockSheet("podruzhka");
      return;
    }
    const row = e.target.closest("[data-srch-i]");
    if (row) {
      const prep = srchBuild();
      const it = prep.items[Number(row.getAttribute("data-srch-i"))];
      if (it) srchOpen(it, row);
    }
  });
})();

const NAV_VIEWS = {
  search:  function () { openSearch(); },   // поиск (04.12.2026), назад из выпуска - к тем же результатам
  handbook: function () { openHandbook("handbook"); },
  exercises: function () { openHandbook("exercises"); },
  sprints: function () { openSprints(); },
  sprint:  function (id) { openSprint(id); },
  day:     function (id) { openDay(id); },
};
let navStack = [];
function navTo(view, arg) {
  const top = navStack[navStack.length - 1];
  // повторный переход на тот же экран (напр. тап по мини-плееру на своём же дне)
  // кадр не плодит, иначе "назад" вернёт туда же
  if (!top || top.view !== view || top.arg !== arg) navStack.push({ view: view, arg: arg });
  NAV_VIEWS[view](arg);
}
function navBack() {
  navStack.pop();
  const prev = navStack[navStack.length - 1];
  if (!prev) { backToHome(); return; }
  NAV_VIEWS[prev.view](prev.arg);
}

// ЯВНЫЙ ВЫБОР СПРИНТА. Единственный писатель persons.current_sprint_id на фронте.
// Оптимистично, как markDone: плашка встаёт сразу, при неудаче откат и честная строка -
// молча "выбралось" быть не должно, женщина уйдёт с экрана в уверенности, что переехала.
(function wireSprintChoice() {
  const btn = document.getElementById("sprint-choose");
  const badge = document.getElementById("sprint-current");
  const err = document.getElementById("sprint-choose-err");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const sprintId = btn.getAttribute("data-sprint-id");
    if (!sprintId || btn.disabled) return;
    const rollback = (msg) => {
      btn.hidden = false; btn.disabled = false;
      if (badge) badge.hidden = true;
      if (err) { err.textContent = msg; err.hidden = false; }
    };
    btn.disabled = true;
    if (err) err.hidden = true;
    const token = await getToken();
    if (!token) { rollback("Не получилось - обновите страницу и попробуйте ещё раз."); return; }
    // БЕЗ автоповтора: повтор PATCH безвреден, но женщине важнее быстрый честный отказ,
    // чем 27 секунд ожидания с уже нажатой кнопкой.
    const r = await sbFetch(SET_CURRENT_SPRINT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: JSON.stringify({ sprint_id: sprintId }),
    });
    if (r.state !== "ok" || !(r.data && r.data.ok)) {
      rollback("Не сохранилось - проверьте интернет и нажмите ещё раз.");
      return;
    }
    // Подтверждено сервером: правим локальный слепок. renderHome отсюда НЕ зовём -
    // он чистит navStack и мотает страницу вверх, то есть сломал бы "назад" на экране,
    // где женщина сейчас стоит. Дом перерисуется сам при возврате (backToHome), а
    // библиотека читает homeData.current_sprint_id в момент отрисовки.
    if (homeData) homeData.current_sprint_id = sprintId;
    currentSprintId = sprintId;
    btn.hidden = true;
    if (badge) badge.hidden = false;
  });
})();

// Навигация: клики дома -> день/спринт, кнопки "назад", "пройдено" (делегирование + статичные кнопки).
(function wireNav() {
  const dayBack = document.getElementById("day-back");
  const sprintBack = document.getElementById("sprint-back");
  const sprintsBack = document.getElementById("sprints-back");
  const dayDone = document.getElementById("day-done");
  // Все три стрелки - один навык: шаг назад по стеку.
  if (dayBack) dayBack.addEventListener("click", navBack);
  if (sprintBack) sprintBack.addEventListener("click", navBack);
  if (sprintsBack) sprintsBack.addEventListener("click", navBack);
  const handbookBack = document.getElementById("handbook-back");
  if (handbookBack) handbookBack.addEventListener("click", navBack);
  if (dayDone) dayDone.addEventListener("click", markDone);
  document.addEventListener("click", (e) => {
    const cta = e.target.closest(".home-cta[data-day-id]");
    if (cta) { navTo("day", cta.getAttribute("data-day-id")); return; }
    const ctaLib = e.target.closest('.home-cta[data-go="sprints"]');   // спринт пройден целиком
    if (ctaLib) { navTo("sprints"); return; }
    const all = e.target.closest("#home-alldays");
    if (all) { navTo("sprint", currentSprintId); return; }
    // СВЕЖИЙ ВЫПУСК. Обычный navTo("day"): стек сам вернёт на главную, а текущий
    // спринт не сдвинется - его двигает ТОЛЬКО кнопка "Проходить этот спринт"
    // (persons.current_sprint_id). Отдельной ветки под отметку тоже не нужно.
    const live = e.target.closest("#home-live[data-day-id]");
    if (live) { navTo("day", live.getAttribute("data-day-id")); return; }
    const arch = e.target.closest(".t5-archive");
    if (arch) { navTo("sprints"); return; }
    const hb = e.target.closest(".t5-handbook");
    if (hb) { navTo("handbook"); return; }
    const sc = e.target.closest(".poster[data-sprint-id]");
    if (sc) { navTo("sprint", sc.getAttribute("data-sprint-id")); return; }
    const hbApp = e.target.closest(".hb-row[data-hb-app]");
    if (hbApp) { openMiniApp(hbApp.getAttribute("data-hb-app"), hbApp); return; }
    // Файл без адреса (ссылка ещё не пришла или запрос сорвался): просим заново. Окно
    // открывать здесь нельзя - после await браузер его заблокирует, нажмёт второй раз.
    // Адрес старше часа тоже не открываем: хранилище ответит отказом.
    const hbFile = e.target.closest(".hb-row[data-hb-file]");
    if (hbFile && (!hbFile.getAttribute("href") || Date.now() - hbFilesAt > HB_FILES_FRESH_MS)) {
      e.preventDefault();
      const sub = hbFile.querySelector(".sprint-day-sub");
      const was = sub ? sub.textContent : "";
      if (sub) sub.textContent = "Готовим файл…";
      signHandbookFiles().then((ok) => { if (sub) sub.textContent = ok ? "Готово, нажми ещё раз" : "Не получилось, нажми ещё раз"; setTimeout(() => { if (sub) sub.textContent = was; }, 4000); });
      return;
    }
    const sd = e.target.closest(".sprint-day[data-day-id]");
    if (sd && !sd.classList.contains("locked")) { navTo("day", sd.getAttribute("data-day-id")); return; }
  });
})();

// ВИДЕО ДНЯ ПРИ УХОДЕ С ДНЯ (13.10.2026). Экраны здесь прячутся атрибутом hidden, а
// спрятанный iframe Kinescope ИГРАЕТ ДАЛЬШЕ: звук шёл на «Упражнениях» и дома, и выключить
// его было нечем. С дня уходят минимум тремя путями (hideContentViews, showShowcase после
// «назад» браузером, scGoCheckoutFromDay), поэтому ловим не их, а сам атрибут: скрыли
// день - iframe заменяем пустым клоном (адрес в data-src); показали ТОТ ЖЕ день без
// перерисовки (возврат из кассы) - ставим новый iframe с адресом. openDay рисует блоки
// заново, ему это не мешает. Подкаст дня не задет: он играет через общий app-audio.
// ⚠️ src у ЗАГРУЖЕННОГО iframe НЕ МЕНЯТЬ (ни на about:blank, ни обратно): это навигация
// фрейма, она ложится в общую историю браузера, и «назад»/свайп на iPhone начинают листать
// фрейм вместо экранов (поймано тестом 13.10: «вперёд» переставал открывать день). Замена
// элемента целиком историю не трогает.
(function stopDayVideoOnLeave() {
  const vd = document.getElementById("view-day");
  if (!vd || typeof MutationObserver === "undefined") return;
  new MutationObserver(() => {
    vd.querySelectorAll("#day-blocks iframe").forEach((f) => {
      const n = f.cloneNode(false);
      if (vd.hidden && f.getAttribute("src")) {
        n.setAttribute("data-src", f.getAttribute("src"));
        n.removeAttribute("src");
        f.replaceWith(n);
      } else if (!vd.hidden && !f.getAttribute("src") && f.getAttribute("data-src")) {
        n.setAttribute("src", f.getAttribute("data-src"));
        n.removeAttribute("data-src");
        f.replaceWith(n);
      }
    });
  }).observe(vd, { attributes: true, attributeFilter: ["hidden"] });
})();

// Прогрев маршрута: решение должно быть готово ДО того, как женщина нажмёт "Войти",
// иначе проба ляжет в критический путь входа. Здесь, а не выше по файлу, потому что
// индикатору нужен уже инициализированный homeEls.
ensureRoute();

// Воркер путей мини-аппов (sw.js). Ставим РАНО, чтобы он успел встать до первого
// клика по плитке, но НЕ полагаемся на него: решение принимается в openMiniApp по
// navigator.serviceWorker.controller, и без воркера всё уходит по старым адресам.
// ?sw=off - выключатель на случай залипания. Он работает ВСЕГДА, потому что сам
// app.js приезжает в обход воркера (см. правило в sw.js и CLAUDE.md).
if ("serviceWorker" in navigator) {
  // На localhost (превью) воркер снимаем: файлы приложения он и так не трогает,
  // а проксирование путей мини-аппов при отладке только путает.
  const localPreview = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (localPreview || location.search.indexOf("sw=off") >= 0) {
    navigator.serviceWorker.getRegistrations()
      .then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
  } else {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

// ?paid=1&order=X при живой сессии (18.10.2026, живая проверка): в браузере жила сессия
// ДРУГОЙ почты, и ссылка на новый заказ открыла чужой дом, экрана пароля не было. Сверяем
// почту сессии с почтой заказа: другая - выходим и ведём на пароль заказа X; та же или
// заказ не прочитался - как раньше (дом, экран пароля запасным путём).
async function paidWithSession(order) {
  // Заказ, с которым ушло платить ЭТО устройство: окно после оплаты. Старая ссылка, ручной доступ: как раньше.
  const t = readPayTry();
  if (t && t.order === order && !isGrantOrder(order)) { track("paid_return", order, true); payBackCheck(order); return; }
  let mine = "";
  try { const { data } = await sb.auth.getSession(); mine = normalizeEmail((data && data.session && data.session.user && data.session.user.email) || ""); } catch (e) {}
  const r = await sbFetch(RESOLVE_ORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderReference: order }),
  }, { retry: true });
  const theirs = r.state === "ok" && r.data && r.data.ok ? normalizeEmail(r.data.email || "") : "";
  if (theirs) trackPaid();
  if (mine && theirs && mine !== theirs) {
    try { await sb.auth.signOut(); } catch (e) {}
    enterPaymentReturn(order);
    return;
  }
  routeHomeOrCheckout({ paidFallback: () => enterPaymentReturn(order) });
}

// ===== ПОСЛЕ ОПЛАТЫ, ЕСЛИ ОНА ВОШЛА (28.12.2026) =====
// Три исхода: «Подписка продлена», касса «Оплата не прошла», «Оплата ещё обрабатывается». Раньше вошедшая при любом
// исходе молча попадала на главную. Пароль не просим. Гостья идёт прежним путём (enterPaymentReturn, showPayWait).
const PAID_SEEN_KEY = "irenabio_paid_seen";   // окно один раз на заказ
function paidSeen(order) { try { return JSON.parse(localStorage.getItem(PAID_SEEN_KEY) || "[]").includes(order); } catch (e) { return false; } }
function markPaidSeen(order) {
  try {
    const a = JSON.parse(localStorage.getItem(PAID_SEEN_KEY) || "[]");
    if (order && !a.includes(order)) localStorage.setItem(PAID_SEEN_KEY, JSON.stringify(a.concat(order).slice(-20)));
  } catch (e) {}
}
const PAY_BACK_WAITS = [0, 3000, 4000, 5000, 6000, 8000, 10000, 11000, 13000];   // минута, 9 запросов: сервер пускает 10 в минуту
const PAY_BACK_OK_IC = '<svg class="pb-ic" viewBox="0 0 76 76" aria-hidden="true"><circle cx="38" cy="38" r="38" fill="#3FA96B"/>' +
  '<path d="M23 39.5l10.5 10.5L54 28.5" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PAY_BACK_LATE_IC = '<svg class="pb-ic" viewBox="0 0 76 76" aria-hidden="true"><circle cx="38" cy="38" r="38" fill="#6B4A85"/>' +
  '<path d="M38 21v18l11 7" fill="none" stroke="#fff" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function payBackOpen() { const el = document.getElementById("pay-back-win"); return !!el && !el.hidden; }
function payBackClose() {
  if (!payBackOpen()) return;
  document.getElementById("pay-back-win").hidden = true;
  document.body.classList.remove("pf-lock");
}
// kind: wait | ok | late. until - valid_until из базы, без 3 дней отсрочки, день по Варшаве, как у сервера.
function payBackWin(kind, until) {
  let el = document.getElementById("pay-back-win");
  if (!el) {
    el = document.createElement("div");
    el.id = "pay-back-win"; el.hidden = true;
    document.body.appendChild(el);
    el.addEventListener("keydown", (e) => { if (e.key === "Tab") { e.preventDefault(); const b = el.querySelector("button"); if (b) b.focus(); } });
  }
  closePayFail();
  const d = new Date(until || NaN);
  const day = isNaN(d.getTime()) ? "" : d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "Europe/Warsaw" });
  const v = {
    wait: ['<div class="wait-dots" aria-hidden="true"><span></span><span></span><span></span></div>', "Проверяем оплату…", "Обычно это занимает до минуты", ""],
    ok: [PAY_BACK_OK_IC, "Подписка продлена", "Доступ открыт" + (day ? " до <b>" + escapeHtml(day) + "</b>" : "") + ". Спасибо, что ты с\u00A0нами\u00A0💜", "Продолжить"],
    late: [PAY_BACK_LATE_IC, "Оплата ещё обрабатывается", "Второй раз платить не\u00A0нужно, доступ обновится сам", "Понятно"],
  }[kind];
  el.className = "pf pb is-" + kind;
  el.innerHTML = '<div class="pf-panel" role="dialog" aria-modal="true" aria-labelledby="pb-title" aria-describedby="pb-text" tabindex="-1">' + v[0] +
    '<h2 id="pb-title">' + v[1] + '</h2><p class="pf-text" id="pb-text">' + v[2] + '</p>' +
    (v[3] ? '<button type="button" class="sub-primary" id="pb-go">' + v[3] + '</button>' : "") + '</div>';
  const b = el.querySelector("#pb-go");
  if (b) b.addEventListener("click", payBackClose);
  el.hidden = false;
  document.body.classList.add("pf-lock");
  el.querySelector(".pf-panel").focus({ preventScroll: true });
}
// Опрос до минуты. Отказ верим со второго раза подряд: она могла тут же заплатить другой картой, и ответ об этом ещё едет.
async function payBackCheck(order) {
  if (paidSeen(order)) { stripPaidParams(); clearLavaReturn(); routeHomeOrCheckout(); return; }
  const t = readPayTry() || {};
  hideEntryViews();   // под окном не должно быть «Вход в приложение»
  if (siteHeader) siteHeader.hidden = true;
  if (siteFooter) siteFooter.hidden = true;
  payBackWin("wait");
  let no = 0;
  for (const ms of PAY_BACK_WAITS) {
    if (ms) await sleep(ms);
    const got = await checkPaidOnce(order);
    if (got) { payBackPaid(order, got.email, t.method); return; }
    no = lastUnpaidDeclined ? no + 1 : 0;
    if (no > 1) {
      payBackFail("wfp", "wfp_unpaid", { order, email: t.email || "", wallet: lastUnpaidWallet, blocked: lastUnpaidBlocked }, "");
      watchOrder(order, t.method);
      return;
    }
  }
  payBackLate(order, t.method);
}
async function payBackPaid(order, email, method) {
  const mine = normalizeEmail(await sessionEmail());
  if (mine && mine !== normalizeEmail(email)) {   // в браузере чужой вход: как в paidWithSession
    payBackClose(); coMember = coCard = false;
    try { await sb.auth.signOut(); } catch (e) {}
    enterPaymentReturn(order);
    return;
  }
  trackPaid(method); ymPurchase(order); clearLavaReturn();
  payBackHome(order, 0);
}
function payBackHome(order, n) {
  const pw = () => { payBackClose(); enterPaymentReturn(order); };   // вход протух: прежний путь гостьи
  routeHomeOrCheckout({ paidFallback: pw, after: async (where) => {
    if (where === "home") {
      for (let i = 0; i < 3 && homeData.status === "grace"; i++) { await sleep(2000); await refreshHomeQuiet(); }
      payBackDone(order);
      return;
    }
    if (n > 2) { if (where === "no_account") pw(); else payBackLate(order); return; }
    if (where === "no_account") await payBackAttach(order);   // вход есть, а к оплатившей не привязан
    await sleep(2000);
    payBackHome(order, n + 1);
  } });
}
async function payBackAttach(order) {
  const token = await getToken();
  if (token) await sbFetch(ATTACH_IDENTITY_URL, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
    body: JSON.stringify({ orderReference: order }) });
}
function payBackDone(order) {
  markPaidSeen(order); clearPayTry();
  payBackWin("ok", homeData && homeData.status !== "grace" ? homeData.valid_until : null);
}
// Отказ: сначала дом (он стирает метку попытки, поэтому возвращаем её), потом касса «Оплата не прошла», «Назад» ведёт на дом.
function payBackFail(method, why, extra, msg) {
  const prev = readPayTry();
  const mark = () => {
    payBackClose(); stripPaidParams();
    try { if (prev) localStorage.setItem(PAY_TRY_KEY, JSON.stringify(prev)); } catch (e) {}
    markPayTry(method, why, extra);
  };
  const say = () => { if (msg && !coFailState()) showFormError(msg); };
  routeHomeOrCheckout({ paidFallback: () => { mark(); scGoCheckout(why); say(); }, after: (where) => {
    mark();
    if (where === "expired") subStandalone = true;
    checkoutBackTo = where === "home" ? "home" : where === "expired" ? "subscription" : null;
    showCheckout(); say();
  } });
}
function payBackLate(order, method) {
  routeHomeOrCheckout({ paidFallback: () => { payBackClose(); enterPaymentReturn(order); }, after: (where) => {
    if (where !== "home") openSubscription({ standalone: true });
    payBackWin("late");
    watchOrder(order, method);
  } });
}
// Тихо ждём ответа кассы ещё 15 минут: вернулась руками, оплата обрабатывается или после отказа прошла другая карта.
let watchedOrder = "";
async function watchOrder(order, method, first) {
  if (watchedOrder === order) return;
  watchedOrder = order;
  const end = Date.now() + PAY_WAIT_MS;
  let ms = first || 10000;
  while (Date.now() < end && watchedOrder === order) {
    await sleep(ms);
    ms = Math.min(60000, Math.max(6000, ms * 1.5));
    if (paidSeen(order) || !hasStoredSession()) break;
    if (document.hidden || coPay || mediaBusy() || document.querySelector(".sheet:not([hidden])")) continue;
    const got = await checkPaidOnce(order);
    if (!got || coPay) continue;
    if (!homeData || !els.viewCheckout.hidden) { payBackPaid(order, got.email, method); break; }
    if (normalizeEmail(got.email) !== normalizeEmail(await sessionEmail())) break;   // заказ на другую почту
    await refreshHomeQuiet();
    if (homeData.status === "grace") continue;
    trackPaid(method); ymPurchase(order); clearLavaReturn();
    payBackDone(order);
    break;
  }
  if (watchedOrder === order) watchedOrder = "";
}
// Ушла платить с этого устройства и вернулась сама, мимо адреса возврата.
function watchTry(t) {
  t = t || readPayTry();
  if (t && t.order && Date.now() - t.ts < PAY_WAIT_MS && !paidSeen(t.order)) watchOrder(t.order, t.method, 1500);
}

// ?goal=<id> с лендинга irenabio.com (24.10.2026): витрина гостьи открывается сразу на нужном.
// Подписчица и протухший вход по такой ссылке идут прежним путём (дом / витрина без шторки).
// deficits - шторка Справочников (анализы, добавки), она есть у гостьи с 05.10; неизвестное
// значение - просто витрина. Метку снимаем из адреса при первом
// чтении (src и utm остаются): иначе перезагрузка снова открывала бы шторку или урок.
// love обрабатывает бут (урок без витрины под ним, как #urok).
// glutes (25.10.2026) - шторка программы «Биохакинг ягодиц», а если её на витрине нет,
// шторка «Тренировки» (GOAL_TOOL_FALLBACK). youth (26.10.2026) - «Омоложение изнутри».
// calm (29.10.2026) - программа сна, как sleep: раньше вёл в шторку медитаций, а у бесплатного
// «Одного дня» на первом экране «не делай в период острого стресса, тревожности». Метка calm
// остаётся отдельной, чтобы в отчётах эти женщины не смешались с пришедшими по sleep.
// calm (31.10.2026) - программа «Анти-хаос», как weight ведёт в «Основы питания». Бесплатных
// дней у «Анти-хаоса» нет, кнопка на лендинге для calm - «Посмотреть программу».
// oneday (30.10.2026) - шторка «Медитации», первым в ней пробный «Один день» (/oneday-demo/).
const GOAL_SPRINT = { sleep: "sleep", calm: "antichaos", weight: "nutrition", hormones: "perimenopause", gut: "gut-body", glutes: "glutes", youth: "rejuvenation" };
const GOAL_TOOL = { body: "trainings", oneday: "relax" };
const GOAL_TOOL_FALLBACK = { glutes: "trainings" };
function scGoalTool(key) { return key && SC_TOOLS.find((t) => t.key === key); }
let scGoal;
function scTakeGoal() {
  if (scGoal !== undefined) return scGoal;
  scGoal = null;
  try {
    const u = new URL(location.href);
    scGoal = u.searchParams.get("goal");
    if (scGoal !== null) { u.searchParams.delete("goal"); history.replaceState(history.state, "", u); }
  } catch (e) {}
  return scGoal;
}
// shown - промис showShowcase: снимок уже нарисован синхронно, живой ответ ещё идёт.
async function scOpenGoal(goal, shown) {
  const tool = scGoalTool(GOAL_TOOL[goal]);
  if (tool) { openLockSheet("tool", tool); return; }
  if (goal === "deficits") { openLockSheet("handbook"); return; }
  const slug = GOAL_SPRINT[goal];
  if (!slug) return;
  const find = () => scSprints().find((x) => x.cover_slug === slug);
  let s = find();
  if (!s) { await shown; s = find(); }   // снимка не было: ждём живой ответ
  const v = document.getElementById("view-showcase");
  if (!v || v.hidden) return;   // за время ожидания могла уйти с витрины
  if (s) { openLockSheet("sprint", s); return; }
  const fallback = scGoalTool(GOAL_TOOL_FALLBACK[goal]);
  if (fallback) openLockSheet("tool", fallback);
}

// --- старт: ветвление возврат-после-оплаты / дом / чекаут ---
const startParams = new URLSearchParams(location.search);
// Возврат с Lava по адресу возврата (?lava=ok|fail|cancel). Метку снимаем сразу: адрес
// остаётся в истории и открывался бы снова.
const lavaBack = startParams.get("lava");
if (lavaBack) {
  try { const u = new URL(location.href); u.searchParams.delete("lava"); history.replaceState(history.state, "", u); } catch (e) {}
}
// Возврат с Tribute (?tribute=ok|fail&order=trb_..., create-tribute-order, 11.10.2026). Метки
// снимаем сразу по той же причине. Номер заказа принимаем только нашего вида.
const tributeBack = startParams.get("tribute");
const tributeOrder = /^trb_[0-9a-f]{24}$/.test(startParams.get("order") || "") ? startParams.get("order") : "";
if (tributeBack) {
  try { const u = new URL(location.href); u.searchParams.delete("tribute"); u.searchParams.delete("order"); history.replaceState(history.state, "", u); } catch (e) {}
}
// ?login=1 (18.10.2026): кнопка «Открыть в браузере» со встроенного браузера ведёт сюда, на вход.
// Метку снимаем сразу: на iPhone экран Домой запоминает текущий адрес.
const loginBack = startParams.get("login") === "1";
if (loginBack) {
  try { const u = new URL(location.href); u.searchParams.delete("login"); history.replaceState(history.state, "", u); } catch (e) {}
}
// Метка ?from=demo-<апп> в адресе ОСТАЁТСЯ (демо-копии её ставят), но на маршрут
// больше не влияет: незалогиненная в любом случае попадает на витрину. Читать её
// снова придётся, когда заведём source_tag в pending_checkouts.
paidBack = tributeBack === "ok" || lavaBack === "ok";
if (tributeBack) payReturned("tribute", tributeBack === "ok" ? "ok" : "fail");
else if (lavaBack) payReturned("lava", lavaBack);
else if (startParams.get("paid") === "1" && startParams.get("order")) payReturned(/^manual_/.test(startParams.get("order")) ? "" : "wfp", "site");
else payReturned("", "back");   // страница открылась заново в той же вкладке после ухода на оплату
if (window.__irenaResetToken) {
  // Ссылка из письма «пароль» (02.12.2026): токен уже снят из адреса в index.html.
  showNewPassword();
} else if (startParams.get("paid") === "1" && startParams.get("order")) {
  // ?paid приходит по returnUrl WayForPay, НО адрес остаётся в истории и открывается снова.
  // Поэтому сначала спрашиваем про доступ, и только если его нет - показываем экран пароля.
  // Есть сессия -> обычный маршрут (дом + чистка адреса), а экран пароля идёт запасным путём.
  // Сессии нет -> она только что оплатила, пароль ещё не задан: сразу экран пароля, без лишнего круга.
  const order = startParams.get("order");
  if (sb && hasStoredSession()) paidWithSession(order);
  else enterPaymentReturn(order);
} else if (lavaBack === "ok" && readLavaReturn()) {
  // Lava говорит "оплачено", но вебхук мог ещё не дойти: экран ожидания опрашивает сам.
  if (sb && hasStoredSession()) payBackCheck(readLavaReturn().order);
  else showPayWait();
} else if (tributeBack === "ok" && tributeOrder) {
  // Tribute возвращает с номером заказа. Вебхук приходит за секунды, но экран ожидания
  // опрашивает сам (как у Lava), поэтому опоздание вебхука не превращается в ошибку.
  track("paid_return", tributeOrder, true);
  stashLavaReturn(tributeOrder, (readLavaReturn() || {}).email || "", "tribute");
  if (sb && hasStoredSession()) payBackCheck(tributeOrder);
  else showPayWait();
} else if (sb && hasStoredSession() && (tributeBack === "fail" || lavaBack === "fail" || lavaBack === "cancel")) {
  // Отказ у вошедшей: раньше Lava молча вела на главную, а Tribute на кассу без «Назад» домой.
  const email = (readPayTry() || {}).email || "";
  if (tributeBack === "fail") payBackFail("tribute", "tribute_fail", { order: tributeOrder, email }, payRegion() === "rub" ? "" : TRIBUTE_FAIL_MSG);
  else payBackFail("lava", "lava_fail", { email }, lavaBack === "fail" ? LAVA_FAIL_MSG : LAVA_CANCEL_MSG);
} else if (tributeBack === "fail") {
  markPayTry("tribute", "tribute_fail", { order: tributeOrder, email: (readPayTry() || {}).email || "" });
  scGoCheckout();
  // вне "rub"/"by" об этом говорит заголовок «Оплата не прошла», у "rub" - строка RUB_SBP_FAIL_HINT над кнопкой
  if (!coFailState() && payRegion() !== "rub") showFormError(TRIBUTE_FAIL_MSG);
} else if ((lavaBack === "fail" || lavaBack === "cancel") && !(sb && hasStoredSession())) {
  // Отказ или отмена: туда, откуда уходила (выбор валюты), с её почтой и причиной.
  const r = readLavaReturn();
  const why = lavaBack === "fail" ? LAVA_FAIL_MSG : LAVA_CANCEL_MSG;
  markPayTry("lava", "lava_fail", { email: (readLavaReturn() || {}).email || "" });
  scGoCheckout();                       // showCheckout чистит stash: попытка закончилась
  if (payRegion() === "by") {
    // Беларусь платила Lava EUR прямо с кассы: касса уже в состоянии «Оплата не прошла» с Tribute, почта из метки.
  } else if (r && r.email) {
    els.email.value = r.email; coEmailSync();
    state.email = r.email; state.method = "lava";
    showLavaCurrency();
    const err = document.getElementById("lavacur-error");
    if (err) { err.textContent = why; err.hidden = false; }
  } else showFormError(why);
} else if (!(sb && hasStoredSession())) {
  // НЕ ЗАЛОГИНЕНА -> ВИТРИНА. Это её домашний экран, а не лендинг: те же компоненты,
  // что у подписчицы, с замками. Метка ?from=demo-<апп> больше ничего не решает -
  // женщина из демо попадает туда же, куда и пришедшая по прямой ссылке.
  //
  // Сервер про ДОСТУП тут не спрашивается вовсе (get-public не знает, кто пришёл),
  // поэтому правило «нет вердикта - нет чекаута» не задето: мы ничего не утверждаем
  // про её подписку. Сохранённый ключ может быть протухшим - тогда сюда мы не попадём,
  // а попадём в routeHomeOrCheckout, и он покажет витрину сам, уже получив отказ.
  //
  // ИСКЛЮЧЕНИЕ: ?buy=1. В демо-копии ДВЕ кнопки, и обе ставят ?from=demo-<апп>:
  // «Что ещё есть» (женщина хочет посмотреть, что внутри - ей витрина) и «Открыть
  // полный доступ» (она уже решилась - ей касса). По одной метке их не различить,
  // поэтому кнопка покупки добавляет ?buy=1, а «Что ещё есть» остаётся без неё.
  // «Назад» браузера с кассы ведёт на витрину (кадр истории в scGoCheckout). Стрелка «Назад»
  // вверху есть только у пришедших из демо: по прямой ссылке снаружи её нет (17.12.2026).
  if (startParams.get("buy") === "1" || OFFER_TOKEN) scGoCheckout(OFFER_TOKEN ? "email_promise" : buyFromTag(), !!OFFER_TOKEN || buyOutside());   // ?offer= из письма (03.12.2026)
  else if (loginBack || fromMail()) showLogin();   // ?from=mail: ссылка из нашего письма, ей нужен вход, а не шторка
  // Ручной возврат после Lava без входа. С витриной (22.09) бут сюда не смотрел, и женщина
  // после оплаты попадала на витрину вместо ожидания. Найдено 06.10.2026, живых оплат не было.
  else if (freshLavaReturn()) showPayWait();
  else if (location.hash === "#urok" || scTakeGoal() === "love") {
    // Прямая ссылка на бесплатный урок (сторис, шапка инстаграма, ?goal=love с лендинга).
    // Под урок кладём витрину основанием истории: «назад» из урока ведёт на неё, а не прочь с сайта.
    scMarkShowcase();
    openUrok();
  }
  else if (FREE_LINK) openFreeLink(FREE_LINK);
  else if (DEEP_LINK_START) openDeepLinkGuest(DEEP_LINK_START, showShowcase());   // #/relax и др.: как тап гостьи
  else scOpenGoal(scTakeGoal(), showShowcase());
} else {
  watchTry();
  routeHomeOrCheckout();                           // дом / чекаут / (stash -> экран ожидания)
}
