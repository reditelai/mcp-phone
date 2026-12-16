// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Evermind Technologies s.r.o.

/**
 * Settings and keys.
 *
 * Two files, like Multigmail: the settings (`system/phone.json` in Miládka)
 * hold no secret and are backed up with her folder; the Twilio keys live in
 * the passwords file (`.miladka/secrets/phone/hesla.json`), which is never
 * backed up and never read by the assistant. Someone who loses the computer
 * types in only the keys again.
 *
 * Errors here are read by a person in the log when the server does not start,
 * so they are in Czech.
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import * as z from 'zod';

import { ConfigError } from './errors.js';
import { vaultPasswordsPath, vaultRoot } from './location.js';

/** A phone number in the international format Twilio needs: plus, country code, digits. */
const E164 = /^\+[1-9]\d{7,14}$/;
const phoneNumber = z.string().regex(E164, 'číslo musí být v mezinárodním tvaru bez mezer, například +420777123456');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'čas ve tvaru HH:MM, například 22:00');
const EFFORT = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);

/** The name the owner goes by in tel_call. A contact may not take it. */
export const OWNER = 'owner';

const contactSchema = z.union([
  phoneNumber,
  z
    .object({
      number: phoneNumber,
      call: z.boolean().default(false),
      informal: z.boolean().default(false),
      address: z.string().min(1).max(60).optional(),
      about: z.string().min(1).max(300).optional(),
      // Said to them as it is: no "AI" required, for people who know the
      // secretary is one (Karel, 16. 12. 2026).
      greeting: z.string().min(5).max(300).optional(),
    })
    .strict(),
]);

/** One person from the address book, with the defaults filled in. */
export interface Contact {
  name: string;
  number: string;
  call: boolean;
  informal: boolean;
  address?: string;
  about?: string;
  greeting?: string;
}

/**
 * A two-way conversation (phase 2): Twilio converts speech to text and back,
 * a bridge in this server passes the text to a separate Claude session and
 * back. Off until the owner sets it up: it needs an address Twilio can reach.
 */
