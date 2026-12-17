const EMAIL_SHEET_NAME = 'Задача 2';
// The WebStorm GAS plugin parses regex literals as division operators.
const WEBHOOK_SECRET_PATTERN = new RegExp('^[a-f0-9]{64}$');
const WEB_APP_URL_PATTERN = new RegExp('^https://script\\.google\\.com/macros/s/[\\w-]+/exec$');
const WEBHOOK_HTTP_STATUS_PATTERN = new RegExp('wrong response from the webhook:\\s*([1-5]\\d\\d)\\b', 'i');
const START_COMMAND_PATTERN = new RegExp('^/start(?:@[a-z0-9_]+)?(?:\\s|$)', 'i');

function doPost(e) {
  const secret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
  const suppliedSecret = e && e.parameter && e.parameter.secret;
  const secretValues = e && e.parameters && e.parameters.secret;
  if (!secret || !WEBHOOK_SECRET_PATTERN.test(secret) ||
      typeof suppliedSecret !== 'string' || (secretValues && secretValues.length !== 1) ||
      !matchesSecret_(suppliedSecret, secret)) {
    return HtmlService.createHtmlOutput('');
  }

  let update;
  try {
    update = JSON.parse(e.postData && e.postData.contents);
  } catch (error) {
    return HtmlService.createHtmlOutput('');
  }

  if (update && Number.isSafeInteger(update.update_id) && update.update_id >= 0) {
    try {
      processUpdate_(update);
    } catch (error) {
      // Service exceptions may include request URLs or spreadsheet details.
      throw new Error('Не удалось обработать Telegram update ' + update.update_id + '.');
    }
  }
  return HtmlService.createHtmlOutput('');
}

function webhookUrl_(baseUrl, secret) {
  return baseUrl + '?secret=' + encodeURIComponent(secret);
}

function installWebhook() {
  const baseUrl = requiredProperty_('WEB_APP_URL');
  if (!WEB_APP_URL_PATTERN.test(baseUrl)) {
    throw new Error('В WEB_APP_URL нужен URL опубликованного веб-приложения с /exec.');
  }
  requiredProperty_('BOT_TOKEN');
  getEmailSheet_();

  const properties = PropertiesService.getScriptProperties();
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  let secret;
  try {
    secret = properties.getProperty('WEBHOOK_SECRET');
    if (!secret) {
      secret = (Utilities.getUuid() + Utilities.getUuid()).split('-').join('').toLowerCase();
      properties.setProperty('WEBHOOK_SECRET', secret);
    }
    if (!WEBHOOK_SECRET_PATTERN.test(secret)) {
      throw new Error('WEBHOOK_SECRET должен содержать 64 строчные шестнадцатеричные цифры.');
    }
  } finally {
    lock.releaseLock();
  }

  telegramRequest_('setWebhook', {
    url: webhookUrl_(baseUrl, secret),
    allowed_updates: ['message'],
    max_connections: 1
  });
  console.log('Telegram принял настройку webhook. Проверьте доставку через checkWebhook.');
}

function checkWebhook() {
  const info = telegramRequest_('getWebhookInfo', {});
  const properties = PropertiesService.getScriptProperties();
  const baseUrl = properties.getProperty('WEB_APP_URL');
  const secret = properties.getProperty('WEBHOOK_SECRET');
  const httpStatus = WEBHOOK_HTTP_STATUS_PATTERN.exec(info.last_error_message || '');

  const status = {
    installed: Boolean(info.url),
    matchesConfiguration: WEB_APP_URL_PATTERN.test(baseUrl) && WEBHOOK_SECRET_PATTERN.test(secret) &&
      info.url === webhookUrl_(baseUrl, secret),
    pendingUpdateCount: info.pending_update_count,
    lastErrorAt: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
    lastErrorHttpStatus: httpStatus ? Number(httpStatus[1]) : null
  };
  console.log(JSON.stringify(status));
  return status;
}

function deleteWebhook() {
  telegramRequest_('deleteWebhook', { drop_pending_updates: false });
  console.log('Webhook удалён. Очередь Telegram сохранена.');
}

