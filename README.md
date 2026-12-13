# Yahoo Mail connector for Claude

A small connector that lets Claude read, search, sort and send your Yahoo Mail.
It runs for free on Vercel's Hobby plan.

## What it can do

- **list_folders**: see your folders (Inbox, Sent, Archive, Bulk, Trash, your own folders)
- **list_recent_messages**: the newest messages in a folder, with sender, subject, date and unread status
- **search_messages**: search by words, sender, recipient, subject and date range
- **read_message**: read one message in full, plus the names of any attachments
- **mark_messages**: mark messages read or unread, and flag or unflag them
- **move_to_trash**: delete messages by moving them to Trash (you can still get them back from Trash)
- **send_message**: send a plain-text email from your Yahoo address, including replies that stay in the same conversation

Reading or listing mail never marks it as read; only mark_messages does that.
It never deletes anything permanently. Sending has no attachments, and Yahoo normally saves a copy in your Sent folder.
send_message's instructions tell Claude to show you every recipient, the subject and the full message,
and to send only after you approve that exact message.

## What it costs

Nothing. Vercel's Hobby plan has no bill. If you ever went over its monthly limits
(1 million requests is far more than this will use), Vercel pauses the project
instead of charging you. GitHub's free plan is also free. Neither asks for a card.

## How it's protected

- Your Yahoo app password lives only in Vercel's encrypted settings, never in this code.
- The connector only answers at a web address that ends in a long secret you make up.
  Anyone without that exact address gets "Not found".
- What that does NOT protect against: anyone who gets the full address (with the
  secret) could read your mail, delete it to Trash and send email as you through it.
  Keep the address private, like a password.
  The address is also visible to you in Vercel's request logs.
- To shut it off at any time, delete the app password in Yahoo (Account Security >
  External connections). The connector stops working at once.

---

## Setup steps

You'll need about 20 to 30 minutes. Do these on your Mac, in Safari or Chrome.

### Part 1: Make a Yahoo app password

1. Sign in to Yahoo Mail in your usual browser (not a private window).
2. Click your name or picture at the top right, then **Account info**.
3. Open **Account security**.
4. Under **External connections**, click **Create app password**.
5. Type the name `Claude connector` and click **Generate password**.
6. Yahoo shows a 16-letter code. Keep that tab open, because you'll paste it into Vercel in Part 4.
   Don't send it to anyone, including in a chat with Claude.

If Yahoo won't let you create one, try again in a browser you've used for Yahoo for several days.

### Part 2: Make up your secret

Make a string of **at least 32 letters and numbers** (no spaces or symbols).
For example, mash the keyboard, or open the Terminal app and paste:

```
openssl rand -hex 24
```

then press Return and copy the line it prints. Save it in your Notes for now.
The connector refuses to run if the secret is shorter than 24 characters.

### Part 3: Put the code on GitHub (free)

1. Go to github.com and click **Sign up** if you don't have an account. The free plan is all you need.
2. Once signed in, click the **+** at the top right, then **New repository**.
3. Name it `yahoo-mail-connector`, choose **Private**, and click **Create repository**.
4. On the next page, click the link **uploading an existing file**.
5. Unzip `yahoo-mail-connector.zip` on your Mac. Open the folder, select everything inside it
   (the `api`, `lib` and `public` folders and the files), and drag it all onto the GitHub page.
6. Wait until every file shows in the list, then click **Commit changes**.
7. Check that the repository now shows `api`, `lib`, `public`, `package.json`,
   `package-lock.json`, `vercel.json` and `README.md`.

### Part 4: Put it online with Vercel (free)

1. Go to vercel.com and click **Sign Up**. Choose **Hobby** (personal projects), then **Continue with GitHub**.
2. When GitHub asks, let Vercel see your `yahoo-mail-connector` repository.
3. In Vercel, click **Add New...** > **Project**, find `yahoo-mail-connector`, and click **Import**.
4. Leave **Framework Preset** as **Other** and leave the build settings alone.
5. Open **Environment Variables** and add these three, one at a time:

   | Name | Value |
   | --- | --- |
   | `YAHOO_EMAIL` | your full Yahoo address |
   | `YAHOO_APP_PASSWORD` | the 16-letter code from Part 1 |
   | `CONNECTOR_SECRET` | the secret from Part 2 |

   Optional: `YAHOO_DISPLAY_NAME` = the name people see on mail you send (for example `Derrick Smith`).
   Without it, your sent mail shows only your address.
   Optional: `TIMEZONE` = `America/New_York` (that's already the default).
6. Click **Deploy** and wait for the "Congratulations" screen.
7. Click **Continue to Dashboard**. Under **Domains**, note the short address, like
   `yahoo-mail-connector-abc.vercel.app`. Use that one, not the long one with random letters.

### Part 5: Check that it works

1. In your browser, open `https://YOUR-DOMAIN/mcp/YOUR-SECRET`
   (for example `https://yahoo-mail-connector-abc.vercel.app/mcp/3f9a...`).
2. You should see: "Your Yahoo Mail connector is running, and its Yahoo sign-in details are set."
   - "Not found" means the secret in the address doesn't match `CONNECTOR_SECRET` exactly.
   - "...is missing" means a Yahoo variable wasn't saved. Add it under Settings >
     Environment Variables, then go to **Deployments**, click the **...** next to the top one, and **Redeploy**.
   - A Vercel sign-in page means protection is on for the main address. Open the project's
     **Settings > Deployment Protection** and set it to Standard Protection or turn off Vercel Authentication.

### Part 6: Add it to Claude

1. In Claude, open **Settings > Plugins** (or **Connections**), then **Add custom connector**.
2. Name: `Yahoo Mail`.
3. URL: the same `https://YOUR-DOMAIN/mcp/YOUR-SECRET` address from Part 5.
4. If it asks about sign-in or authentication, choose **No sign-in**.
5. Click **Add**. Then ask Claude something like "What are my newest Yahoo emails?"
6. Optional: open the connector in Claude's connector settings. You can block any tool you don't want,
   such as send_message or move_to_trash.

---

## If something goes wrong later

- "Yahoo turned down the sign-in": the app password was deleted or mistyped. Make a new one,
  update `YAHOO_APP_PASSWORD` in Vercel, and redeploy.
- "Could not reach Yahoo Mail just now": Yahoo was slow. Try again in a minute.
- "The message was not sent": Yahoo refused it. The error says why, and nothing went out.
- To change the secret: update `CONNECTOR_SECRET` in Vercel, redeploy, then remove the connector
  in Claude and add it again with the new address.

## For the technically curious

- `api/mcp.js`: a stateless remote MCP server (Streamable HTTP) using the official MCP SDK.
  `vercel.json` routes `/mcp/<secret>` to it.
- `lib/yahoo.js`: IMAP access to `imap.mail.yahoo.com:993` over TLS with `imapflow` (folders opened
  read-only for listing and reading, read-write only for marking and moving to Trash); messages parsed
  with `mailparser`; sending through `smtp.mail.yahoo.com:465` over TLS with `nodemailer`.
  Bodies over 15,000 characters are cut short. At most 50 messages per change and 20 recipients per email.
- `IMAP_HOST` / `IMAP_PORT` / `SMTP_HOST` / `SMTP_PORT` exist only for testing against other mail servers.
  Leave them unset.