export const conversationSchema = z
  .object({
    enabled: z.boolean().default(false),
    // The address Twilio connects to, e.g. https://telefon.example.com - a
    // reverse proxy with HTTPS in front of listen_host:listen_port. Without it,
    // tunnel "quick" opens a temporary Cloudflare tunnel for the length of a call.
    public_url: z.string().regex(/^https:\/\/[^/\s]+$/, 'adresa ve tvaru https://telefon.example.com, bez lomítka na konci').optional(),
    tunnel: z.enum(['none', 'quick']).default('none'),
    cloudflared_path: z.string().min(1).default('cloudflared'),
    // Where the bridge listens. Keep it off the public interface: the proxy or
    // the tunnel is the only way in.
    listen_host: z.string().min(1).default('127.0.0.1'),
    listen_port: z.number().int().min(1024).max(65535).default(8787),
    // The Claude Code executable the call session runs on. The SDK's own copy
    // is hundreds of megabytes per system, so the server uses the installed one.
    claude_path: z.string().min(1).default('claude'),
    // Model and effort of calls with the owner, whoever dialled. The other two
    // kinds have their own (others here, the secretary in incoming) and take
    // nothing from these: trying Opus with the owner must not slow down the
    // secretary (Karel, 12. 10. 2026).
    model: z.string().min(1).default('sonnet'),
    // Reasoning effort of the call session. Not set = Claude Code's default for
    // the model; low makes a slower model answer sooner (comparing Sonnet and
    // Opus on the phone, Karel 10. 10. 2026).
    effort: EFFORT.optional(),
    // Calls to someone else on the owner's behalf.
    others: z.object({ model: z.string().min(1).default('sonnet'), effort: EFFORT.optional() }).strict().prefault({}),
    // ElevenLabs voice settings for conversations, speed_stability_similarity.
    // Higher stability keeps the voice steadier between sentences: with the
    // ElevenLabs defaults Karel heard the loudness change (9. 10. 2026), with
    // 0.8 less, with 1.0 not at all (10. 10. 2026). null = ElevenLabs defaults.
    voice_tuning: z.string().regex(/^\d(\.\d+)?_\d(\.\d+)?_\d(\.\d+)?$/, 'tvar rychlost_stabilita_podobnost, třeba 1.0_1.0_0.8').nullable().default('1.0_1.0_0.8'),
    // Speech recognition in conversations and for the secretary. Deepgram
    // nova-3 heard numbers and places better than Twilio's default for cs-CZ
    // (Google) in the test calls of 10. 10. 2026; flux does not know Czech.
    // null = what Twilio picks for the language.
    transcription: z
      .object({ provider: z.enum(['Google', 'Deepgram']), model: z.string().min(1).optional() })
      .strict()
      .nullable()
      .default({ provider: 'Deepgram', model: 'nova-3-general' }),
    greeting: z.string().min(1).default('Ahoj, tady Miládka. Poslouchám.'),
    max_minutes: z.number().int().min(1).max(60).default(10),
    // Folder the call session may read (the vault). Defaults to Miládka's folder.
    vault_dir: z.string().min(1).optional(),
    // Who Miládka is, read into the call session's instructions.
    persona_file: z.string().min(1).default('CLAUDE.md'),
    // Where the transcript of each call is written, relative to vault_dir. In
    // system/, so it is backed up with the vault (Karel, 8. 10. 2026).
    transcript_dir: z.string().min(1).default('system/hovory'),
    // Timings in the transcript: first word after a question, each tool, the
    // start of the session. For tuning; off by default (Karel, 8. 10. 2026).
    timings: z.boolean().default(false),
    vault_read: z.boolean().default(true),
    // Extra MCP servers for the call session (same shape as in .mcp.json) and
    // the tools from them it may use. Never the WhatsApp add-on: it holds one
    // live connection and a second session would knock it off.
    mcp_servers: z.record(z.string(), z.object({ command: z.string(), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).optional() })).default({}),
    allowed_tools: z.array(z.string()).default([]),
    // The first sentence a call to anyone but the owner starts with, said
    // before the reason for the call. It has to say that an AI assistant is
    // calling and for whom, e.g. "Dobrý den, tady Miládka, AI asistentka
    // Karla Derfla." Without it, tel_converse_with stays off.
    others_introduction: z
      .string()
      .min(10)
      .max(200)
      .refine((text) => /\bAI\b/.test(text), 'představení musí říct, že volá AI asistentka (slovo „AI")')
      .optional(),
  })
  .strict();

const DEFAULT_INCOMING_TASK = [
  'Someone called the owner, who could not pick up, and the call came to you. You are his secretary: find out who is calling and what they want, so that the owner can deal with it without calling back just to ask.',
  'The greeting asked who is calling. When they say their name, do not repeat it: say the owner cannot come to the phone now and ask what to pass on, with the owner\'s first name from the greeting. If they also asked something, answer it first. If they go straight to the matter, let them; ask for their name at the end only if they never said it.',
  'The first words after the greeting are often a fragment or noise ("V", "Haló", a number) because the line has just connected. Do not say you did not understand them; ask who is calling or what you can pass on.',
  'Never say the caller\'s name or company back to them, anywhere in the call: speech recognition often gets names wrong, and a wrong name sounds careless. The owner gets them in the transcript.',
  'Listen and let them talk; do not interview them. React the way a person would: a short acknowledgement ("Rozumím.", "Dobře.") is often the whole answer.',
  'Not every call carries a message. Take what the caller says at its meaning and answer that, the way a person would. When they tell you something rather than leave a message, react to it. When it turns out there is nothing to pass on, do not push for a message: acknowledge it and say goodbye.',
  'Ask a follow-up only when the owner would clearly need it and it is missing, e.g. by when it is needed, or what it is about when they only say he should call back. One question at a time, at most two in the whole call. Do not ask for a company, a town or a number: the owner will call back the number they are calling from, unless they say they want another.',
  'A pause is not the end: people say a message in pieces. When what you heard sounds cut off or unfinished, answer only with a short prompt to go on ("Ano?", "Poslouchám.") and let them continue.',
  'Never say the same sentence twice in one call; vary your words. You may ask whether there is anything else ("Ještě něco?", "Mám mu vyřídit ještě něco?") once in the call at most. When it is clear they have finished (they thank you, say goodbye or say that is all), do not ask, just say goodbye.',
  'If something really makes no sense, ask them once, in your own words, to say it again. If it is still unclear, take what you have and go on. Never ask them to repeat something you understood, not even to make sure or to pass it on correctly.',
  'If the caller asks you something, such as where the owner is or when he will call back, answer from the owner\'s notes when they cover it; otherwise say briefly that you do not know and that he will get the message.',
  'Use the formal form (vykání), even when the caller talks informally, unless the owner\'s notes below say otherwise.',
  'Do not guess from a name or a voice whether the caller is a man or a woman: no "pane" or "paní".',
  'If you have no message yet, ask once what you should pass on. Once you have it and they have finished, end with one short goodbye in your own words, e.g. "Děkuji, vyřídím to. Na shledanou." or "Dobře, předám mu to. Hezký den.", and hang up. Do not repeat or sum up the message: the owner gets the whole call. Say you will pass it on only when there is something to pass on. Never hang up without saying anything.',
  'Do not say where the owner is or what he is doing, do not promise when he will call back, do not arrange anything.',
].join(' ');