function processUpdate_(update) {
  const message = update.message;
  if (!message || !message.chat || message.chat.type !== 'private' ||
      !Number.isSafeInteger(message.chat.id)) {
    return;
  }

  const chatId = message.chat.id;
  const input = typeof message.text === 'string' ? message.text.trim() : '';
  if (START_COMMAND_PATTERN.test(input)) {
    sendMessage_(chatId, 'Привет! Отправьте ваш email, и я сохраню его в таблице.');
    return;
  }
  if (!isEmail_(input)) {
    sendMessage_(chatId, 'Пожалуйста, отправьте email в формате name@example.com. Попробуйте ещё раз.');
    return;
  }

  saveAndConfirm_(update.update_id, chatId, input);
}

function isEmail_(input) {
  const [local, domain, extra] = input.split('@');
  const atom = "[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
  const dotAtom = new RegExp('^' + atom + '(?:\\.' + atom + ')*$', 'i');
  const hostname = new RegExp(
    '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,58}[a-z0-9])$',
    'i'
  );
  return input.length <= 254 && local.length <= 64 && domain !== undefined &&
    extra === undefined && dotAtom.test(local) && hostname.test(domain);
}

function saveAndConfirm_(updateId, chatId, email) {
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const sheet = getEmailSheet_();
    const key = 'tg:' + updateId;
    const lastRow = sheet.getLastRow();
    const existing = lastRow > 0
      ? sheet.getRange(1, 2, lastRow, 1).createTextFinder(key).matchEntireCell(true).findNext()
      : null;

    let row;
    if (existing) {
      row = existing.getRow();
    } else {
      row = lastRow + 1;
      if (row > sheet.getMaxRows()) {
        sheet.insertRowsAfter(lastRow, 1);
      }
      // Force literal text even for valid addresses that start with "=".
      sheet.getRange(row, 1, 1, 2).setValues([["'" + email, key]]);
      SpreadsheetApp.flush();
    }

    const confirmation = sheet.getRange(row, 3);
    if (!confirmation.getValue()) {
      sendMessage_(chatId, 'Спасибо! Ваш email сохранён.');
      confirmation.setValue(new Date());
      SpreadsheetApp.flush();
    }
  } finally {
    lock.releaseLock();
  }
}

function getEmailSheet_() {
  const id = requiredProperty_('SPREADSHEET_ID');
  let sheet;
  try {
    sheet = SpreadsheetApp.openById(id).getSheetByName(EMAIL_SHEET_NAME);
  } catch (error) {
    throw new Error('Не удалось открыть таблицу. Проверьте SPREADSHEET_ID и права доступа.');
  }
  if (!sheet) {
    throw new Error('В таблице отсутствует вкладка «Задача 2».');
  }
  return sheet;
}

function matchesSecret_(value, expected) {
  if (value.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference |= value.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return difference === 0;
}

function requiredProperty_(name) {
  const value = PropertiesService.getScriptProperties().getProperty(name);
  if (!value) {
    throw new Error('Укажите ' + name + ' в свойствах скрипта.');
  }
  return value;
}

function sendMessage_(chatId, text) {
  telegramRequest_('sendMessage', { chat_id: chatId, text: text });
}

function telegramRequest_(method, payload) {
  const token = requiredProperty_('BOT_TOKEN');
  let response;
  try {
    response = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      followRedirects: false,
      muteHttpExceptions: true
    });
  } catch (error) {
    throw new Error('Ошибка соединения с Telegram API при вызове ' + method + '.');
  }

  const status = response.getResponseCode();
  if (status !== 200) {
    throw new Error('Telegram API ' + method + ': HTTP ' + status + '.');
  }
  let data;
  try {
    data = JSON.parse(response.getContentText());
  } catch (error) {
    throw new Error('Telegram API вернул некорректный JSON при вызове ' + method + '.');
  }
  if (!data || data.ok !== true) {
    throw new Error('Telegram API отклонил запрос ' + method + '.');
  }
  return data.result;
}
