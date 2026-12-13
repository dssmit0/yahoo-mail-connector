// Remote MCP server (Streamable HTTP, stateless) for Yahoo Mail: read, search, mark, move to Trash, send.
// Reached at https://<your-project>.vercel.app/mcp/<CONNECTOR_SECRET>
// (vercel.json rewrites that path to this function).

import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import {
  ConnectorError,
  listFolders,
  listRecent,
  markMessages,
  moveToTrash,
  readMessage,
  searchMessages,
  sendMessage,
} from '../lib/yahoo.js';

const MIN_SECRET_LENGTH = 24;

function secretMatches(given) {
  const expected = process.env.CONNECTOR_SECRET || '';
  if (expected.length < MIN_SECRET_LENGTH || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function asText(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

async function run(fn) {
  try {
    return asText(await fn());
  } catch (err) {
    const message = err instanceof ConnectorError ? err.message : `Unexpected error: ${err && err.message ? err.message : err}`;
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const changesFlags = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const movesMail = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
const sendsMail = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
const idsArg = z
  .array(z.number().int().positive())
  .min(1)
  .max(50)
  .describe('Message ids from list_recent_messages or search_messages (up to 50), all from the same folder.');
const folderArg = z
  .string()
  .optional()
  .describe('Folder name from list_folders. Defaults to the inbox. Yahoo names include Inbox, Sent, Draft, Archive, Bulk (spam) and Trash.');
const limitArg = z.number().int().min(1).max(50).optional().describe('How many messages to return, newest first (1-50, default 20).');

function buildServer() {
  const server = new McpServer({ name: 'yahoo-mail', version: '1.0.0' });

  server.registerTool(
    'list_folders',
    {
      title: 'List Yahoo Mail folders',
      description: 'List the folders in the Yahoo Mail account, such as Inbox, Sent, Archive and any folders the user made.',
      inputSchema: {},
      annotations: readOnly,
    },
    () => run(() => listFolders())
  );

  server.registerTool(
    'list_recent_messages',
    {
      title: 'List recent Yahoo Mail messages',
      description:
        'List the newest messages in a Yahoo Mail folder (the inbox by default) with sender, subject, date and whether each is unread. ' +
        'Use read_message with a returned id to read one. Listing does not mark anything as read.',
      inputSchema: {
        folder: folderArg,
        limit: limitArg,
        unread_only: z.boolean().optional().describe('Only list unread messages.'),
      },
      annotations: readOnly,
    },
    ({ folder, limit, unread_only }) => run(() => listRecent({ folder, limit, unreadOnly: unread_only }))
  );

  server.registerTool(
    'search_messages',
    {
      title: 'Search Yahoo Mail',
      description:
        'Search one Yahoo Mail folder (the inbox by default). Combine any of: words in the message, sender, recipient, subject, and a date range. ' +
        'Returns the newest matches first. Read-only.',
      inputSchema: {
        text: z.string().optional().describe('Words that appear anywhere in the message (headers or body).'),
        from: z.string().optional().describe('Part of the sender name or address, e.g. "amazon" or "jane@example.com".'),
        to: z.string().optional().describe('Part of a recipient name or address.'),
        subject: z.string().optional().describe('Words in the subject line.'),
        since: z.string().optional().describe('Only messages on or after this day, as YYYY-MM-DD.'),
        before: z.string().optional().describe('Only messages before this day, as YYYY-MM-DD.'),
        unread_only: z.boolean().optional().describe('Only unread messages.'),
        folder: folderArg,
        limit: limitArg,
      },
      annotations: readOnly,
    },
    (args) =>
      run(() =>
        searchMessages({
          folder: args.folder,
          text: args.text,
          from: args.from,
          to: args.to,
          subject: args.subject,
          since: args.since,
          before: args.before,
          unreadOnly: args.unread_only,
          limit: args.limit,
        })
      )
  );

  server.registerTool(
    'read_message',
    {
      title: 'Read a Yahoo Mail message',
      description:
        'Read one message in full: sender, recipients, date, subject, the text of the body and the names of any attachments. ' +
        'Use an id from list_recent_messages or search_messages, with the same folder. Reading does not mark it as read; use mark_messages for that.',
      inputSchema: {
        id: z.number().int().positive().describe('The message id from list_recent_messages or search_messages.'),
        folder: folderArg,
      },
      annotations: readOnly,
    },
    ({ id, folder }) => run(() => readMessage({ id, folder }))
  );

  server.registerTool(
    'mark_messages',
    {
      title: 'Mark Yahoo Mail messages read, unread or flagged',
      description:
        'Mark one or more messages as read or unread, and/or flag or unflag them. Give read, flagged or both. ' +
        'Use ids and the folder they came from.',
      inputSchema: {
        ids: idsArg,
        folder: folderArg,
        read: z.boolean().optional().describe('true to mark as read, false to mark as unread.'),
        flagged: z.boolean().optional().describe('true to flag (star), false to remove the flag.'),
      },
      annotations: changesFlags,
    },
    ({ ids, folder, read, flagged }) => run(() => markMessages({ ids, folder, read, flagged }))
  );

  server.registerTool(
    'move_to_trash',
    {
      title: 'Move Yahoo Mail messages to Trash',
      description:
        'Move one or more messages to the Trash folder (this is how the connector deletes mail). They can be moved back from Trash ' +
        'in Yahoo Mail until Yahoo empties it. This connector never deletes permanently. ' +
        'Only call this for messages the user has clearly asked to delete.',
      inputSchema: { ids: idsArg, folder: folderArg },
      annotations: movesMail,
    },
    ({ ids, folder }) => run(() => moveToTrash({ ids, folder }))
  );

  server.registerTool(
    'send_message',
    {
      title: 'Send an email from Yahoo Mail',
      description:
        'SENDS AN EMAIL IMMEDIATELY from the user\'s Yahoo address. It cannot be undone or recalled. ' +
        'Only call this after the user has seen and approved this exact message in the conversation: every recipient (to, cc, bcc), ' +
        'the subject and the full body. If anything changes after their approval, show it again and get a new approval first. ' +
        'Plain text only, no attachments. To reply to a message, pass its id as reply_to_id (and its folder as reply_folder) so it ' +
        'stays in the same conversation; the subject then defaults to "Re: <original subject>". Yahoo normally saves a copy in Sent by itself.',
      inputSchema: {
        to: z.array(z.string()).min(1).describe('Recipient email addresses, e.g. ["jane@example.com"].'),
        cc: z.array(z.string()).optional().describe('Cc addresses.'),
        bcc: z.array(z.string()).optional().describe('Bcc addresses (hidden from other recipients).'),
        subject: z.string().optional().describe('Subject line. Optional only when replying with reply_to_id.'),
        body: z.string().min(1).describe('The plain-text body, exactly as the user approved it.'),
        reply_to_id: z.number().int().positive().optional().describe('Id of the message being replied to.'),
        reply_folder: z.string().optional().describe('Folder of the message being replied to. Defaults to the inbox.'),
      },
      annotations: sendsMail,
    },
    (args) =>
      run(() =>
        sendMessage({
          to: args.to,
          cc: args.cc,
          bcc: args.bcc,
          subject: args.subject,
          body: args.body,
          replyToId: args.reply_to_id,
          replyFolder: args.reply_folder,
        })
      )
  );

  return server;
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  const url = new URL(req.url, 'http://localhost');
  const given = (req.query && req.query.secret) || url.searchParams.get('secret');
  if (!secretMatches(given)) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain');
    res.end('Not found');
    return;
  }

  if (req.method === 'GET') {
    const accept = String(req.headers.accept || '');
    if (accept.includes('text/event-stream')) {
      // This server is stateless and does not offer a standalone event stream.
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
      return;
    }
    // Opened in a web browser: a simple "it's running" check.
    const hasLogin = Boolean(process.env.YAHOO_EMAIL && process.env.YAHOO_APP_PASSWORD);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(
      hasLogin
        ? 'Your Yahoo Mail connector is running, and its Yahoo sign-in details are set. Copy this page address into Claude as the connector URL.'
        : 'Your Yahoo Mail connector is running, but YAHOO_EMAIL or YAHOO_APP_PASSWORD is missing in Vercel. Add them, then redeploy.'
    );
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    sendJson(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
    return;
  }

  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
  }
}