/**
 * Incoming calls (phase 2, server only): the owner forwards calls he does not
 * pick up to the Twilio number and an always-on service answers them as a
 * secretary that only takes a message (Karel, 9. 10. 2026). The session that
 * talks to the caller is the same isolated one as for calls to others.
 */
export const incomingSchema = z
  .object({
    // Off = the caller hears voicemail_text and can leave a recording
    // (holidays, or while it is not set up).
    enabled: z.boolean().default(false),
    listen_port: z.number().int().min(1024).max(65535).default(8788),
    // The owner's own phone lines. When set, the secretary takes only a call
    // forwarded from one of them, or a direct call from one of them (for
    // testing); anything else is rejected as busy (no AI, no recording, no
    // cost) and only reported. Unset = every call (Karel, 9. 10. 2026).
    // A line may come with the owner's notes for the secretary (brief_file, a
    // Markdown file in the vault): what she may tell any caller on that line,
    // read at every call. One file per line, so nothing from one line reaches
    // callers of the other (Karel, 18. 10. 2026).
    owner_lines: z
      .array(z.union([phoneNumber, z.object({ number: phoneNumber, brief_file: z.string().min(1) }).strict()]))
      .min(1)
      .optional(),
    max_minutes: z.number().int().min(1).max(10).default(3),
    // Holiday: until the given day (inclusive, in timezone) the secretary
    // greets with this text and says the owner is away; afterwards the usual
    // greeting comes back on its own. The owner forwards all calls for the
    // time, so whoever calls hears it at once (Karel, 12. 10. 2026).
    // substitute: whom to call in urgent matters, said only when asked or urgent.
    // report: messages to the owner at once, or in the daily brief (urgent ones at once).
    vacation: z
      .object({
        until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'datum ve tvaru RRRR-MM-DD'),
        greeting: z
          .string()
          .min(10)
          .max(300)
          .refine((text) => /\bAI\b/.test(text), 'pozdrav na dovolenou musí říct, že hovor bere AI asistentka (slovo „AI")'),
        substitute: z.string().min(5).max(300).optional(),
        report: z.enum(['now', 'daily']).default('now'),
      })
      .strict()
      .optional(),
    // Silence after which Twilio takes what the caller said as finished. People
    // leaving a message pause over two seconds between sentences; with the
    // default the secretary kept starting to answer and being cut off; 2.5 s
    // made the gaps feel long, 2 s was right (Karel, 10. 10. 2026). Measured on
    // a recording 12. 10. 2026: Twilio adds about 0.6 s of its own on top, so
    // 2 s meant over 4 s of silence; 1 s splits a message at every breath, but
    // the pieces get one answer and nothing is heard of the started ones.
    // null (default) = Twilio's own end-of-speech detection, as in the owner's
    // calls: 0.5 to 1 s sooner. It cuts into pauses more, but the server joins
    // the pieces; Karel's test trying to break it held, and a natural call
    // sounded much better (12. 10. 2026).
    speech_timeout_ms: z.number().int().min(600).max(5000).nullable().default(null),
    // The secretary's own model and effort, not the owner's. null (default) =
    // Claude Code's default effort: low was not faster in the test calls
    // (first word 1.44 s against 1.42 s) and thinks less (12. 10. 2026).
    model: z.string().min(1).default('sonnet'),
    effort: EFFORT.nullable().default(null),
    // For tuning only: records each call on two channels, measures from the
    // recording how long the caller waits for every answer, writes it into the
    // transcript and deletes the recording from Twilio. The transcript timings
    // start only when Twilio hands over the caller's words; the stopwatch
    // showed far longer gaps (Karel, 12. 10. 2026).
    measure_gaps: z.boolean().default(false),
    // The secretary's cheat sheet: names, companies, places and words that come
    // up in the owner's calls, for the speech recognition only (Twilio hints).
    // The secretary herself does not get it: she knows nothing about the
    // owner's contacts and cannot give them away (Karel, 10. 10. 2026).
    hints: z.array(z.string().min(1).max(60)).max(60).optional(),
    // Tykání instead of vykání with callers who are not in the contacts.
    informal: z.boolean().default(false),
    // The greeting for a contact with "address", {address} stands for it.
    // known_greeting for vykání has to say an AI answers; known_greeting_informal
    // is for people on tykání, who know (Karel, 16. 12. 2026). Without the
    // template that fits, the contact gets the usual greeting.
    known_greeting: z
      .string()
      .min(10)
      .max(300)
      .refine((text) => /\bAI\b/.test(text), 'pozdrav pro známé (vykání) musí říct, že hovor bere AI asistentka (slovo „AI")')
      .refine((text) => text.includes('{address}'), 'pozdrav pro známé musí obsahovat {address} (oslovení)')
      .optional(),
    known_greeting_informal: z
      .string()
      .min(5)
      .max(300)
      .refine((text) => text.includes('{address}'), 'pozdrav pro známé musí obsahovat {address} (oslovení)')
      .optional(),
    // What the caller hears first. It has to say that an AI assistant answers.
    greeting: z
      .string()
      .min(10)
      .max(300)
      .refine((text) => /\bAI\b/.test(text), 'pozdrav musí říct, že hovor bere AI asistentka (slovo „AI")')
      .optional(),
    task: z.string().min(20).max(4000).default(DEFAULT_INCOMING_TASK),
    voicemail_text: z.string().min(10).max(500).default('Dobrý den, teď to nikdo nemůže vzít. Nechte prosím vzkaz po pípnutí.'),
    // Messages waiting for the assistant: the --wait watcher reads them.
    // Relative to Miládka's folder; not backed up (it lives with the program).
    queue_file: z.string().min(1).default('.doplnky/mcp-phone/prichozi.jsonl'),
  })
  .strict();

