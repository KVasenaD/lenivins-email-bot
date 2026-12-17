const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBot } = require('./apps-script');

test('Игнорирует повреждённые события, групповые чаты и некорректные ID', () => {
  const { bot, props, calls, rows, post } = createBot();
  const parameter = { secret: props.WEBHOOK_SECRET };
  assert.equal(bot.doPost().value, '');
  assert.equal(bot.doPost({ parameter }).value, '');
  assert.equal(bot.doPost({ parameter, postData: { contents: '{broken' } }).value, '');
  post(1, 'user@example.com', 'group');
  for (const id of ['42', -1, null, 42.5, 2 ** 53]) post(id, 'user@example.com');
  for (const id of ['42', null, 42.5, 2 ** 53]) post(1, 'user@example.com', 'private', id);
  assert.equal(calls.length, 0);
  assert.equal(rows.length, 0);
});

test('Команда /start, подсказка для неверного email и сообщения без текста', () => {
  const { post, calls, rows } = createBot();
  for (const text of ['/start', '/start payload', '/START@Bot_01 hello', ' /start\nhello ']) {
    post(1, text);
    assert.match(calls.at(-1).payload.text, /Привет/);
  }
  for (const text of ['/startabc', '/start@', '/start@not-bot', '/start@bot!', 'a..b@example.com', undefined]) {
    post(2, text);
    assert.match(calls.at(-1).payload.text, /Попробуйте ещё раз/);
  }
  assert.equal(calls.length, 10);
  assert.equal(rows.length, 0);
});

test('Дописывает email как текст, расширяет лист и различает повтор доставки и новое сообщение', () => {
  const { post, rows, calls, state } = createBot();
  rows.push(['existing@example.com']);
  post(99, '  =user+tag@example.com  ');
  assert.match(calls[0].payload.text, /сохранён/);
  assert.equal(rows[1][0], "'=user+tag@example.com");
  assert.equal(rows[1][1], 'tg:99');
  assert(rows[1][2]);
  post(99, '=user+tag@example.com');
  assert.equal(rows.length, 2);
  assert.equal(calls.length, 1);
  post(9, '=user+tag@example.com');
  assert.equal(rows[2][1], 'tg:9');
  post(10, "'foo@example.org");
  assert.equal(rows[3][0], "''foo@example.org");
  assert.equal(state.maxRows, 4);
  assert(state.flushed && !state.locked);
});

test('Ошибки сервисов скрывают секреты, идентификатор таблицы и email', () => {
  const { bot, state, props, logs } = createBot();
  function safe(error) {
    for (const value of [...Object.values(props), 'private@example.org']) {
      assert(!String(error).includes(value));
    }
    return true;
  }
  for (const fail of ['network', 'http', 'invalid', 'notok']) {
    state.fail = fail;
    assert.throws(() => bot.checkWebhook(), safe);
  }
  for (const fail of ['open', 'missing']) {
    state.fail = fail;
    assert.throws(() => bot.installWebhook(), safe);
  }
  safe(JSON.stringify(logs));
});

for (const failure of ['lock', 'open', 'missing', 'find', 'write', 'flush',
  'network', 'http', 'invalid', 'notok', 'mark']) {
  test('Повторная доставка после сбоя ' + failure + ' не дублирует запись', () => {
    const { state, post, rows, calls, logs } = createBot();
    if (failure === 'find') rows.push(['existing@example.org']);
    const initial = rows.length;
    state.fail = failure;
    assert.throws(() => post(6, 'private@example.org'), {
      message: 'Не удалось обработать Telegram update 6.'
    });
    assert(!state.locked);
    const sent = ['network', 'http', 'invalid', 'notok', 'mark'].includes(failure);
    assert.equal(calls.length, sent ? 1 : 0);
    assert.equal(rows.length, initial + Number(sent || failure === 'flush'));
    assert.equal(rows[initial]?.[2], undefined);
    assert.equal(logs.length, 0);

    state.fail = null;
    post(6, 'private@example.org');
    assert.equal(rows.length, initial + 1);
    assert.equal(rows[initial][1], 'tg:6');
    assert(rows[initial][2]);
    assert(state.flushed && !state.locked);
    post(6, 'private@example.org');
    assert.equal(rows.length, initial + 1);
    assert.equal(calls.length, sent ? 2 : 1);
  });
}
