// Access to a Yahoo Mail account: IMAP for reading and changing mail, SMTP for sending.
// Listing, searching and reading open folders in read-only mode (IMAP "EXAMINE"),
// so reading a message never marks it as read. Only the mark, trash and send
// functions change anything.

import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';

// IMAP_HOST / IMAP_PORT are only for testing against another server; leave them unset.
const IMAP_HOST = process.env.IMAP_HOST || 'imap.mail.yahoo.com';
const IMAP_PORT = Number(process.env.IMAP_PORT || 993);
// SMTP_HOST / SMTP_PORT are likewise only for testing.
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.mail.yahoo.com';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const MAX_IDS = 50;
const MAX_RECIPIENTS = 20;
const MAX_BODY_CHARS = 15000;

export class ConnectorError extends Error {}

function credentials() {
  const user = (process.env.YAHOO_EMAIL || '').trim();
  const pass = (process.env.YAHOO_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass) {
    throw new ConnectorError(
      'The connector is missing its Yahoo sign-in. In Vercel, open the project, go to Settings > Environment Variables, ' +
        'add YAHOO_EMAIL and YAHOO_APP_PASSWORD, then redeploy.'
    );
  }
  return { user, pass };
}

function timeZone() {
  return process.env.TIMEZONE || 'America/New_York';
}