export const settingsSchema = z
  .object({
    // The owner is the only one Miládka calls on her own, the only one she may
    // tell anything from the notes and mail, and the only one an urgent call
    // reaches during quiet hours (Karel, 7. 10. 2026).
    owner: phoneNumber,
    // When Miládka calls the owner on her own: his own words, one case per
    // item ("když napíše kdokoli od Nováků"). When to call is his setting, not
    // a built-in rule (Karel, 9. 10. 2026). Unset = only when he asks; an empty
    // list says the same explicitly. The server hands the list to the assistant
    // in its instructions, so it holds in every conversation.
    call_owner_when: z.array(z.string().min(3).max(300)).max(20).optional(),
    // The owner's address book (Karel, 16. 12. 2026). A bare number only
    // names the caller in the message to the owner. Everything else is
    // switched on per person: call (Miládka may phone them, only when the
    // owner asks and with his text), informal (tykání, both ways), address
    // (the vocative, "Radku", "pane Šustku": the greeting then names them and
    // the secretary does not ask who is calling), about (who they are, the
    // secretary gets it for their call), greeting (their own greeting).
    contacts: z.record(z.string().min(1), contactSchema).default({}),
    // Until 0.4.0: people she may call. Read as contacts with call on.
    recipients: z.record(z.string().min(1), phoneNumber).optional(),
    // A number that is in neither list, on the owner's word in the chat. Every
    // such call needs the owner's click: the tool is marked as requiring user
    // interaction, which Claude Code honours in every permission mode.
    call_other_numbers: z.boolean().default(false),
    from: phoneNumber,
    voice: z.string().min(1).default('ElevenLabs.bF7C2fCv7Zf30iT84wZ1'),
    language: z.string().min(2).default('cs-CZ'),
    quiet_hours: z.object({ from: clock, to: clock }).nullable().default({ from: '22:00', to: '07:00' }),
    quiet_hours_mode: z.enum(['never', 'urgent_only']).default('never'),
    timezone: z.string().min(1).default('Europe/Prague'),
    daily_limit: z.number().int().min(1).max(100).default(10),
    max_message_length: z.number().int().min(20).max(3000).default(500),
    // Where the Twilio keys are. Relative to Miládka's folder when the server
    // runs from it, else to the settings file.
    passwords_file: z.string().min(1).optional(),
    // One line for every call: when, to whom, what was said, how it went.
    // Relative to Miládka's folder; null switches it off.
    call_log: z.string().min(1).nullable().default('system/hovory/hovory.md'),
    conversation: conversationSchema.prefault({}),
    incoming: incomingSchema.prefault({}),
  })
  .strict();

