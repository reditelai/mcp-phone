// Tests of the address book (contacts, 0.4.0): who a caller is, what they hear, what the secretary knows.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { callable, contactByNumber, loadConfig } from '../dist/config.js';
import { contactGreeting, contactTask } from '../dist/incoming.js';
import { contactNote } from '../dist/conversation.js';

const keys = { account_sid: 'AC' + '0'.repeat(32), api_key: 'SK' + '0'.repeat(32), api_secret: 'x'.repeat(32) };

async function load(settings) {
  const dir = mkdtempSync(join(tmpdir(), 'phone-'));
  writeFileSync(join(dir, 'keys.json'), JSON.stringify(keys));
  writeFileSync(join(dir, 'phone.json'), JSON.stringify({ owner: '+420777000000', from: '+420910000000', passwords_file: join(dir, 'keys.json'), ...settings }));
  return loadConfig(join(dir, 'phone.json'));
}

const book = {
  'Pavel Dvořák': '+420603111222',
  'Radek Novák': { number: '+420601000001', address: 'Radku', informal: true, about: 'obchodní zástupce, kolega', call: true },
  'Tomáš Šustek': { number: '+420602000002', address: 'pane Šustku', about: 'partnerská firma Controlis' },
  Jana: { number: '+420604000004', greeting: 'Ahoj Jano, co mám vyřídit?' },
};

const incoming = {
  known_greeting: 'Dobrý den, {address}, tady Věrka, AI asistentka Karla. Co mu mám vyřídit?',
  known_greeting_informal: 'Ahoj {address}, tady Věrka. Co mám vyřídit Karlovi?',
};

test('a bare number only names the caller; calling is switched on per person', async () => {
  const config = await load({ contacts: book });
  assert.equal(contactByNumber(config, '603111222').name, 'Pavel Dvořák');
  assert.equal(contactByNumber(config, '+420600999999'), null);
  assert.deepEqual(callable(config).map((c) => c.name), ['Radek Novák']);
});

test('the old recipients still may be called', async () => {
  const config = await load({ contacts: { 'Pavel Dvořák': '+420603111222' }, recipients: { Jirka: '+420605000005' } });
  assert.deepEqual(callable(config).map((c) => c.name), ['Jirka']);
  await assert.rejects(load({ contacts: { Jirka: '+420605000005' }, recipients: { Jirka: '+420605000005' } }), /contacts i v recipients/);
  await assert.rejects(load({ contacts: { owner: '+420605000005' } }), /jméno majitele/);
});

test('the greeting for vykání has to say AI, a template has to have the address', async () => {
  await assert.rejects(load({ incoming: { known_greeting: 'Dobrý den, {address}, tady Věrka.' } }), /AI/);
  await assert.rejects(load({ incoming: { known_greeting_informal: 'Ahoj, tady Věrka.' } }), /address/);
});

test('what a contact hears first', async () => {
  const config = await load({ contacts: book, incoming });
  const by = (n) => contactByNumber(config, n);
  assert.equal(contactGreeting(config, by('+420601000001')), 'Ahoj Radku, tady Věrka. Co mám vyřídit Karlovi?');
  assert.equal(contactGreeting(config, by('+420602000002')), 'Dobrý den, pane Šustku, tady Věrka, AI asistentka Karla. Co mu mám vyřídit?');
  assert.equal(contactGreeting(config, by('+420604000004')), 'Ahoj Jano, co mám vyřídit?');
  assert.equal(contactGreeting(config, by('+420603111222')), null);
  const noTemplates = await load({ contacts: book });
  assert.equal(contactGreeting(noTemplates, contactByNumber(noTemplates, '+420601000001')), null);
});

test('the secretary knows who calls and does not ask', async () => {
  const config = await load({ contacts: book, incoming });
  const radek = contactTask('Úkol.', contactByNumber(config, '+420601000001'), true);
  assert.match(radek, /Radek Novák \(obchodní zástupce, kolega\)/);
  assert.match(radek, /do not ask who is calling/);
  assert.match(radek, /tykání/);
  const pavel = contactTask('Úkol.', contactByNumber(config, '+420603111222'), false);
  assert.doesNotMatch(pavel, /tykání/);
  assert.match(contactNote(contactByNumber(config, '+420601000001')), /Address them as "Radku"/);
});
