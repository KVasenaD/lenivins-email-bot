const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createBot } = require('./apps-script');

// Frozen baseline from the original validator, before switching to RegExp constructors.
function referenceEmail(input) {
  const [local, domain, extra] = input.split('@');
  const dotAtom = /^[a-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[a-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/i;
  const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,58}[a-z0-9])$/i;
  return input.length <= 254 && local.length <= 64 && domain !== undefined &&
    extra === undefined && dotAtom.test(local) && hostname.test(domain);
}

test('Шаблоны секрета, URL, HTTP-статуса и команды сохраняют исходные флаги и выражения', () => {
  const { bot } = createBot();
  const patterns = {
    WEBHOOK_SECRET_PATTERN: /^[a-f0-9]{64}$/,
    WEB_APP_URL_PATTERN: /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/,
    WEBHOOK_HTTP_STATUS_PATTERN: /wrong response from the webhook:\s*([1-5]\d\d)\b/i,
    START_COMMAND_PATTERN: /^\/start(?:@[a-z0-9_]+)?(?:\s|$)/i
  };
  for (const [name, expected] of Object.entries(patterns)) {
    const actual = vm.runInContext(name, bot);
    assert.equal(actual.source, expected.source);
    assert.equal(actual.flags, expected.flags);
  }
});

test('Валидация email совпадает с исходной на 302 184 строках', () => {
  const { bot } = createBot();
  let count = 0;
  let accepted = 0;
  function check(input, expected) {
    const actual = bot.isEmail_(input);
    if (expected !== undefined) assert.equal(actual, expected, JSON.stringify(input));
    assert.equal(actual, referenceEmail(input), JSON.stringify(input));
    count++;
    if (actual) accepted++;
  }

  for (const input of [
    'a@example.org', 'A.B+tag@ABC-1.ORG', "!#$%&'*+-/=?^_`{|}~@example.com",
    'name@xn--e1afmkfd.xn--p1ai', 'x@ex.xn--ab', 'a'.repeat(64) + '@a.co',
    'x@' + 'a'.repeat(63) + '.com', 'x@ab.' + 'a'.repeat(63)
  ]) check(input, true);

  for (const input of [
    '', '.', '@', '@a.com', 'x@', 'x', 'x@abc', 'x@a.b', 'x..y@a.co', '.x@a.co', 'x.@a.co',
    'x@y@a.co', 'x@a.co@', 'x@a..co', 'x@-a.co', 'x@a-.co', 'x@a.co.', 'x@a_b.co', 'x@a.1a',
    'x@a.xn--a', 'x@a.xn--a-', 'x@пример.рф', 'Я@a.co', 'x\\y@a.co', 'x@y.com\n', 'x@aXco',
    'a'.repeat(65) + '@a.co', 'x@' + 'a'.repeat(64) + '.co', 'x@ab.' + 'a'.repeat(64)
  ]) check(input, false);

  const prefix = 'x'.repeat(64) + '@' + 'a'.repeat(63) + '.' + 'b'.repeat(63) + '.';
  for (const length of [253, 254, 255]) {
    check(prefix + 'c'.repeat(length - prefix.length), length <= 254);
  }

  // Every UTF-16 code unit in four positions.
  for (let i = 0; i < 65536; i++) {
    const c = String.fromCharCode(i);
    check('a' + c + 'b@ex.org');
    check(c + '@ex.org');
    check('a@ex' + c + 'b.org');
    check('a@ex.c' + c + 'm');
  }

  // Keep the original seed and sequence to reproduce all 40,000 generated inputs.
  let seed = 123456;
  function random(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  }
  const chars = "abZ0*!#$%&'*+-/=?^_`{|}~@.ü \r\n\\";
  for (let i = 0; i < 20000; i++) {
    const value = Array.from({ length: random(68) }, () => chars[random(chars.length)]).join('');
    check(value + '@example.com');
    check('name@' + value + '.co');
  }
  assert.equal(count, 302184);
  assert.equal(accepted, 1339);
});