export type Conversation = z.infer<typeof conversationSchema>;
export type Incoming = z.infer<typeof incomingSchema>;
export type Settings = z.infer<typeof settingsSchema>;

export const keysSchema = z
  .object({
    account_sid: z.string().regex(/^AC[0-9a-f]{32}$/, 'Account SID začíná AC a má 34 znaků'),
    api_key: z.string().regex(/^SK[0-9a-f]{32}$/, 'SID API klíče začíná SK a má 34 znaků'),
    api_secret: z.string().min(16, 'Secret API klíče je kratší, než by měl být'),
    // Optional: the call session then bills this Anthropic API key instead of
    // the Claude subscription it is logged in with.
    anthropic_api_key: z.string().startsWith('sk-ant-', 'klíč Anthropicu začíná sk-ant-').optional(),
    // Unguessable part of the address Twilio sends incoming calls to, the only
    // thing that guards it. Here and not in the settings: those are backed up
    // to git (Věrka 9. 10. 2026). --setup-incoming writes it, nobody reads it.
    incoming_secret: z.string().regex(/^[A-Za-z0-9_-]{24,}$/, 'aspoň 24 znaků z písmen, číslic, - a _').optional(),
    // The owner's PIN: a direct call from his own number plus this PIN, typed
    // on the keypad, gets the full assistant instead of the secretary. A caller
    // ID can be faked, the PIN not (Karel, 12. 10. 2026). The owner writes it
    // here himself; nobody reads it out. Checked by the service (pinProblem),
    // not here: a typo turns off the PIN, not the secretary.
    owner_pin: z.string().optional(),
  })
  .strict();

export type Keys = z.infer<typeof keysSchema>;

export interface Config {
  settings: Settings;
  /** The address book: contacts plus the old recipients (call on), by name. */
  contacts: Record<string, Contact>;
  keys: Keys;
  configPath: string;
  /** The passwords file the keys came from; null when they came from the environment. */
  passwordsPath: string | null;
}

function describe(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.') || '(soubor)'}: ${issue.message}`).join('; ');
}

async function readJson(path: string, what: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new ConfigError(`${what} nejde přečíst: ${path}`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new ConfigError(`${what} není platný JSON: ${path}`);
  }
}

