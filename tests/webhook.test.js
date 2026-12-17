const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBot } = require('./apps-script');

test('Webhook создаёт секрет один раз, сохраняет очередь и удаляется без её очистки', () => {
  const { bot, props, calls, info, logs } = createBot();
  delete props.WEBHOOK_SECRET;
  bot.installWebhook();
  const secret = props.WEBHOOK_SECRET;
  assert.match(secret, /^[a-f0-9]{64}$/);
  assert.equal(info.url, props.WEB_APP_URL + '?secret=' + secret);
  bot.installWebhook();
  assert.equal(props.WEBHOOK_SECRET, secret);
  assert.equal(calls.length, 2);
  for (const { method, payload } of calls) {
    assert.equal(method, 'setWebhook');
    assert.deepEqual(payload.allowed_updates, ['message']);
    assert.equal(payload.max_connections, 1);
    assert(!payload.drop_pending_updates);
  }
  assert.equal(bot.checkWebhook().matchesConfiguration, true);
  bot.deleteWebhook();
  assert.equal(calls.at(-1).payload.drop_pending_updates, false);
  assert.equal(bot.checkWebhook().installed, false);
  assert(!JSON.stringify(logs).includes(secret));
});

test('Переход с пути на query, проверка HTTP 401 и отсутствие секрета в журнале и статусе', () => {
  const { bot, props, info, logs, rows } = createBot();
  const { WEB_APP_URL: base, WEBHOOK_SECRET: secret } = props;
  info.url = base + '/' + secret;
  info.pending_update_count = 7;
  info.last_error_message = 'Wrong response from the webhook: 401 Unauthorized ' + info.url;
  info.last_error_date = 100;
  const before = bot.checkWebhook();
  assert.equal(before.installed, true);
  assert.equal(before.matchesConfiguration, false);
  bot.installWebhook();
  const after = bot.checkWebhook();
  assert.equal(after.matchesConfiguration, true);
  assert.equal(after.pendingUpdateCount, 7);
  assert.equal(after.lastErrorHttpStatus, 401);
  assert.equal(after.lastErrorAt, '1970-01-01T00:01:40.000Z');
  const { searchParams } = new URL(info.url);
  bot.doPost({
    parameter: Object.fromEntries(searchParams),
    parameters: { secret: searchParams.getAll('secret') },
    postData: { contents: JSON.stringify({
      update_id: 42, message: { chat: { id: 123, type: 'private' }, text: 'test@example.org' }
    }) }
  });
  assert.equal(rows[0][1], 'tg:42');
  for (const url of [base, base + '?secret=' + '0'.repeat(64),
    info.url + '&secret=' + secret, base + '?wrong=' + secret]) {
    info.url = url;
    assert.equal(bot.checkWebhook().matchesConfiguration, false);
  }
  info.url = base + '?secret=' + secret;
  delete props.WEBHOOK_SECRET;
  assert.equal(bot.checkWebhook().matchesConfiguration, false);
  const output = JSON.stringify([logs, before, after]);
  for (const value of [base, secret, props.BOT_TOKEN]) assert(!output.includes(value));
});

test('Отклоняет неверный, отсутствующий, повторный секрет и старый путь до чтения тела', () => {
  const { bot, props, calls } = createBot();
  const secret = props.WEBHOOK_SECRET;
  let reads = 0;
  function reject(event) {
    const response = bot.doPost({
      ...event,
      get postData() { reads++; throw new Error('unexpected body access'); }
    });
    assert.equal(response.value, '');
    assert.equal(reads, 0);
  }
  for (const value of [undefined, null, 123, '', [secret], secret + '/', secret.slice(1),
    secret.slice(0, 63) + '0', '0'.repeat(64), secret.toUpperCase()]) {
    reject({ parameter: { secret: value } });
  }
  reject({});
  reject({ parameter: null });
  reject({ pathInfo: secret });
  reject({ pathInfo: secret, parameter: { secret: 'wrong' } });
  reject({ parameters: { secret: [secret] } });
  for (const values of [[secret, 'bad'], [secret, secret], ['bad', secret]]) {
    reject({ parameter: { secret: values[0] }, parameters: { secret: values } });
  }
  for (const value of ['a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), secret.toUpperCase(), secret + '\n']) {
    props.WEBHOOK_SECRET = value;
    reject({ parameter: { secret: value } });
  }
  delete props.WEBHOOK_SECRET;
  reject({ parameter: { secret } });
  assert.equal(calls.length, 0);
});

test('Установка отклоняет неверные свойства без регистрации webhook', () => {
  const { bot, props, calls, state } = createBot();
  const { WEB_APP_URL: base, WEBHOOK_SECRET: secret } = props;
  for (const value of ['a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), secret.toUpperCase(), secret + '\n']) {
    props.WEBHOOK_SECRET = value;
    assert.throws(() => bot.installWebhook(), /WEBHOOK_SECRET/);
    assert(!state.locked);
  }
  props.WEBHOOK_SECRET = secret;
  for (const url of [base + '/x', base + '?x', base.replace('https', 'http'),
    base.replace('script.google', 'scriptXgoogle'), base.replace('/exec', '/dev'),
    base.replace('com/', 'com.evil/')]) {
    props.WEB_APP_URL = url;
    assert.throws(() => bot.installWebhook(), /WEB_APP_URL/);
  }
  assert.equal(calls.length, 0);
});

test('Статус извлекает только корректные HTTP-коды', () => {
  const { bot, info } = createBot();
  for (const [message, code] of [
    ['', null], ['Wrong response from the webhook: 302 Moved Temporarily', 302],
    ['Wrong response from the webhook: 403 Forbidden', 403],
    ['wrong response from the webhook:\t500', 500],
    ['Wrong response from the webhook: 2000', null], ['Wrong response from the webhook: 601', null]
  ]) {
    info.last_error_message = message;
    assert.equal(bot.checkWebhook().lastErrorHttpStatus, code);
  }
});
