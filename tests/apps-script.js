const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const script = new vm.Script(readFileSync(join(__dirname, '..', 'Code.gs'), 'utf8'), {
  filename: 'Code.gs'
});

// A fresh script context, sheet and Telegram queue for each test. No network or credentials.
function createBot() {
  const props = {
    BOT_TOKEN: 'dummy',
    SPREADSHEET_ID: 'dummy-sheet',
    WEB_APP_URL: 'https://script.google.com/macros/s/test-id/exec',
    WEBHOOK_SECRET: '01abcdef'.repeat(8)
  };
  const rows = [];
  const calls = [];
  const logs = [];
  const info = { url: '', pending_update_count: 0 };
  const state = { locked: false, fail: null, maxRows: 1, flushed: true };

  function fault(step) {
    if (state.fail === step) {
      throw new Error([props.BOT_TOKEN, props.WEBHOOK_SECRET, props.SPREADSHEET_ID,
        'private@example.org'].join('/'));
    }
  }

  const sheet = {
    getLastRow: () => rows.length,
    getMaxRows: () => state.maxRows,
    insertRowsAfter(row, count) {
      assert.equal(row, state.maxRows);
      state.maxRows += count;
    },
    getRange(row, col, height, width) {
      assert(state.locked);
      assert(row <= state.maxRows);
      return {
        createTextFinder(key) {
          assert.deepEqual([row, col, height, width], [1, 2, rows.length, 1]);
          return {
            matchEntireCell(exact) {
              assert.equal(exact, true);
              return this;
            },
            findNext() {
              fault('find');
              const i = rows.findIndex(entry => entry[1] === key);
              return i === -1 ? null : { getRow: () => i + 1 };
            }
          };
        },
        setValues(values) {
          assert.deepEqual([row, col, height, width], [rows.length + 1, 1, 1, 2]);
          fault('write');
          rows.push(Array.from(values[0]));
          state.flushed = false;
        },
        getValue() {
          assert.equal(col, 3);
          return rows[row - 1][2];
        },
        setValue(value) {
          assert.equal(col, 3);
          fault('mark');
          rows[row - 1][2] = value;
          state.flushed = false;
        }
      };
    }
  };

  function fetch(url, options) {
    assert(url.startsWith('https://api.telegram.org/botdummy/'));
    assert.equal(options.method, 'post');
    assert.equal(options.contentType, 'application/json');
    assert.equal(options.followRedirects, false);
    assert.equal(options.muteHttpExceptions, true);
    const method = url.split('/').pop();
    const payload = JSON.parse(options.payload);
    calls.push({ method, payload });
    fault('network');
    if (method === 'setWebhook') info.url = payload.url;
    if (method === 'deleteWebhook') info.url = '';
    if (method === 'sendMessage' && /сохранён/.test(payload.text)) {
      assert(state.locked && state.flushed);
    }
    const result = method === 'getWebhookInfo' ? info : true;
    return {
      getResponseCode: () => state.fail === 'http' ? 429 : 200,
      getContentText: () => state.fail === 'invalid' ? '{' : JSON.stringify({
        ok: state.fail !== 'notok', description: props.BOT_TOKEN, result
      })
    };
  }

  const bot = vm.createContext({
    console: { log: (...args) => logs.push(args) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => props[key] ?? null,
      setProperty: (key, value) => { props[key] = value; }
    }) },
    Utilities: { getUuid: randomUUID },
    HtmlService: { createHtmlOutput: value => ({ value }) },
    LockService: { getScriptLock: () => ({
      waitLock(timeout) {
        assert.equal(timeout, 5000);
        fault('lock');
        assert(!state.locked);
        state.locked = true;
      },
      releaseLock() {
        assert(state.locked);
        state.locked = false;
      }
    }) },
    SpreadsheetApp: {
      openById(id) {
        assert.equal(id, props.SPREADSHEET_ID);
        fault('open');
        return { getSheetByName: name =>
          name === 'Задача 2' && state.fail !== 'missing' ? sheet : null };
      },
      flush() {
        assert(state.locked);
        // Simulate a lost response after Sheets has already persisted the row.
        state.flushed = true;
        fault('flush');
      }
    },
    UrlFetchApp: { fetch }
  });
  script.runInContext(bot);

  function post(id, text, type = 'private', chatId = 123) {
    const secret = props.WEBHOOK_SECRET;
    const update = { update_id: id, message: { chat: { id: chatId, type }, text } };
    return bot.doPost({
      parameter: { secret }, parameters: { secret: [secret] },
      postData: { contents: JSON.stringify(update) }
    }).value;
  }
  return { bot, props, rows, calls, logs, info, state, post };
}

module.exports = { createBot };