function formatDate(d) {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString('en-US', {
    timeZone: timeZone(),
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function formatAddresses(list) {
  if (!list || !list.length) return '';
  return list
    .map((a) => (a.name ? `${a.name} <${a.address || ''}>` : a.address || ''))
    .filter(Boolean)
    .join(', ');
}

function summarize(msg, folder) {
  const env = msg.envelope || {};
  return {
    id: msg.uid,
    folder,
    date: formatDate(env.date || msg.internalDate),
    from: formatAddresses(env.from),
    to: formatAddresses(env.to),
    subject: env.subject || '(no subject)',
    unread: msg.flags ? !msg.flags.has('\\Seen') : undefined,
    flagged: msg.flags ? msg.flags.has('\\Flagged') : undefined,
  };
}

function friendlyError(err) {
  if (err instanceof ConnectorError) return err;
  if (err && (err.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|LOGIN failed/i.test(err.message || ''))) {
    return new ConnectorError(
      'Yahoo turned down the sign-in. Check that YAHOO_EMAIL is the full address and YAHOO_APP_PASSWORD is a Yahoo app password ' +
        '(not the normal Yahoo password). If the app password was deleted in Yahoo, make a new one and update it in Vercel.'
    );
  }
  if (err && err.mailboxMissing) {
    return new ConnectorError('That folder was not found. Use list_folders to see the exact folder names.');
  }
  if (err && /timed? ?out|ETIMEDOUT|ECONNRESET|ENOTFOUND/i.test(`${err.code || ''} ${err.message || ''}`)) {
    return new ConnectorError('Could not reach Yahoo Mail just now (the connection timed out). Please try again in a minute.');
  }
  return new ConnectorError(`Yahoo Mail returned an error: ${err && err.message ? err.message : String(err)}`);
}

async function withClient(fn) {
  const { user, pass } = credentials();
  const client = new ImapFlow({
    host: IMAP_HOST,
    port: IMAP_PORT,
    secure: true,
    auth: { user, pass },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 45000,
  });
  // Without a listener, a socket error after login could crash the function.
  client.on('error', () => {});
  try {
    await client.connect();
    return await fn(client);
  } catch (err) {
    throw friendlyError(err);
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

async function withFolder(client, folder, fn, { readOnly = true } = {}) {
  const lock = await client.getMailboxLock(folder || 'INBOX', { readOnly });
  try {
    return await fn(client.mailbox);
  } finally {
    lock.release();
  }
}

async function fetchSummaries(client, uids, folder) {
  if (!uids.length) return [];
  const out = [];
  for await (const msg of client.fetch(
    uids,
    { uid: true, envelope: true, flags: true, internalDate: true },
    { uid: true }
  )) {
    out.push(summarize(msg, folder));
  }
  // Newest first.
  out.sort((a, b) => b.id - a.id);
  return out;
}

function clampLimit(limit, fallback = 20) {
  const n = Number.isFinite(limit) ? Math.floor(limit) : fallback;
  return Math.min(Math.max(n, 1), 50);
}

function parseDay(value, label) {
  if (!value) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
  if (!m) throw new ConnectorError(`${label} must look like 2026-12-01 (year-month-day).`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

export async function listFolders() {
  return withClient(async (client) => {
    const folders = await client.list();
    return folders
      .filter((f) => !(f.flags && f.flags.has('\\Noselect')))
      .map((f) => ({ name: f.path, kind: f.specialUse ? f.specialUse.replace('\\', '') : undefined }));
  });
}

export async function listRecent({ folder = 'INBOX', limit, unreadOnly = false } = {}) {
  const max = clampLimit(limit);
  return withClient((client) =>
    withFolder(client, folder, async (box) => {
      let uids;
      if (unreadOnly) {
        uids = (await client.search({ seen: false }, { uid: true })) || [];
      } else {
        if (!box.exists) return { folder: box.path, total: 0, messages: [] };
        uids = (await client.search({ all: true }, { uid: true })) || [];
      }
      uids.sort((a, b) => a - b);
      const picked = uids.slice(-max);
      const messages = await fetchSummaries(client, picked, box.path);
      return { folder: box.path, total: uids.length, messages };
    })
  );
}

export async function searchMessages({ folder = 'INBOX', text, from, to, subject, since, before, unreadOnly, limit } = {}) {
  const max = clampLimit(limit);
  const query = {};
  if (text) query.text = text;
  if (from) query.from = from;
  if (to) query.to = to;
  if (subject) query.subject = subject;
  const sinceDate = parseDay(since, 'since');
  const beforeDate = parseDay(before, 'before');
  if (sinceDate) query.since = sinceDate;
  if (beforeDate) query.before = beforeDate;
  if (unreadOnly) query.seen = false;
  if (!Object.keys(query).length) {
    throw new ConnectorError('Give at least one thing to search for (text, from, to, subject, since, before or unread_only).');
  }
  return withClient((client) =>
    withFolder(client, folder, async (box) => {
      const uids = ((await client.search(query, { uid: true })) || []).sort((a, b) => a - b);
      const picked = uids.slice(-max);
      const messages = await fetchSummaries(client, picked, box.path);
      return { folder: box.path, matches: uids.length, showing: messages.length, messages };
    })
  );
}

export async function readMessage({ id, folder = 'INBOX' } = {}) {
  const uid = Number(id);
  if (!Number.isInteger(uid) || uid <= 0) throw new ConnectorError('id must be a message id from list_recent_messages or search_messages.');
  return withClient((client) =>
    withFolder(client, folder, async (box) => {
      const msg = await client.fetchOne(String(uid), { uid: true, source: true, flags: true }, { uid: true });
      if (!msg || !msg.source) throw new ConnectorError(`No message with id ${uid} in ${box.path}. The id may be from another folder.`);
      const parsed = await simpleParser(msg.source, { skipImageLinks: true });
      let body = (parsed.text || '').replace(/\n{3,}/g, '\n\n').trim();
      let truncated = false;
      if (body.length > MAX_BODY_CHARS) {
        body = body.slice(0, MAX_BODY_CHARS);
        truncated = true;
      }
      return {
        id: uid,
        folder: box.path,
        date: formatDate(parsed.date),
        from: parsed.from ? parsed.from.text : '',
        to: parsed.to ? (Array.isArray(parsed.to) ? parsed.to.map((t) => t.text).join(', ') : parsed.to.text) : '',
        cc: parsed.cc ? (Array.isArray(parsed.cc) ? parsed.cc.map((t) => t.text).join(', ') : parsed.cc.text) : undefined,
        subject: parsed.subject || '(no subject)',
        unread: msg.flags ? !msg.flags.has('\\Seen') : undefined,
        attachments: (parsed.attachments || [])
          .filter((a) => a.contentDisposition !== 'inline' || a.filename)
          .map((a) => ({ name: a.filename || '(unnamed)', type: a.contentType, size_kb: Math.round((a.size || 0) / 1024) })),
        body: body || '(This message has no readable text.)',
        body_truncated: truncated || undefined,
      };
    })
  );
}

// ---------- Changes: mark, trash, send ----------

function parseIds(ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).map(Number);
  if (!list.length || list.some((n) => !Number.isInteger(n) || n <= 0)) {
    throw new ConnectorError('ids must be message ids from list_recent_messages or search_messages.');
  }
  if (list.length > MAX_IDS) throw new ConnectorError(`Please change at most ${MAX_IDS} messages at a time.`);
  return [...new Set(list)];
}

async function existingIds(client, uids) {
  const found = (await client.search({ uid: uids.join(',') }, { uid: true })) || [];
  const set = new Set(found);
  return { found: uids.filter((u) => set.has(u)), missing: uids.filter((u) => !set.has(u)) };
}

export async function markMessages({ ids, folder = 'INBOX', read, flagged } = {}) {
  const uids = parseIds(ids);
  if (read === undefined && flagged === undefined) {
    throw new ConnectorError('Say what to change: read (true or false), flagged (true or false), or both.');
  }
  return withClient((client) =>
    withFolder(
      client,
      folder,
      async (box) => {
        const { found, missing } = await existingIds(client, uids);
        if (found.length) {
          const range = found.join(',');
          if (read === true) await client.messageFlagsAdd(range, ['\\Seen'], { uid: true });
          if (read === false) await client.messageFlagsRemove(range, ['\\Seen'], { uid: true });
          if (flagged === true) await client.messageFlagsAdd(range, ['\\Flagged'], { uid: true });
          if (flagged === false) await client.messageFlagsRemove(range, ['\\Flagged'], { uid: true });
        }
        const changes = [];
        if (read !== undefined) changes.push(read ? 'marked as read' : 'marked as unread');
        if (flagged !== undefined) changes.push(flagged ? 'flagged' : 'unflagged');
        return { folder: box.path, changed: found, change: changes.join(' and '), not_found: missing.length ? missing : undefined };
      },
      { readOnly: false }
    )
  );
}

async function findTrash(client) {
  const folders = await client.list();
  const bySpecial = folders.find((f) => f.specialUse === '\\Trash');
  if (bySpecial) return bySpecial.path;
  const byName = folders.find((f) => /^(trash|deleted( items| messages)?)$/i.test(f.name || f.path));
  if (byName) return byName.path;
  throw new ConnectorError('Could not find the Trash folder in this account.');
}

export async function moveToTrash({ ids, folder = 'INBOX' } = {}) {
  const uids = parseIds(ids);
  return withClient(async (client) => {
    const trash = await findTrash(client);
    return withFolder(
      client,
      folder,
      async (box) => {
        if (box.path.toLowerCase() === trash.toLowerCase()) {
          throw new ConnectorError('These messages are already in Trash. This connector does not delete mail permanently.');
        }
        const { found, missing } = await existingIds(client, uids);
        if (found.length) await client.messageMove(found.join(','), trash, { uid: true });
        return { from_folder: box.path, moved_to: trash, moved: found, not_found: missing.length ? missing : undefined };
      },
      { readOnly: false }
    );
  });
}

function cleanAddressList(value, label) {
  if (value === undefined || value === null || value === '') return [];
  const list = (Array.isArray(value) ? value : String(value).split(/[,;]/)).map((a) => String(a).trim()).filter(Boolean);
  for (const a of list) {
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a)) {
      throw new ConnectorError(`"${a}" in ${label} is not a plain email address (like name@example.com).`);
    }
  }
  return list;
}

export async function sendMessage({ to, cc, bcc, subject, body, replyToId, replyFolder = 'INBOX' } = {}) {
  const { user, pass } = credentials();
  const toList = cleanAddressList(to, 'to');
  const ccList = cleanAddressList(cc, 'cc');
  const bccList = cleanAddressList(bcc, 'bcc');
  if (!toList.length) throw new ConnectorError('Give at least one address in to.');
  if (toList.length + ccList.length + bccList.length > MAX_RECIPIENTS) {
    throw new ConnectorError(`Please send to at most ${MAX_RECIPIENTS} addresses at once.`);
  }
  if (!body || !String(body).trim()) throw new ConnectorError('The message body is empty.');

  let finalSubject = subject ? String(subject) : '';
  const threading = {};
  if (replyToId !== undefined && replyToId !== null) {
    const uid = Number(replyToId);
    if (!Number.isInteger(uid) || uid <= 0) throw new ConnectorError('reply_to_id must be a message id.');
    const original = await withClient((client) =>
      withFolder(client, replyFolder, async () => {
        const msg = await client.fetchOne(String(uid), { uid: true, envelope: true, headers: ['references'] }, { uid: true });
        if (!msg) throw new ConnectorError(`No message with id ${uid} in ${replyFolder} to reply to.`);
        const refs = msg.headers ? msg.headers.toString().replace(/^references:\s*/i, '').replace(/\s+/g, ' ').trim() : '';
        return { messageId: msg.envelope && msg.envelope.messageId, subject: msg.envelope && msg.envelope.subject, refs };
      })
    );
    if (original.messageId) {
      threading.inReplyTo = original.messageId;
      threading.references = [original.refs, original.messageId].filter(Boolean).join(' ');
    }
    if (!finalSubject && original.subject) {
      finalSubject = /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`;
    }
  }
  if (!finalSubject) throw new ConnectorError('Give a subject.');

  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  try {
    const fromName = (process.env.YAHOO_DISPLAY_NAME || '').trim();
    const info = await transport.sendMail({
      from: fromName ? { name: fromName, address: user } : user,
      to: toList,
      cc: ccList.length ? ccList : undefined,
      bcc: bccList.length ? bccList : undefined,
      subject: finalSubject,
      text: String(body),
      ...threading,
    });
    return {
      sent: true,
      to: toList,
      cc: ccList.length ? ccList : undefined,
      bcc: bccList.length ? bccList : undefined,
      subject: finalSubject,
      accepted: info.accepted,
      rejected: info.rejected && info.rejected.length ? info.rejected : undefined,
    };
  } catch (err) {
    if (err && (err.code === 'EAUTH' || err.responseCode === 535)) {
      throw new ConnectorError('Yahoo turned down the sign-in for sending. Check YAHOO_EMAIL and YAHOO_APP_PASSWORD in Vercel. Nothing was sent.');
    }
    throw new ConnectorError(`The message was not sent. Yahoo said: ${err && err.message ? err.message : err}`);
  } finally {
    transport.close();
  }
}