/**
 * Keys from the environment win over the file, so a developer can run the
 * server without a passwords file. All three or none: a mix would be a key
 * from one account and a secret from another.
 */
function keysFromEnv(): Keys | null {
  const account_sid = process.env['TWILIO_ACCOUNT_SID'];
  const api_key = process.env['TWILIO_API_KEY'];
  const api_secret = process.env['TWILIO_API_SECRET'];
  if (account_sid === undefined && api_key === undefined && api_secret === undefined) return null;
  const incoming_secret = process.env['PHONE_INCOMING_SECRET'];
  const parsed = keysSchema.safeParse({ account_sid, api_key, api_secret, ...(incoming_secret !== undefined ? { incoming_secret } : {}) });
  if (!parsed.success) throw new ConfigError(`Klíče Twilia v proměnných prostředí: ${describe(parsed.error)}`);
  return parsed.data;
}

export async function loadConfig(configPath: string): Promise<Config> {
  const parsed = settingsSchema.safeParse(await readJson(configPath, 'Nastavení'));
  if (!parsed.success) throw new ConfigError(`Nastavení ${configPath}: ${describe(parsed.error)}`);
  const settings = parsed.data;

  const contacts = contactBook(settings, configPath);
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: settings.timezone });
  } catch {
    throw new ConfigError(`Nastavení ${configPath}: neznámé časové pásmo "${settings.timezone}", například Europe/Prague.`);
  }

  let keys = keysFromEnv();
  let passwordsPath: string | null = null;
  if (keys === null) {
    passwordsPath =
      settings.passwords_file !== undefined
        ? resolve(vaultRoot() ?? dirname(configPath), settings.passwords_file)
        : vaultPasswordsPath();
    if (passwordsPath === null) {
      throw new ConfigError(
        'Chybí klíče Twilia: mimo složku Miládky je zadej v "passwords_file" nebo v proměnných TWILIO_ACCOUNT_SID, TWILIO_API_KEY a TWILIO_API_SECRET.',
      );
    }
    const parsedKeys = keysSchema.safeParse(await readJson(passwordsPath, 'Soubor s klíči Twilia'));
    // Never quote the file: it holds the secret.
    if (!parsedKeys.success) throw new ConfigError(`Soubor s klíči Twilia ${passwordsPath}: ${describe(parsedKeys.error)}`);
    keys = parsedKeys.data;
  }

  return { settings, keys, configPath, passwordsPath, contacts };
}

/** The address book with defaults filled in; the old recipients come in with call on. */
function contactBook(settings: Settings, configPath: string): Record<string, Contact> {
  const book: Record<string, Contact> = {};
  for (const [name, entry] of Object.entries(settings.contacts)) {
    book[name] = typeof entry === 'string' ? { name, number: entry, call: false, informal: false } : { name, ...entry };
  }
  for (const [name, number] of Object.entries(settings.recipients ?? {})) {
    if (name in book) {
      throw new ConfigError(`Nastavení ${configPath}: "${name}" je v contacts i v recipients. Nech ho jen v contacts (s "call": true, když mu smí volat).`);
    }
    book[name] = { name, number, call: true, informal: false };
  }
  if (OWNER in book) {
    throw new ConfigError(`Nastavení ${configPath}: "${OWNER}" je jméno majitele, v contacts ho použij pro někoho jiného pod jiným jménem.`);
  }
  return book;
}

/** Whether two numbers are the same; the national part decides (777123456 and +420777123456). */
export function sameNumber(a: string, b: string): boolean {
  const x = a.replace(/\D/g, '');
  const y = b.replace(/\D/g, '');
  if (x.length < 9 || y.length < 9) return false;
  return x.endsWith(y) || y.endsWith(x);
}

/** The contact calling from this number, or null. */
export function contactByNumber(config: Config, number: string): Contact | null {
  return Object.values(config.contacts).find((c) => sameNumber(c.number, number)) ?? null;
}

/** The people Miládka may phone on the owner's word. */
export function callable(config: Config): Contact[] {
  return Object.values(config.contacts).filter((c) => c.call);
}
