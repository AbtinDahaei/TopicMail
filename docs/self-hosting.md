# Run your own TopicMail

TopicMail runs on Cloudflare's free plan, in your own account. Your copy has to stay non-commercial and keep the notice in [LICENSE](../LICENSE).

## Set it up

You need [Node.js](https://nodejs.org) 22.19 or newer and a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

**1. Telegram**

Write `/newbot` to [@BotFather](https://t.me/BotFather) and keep the token it gives you.

**2. Google**

1. Open the [Personal mode page](https://console.cloud.google.com/auth/overview/personal) with the Gmail account you want to connect, and create a project with a **desktop app** client. Keep the client ID and client secret.
2. Turn on the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) for that project, and the [People API](https://console.cloud.google.com/apis/library/people.googleapis.com) if you want contact photos.

Personal mode [needs no review by Google](https://support.google.com/cloud/answer/13464323), and the login doesn't end after a week. It works only for the account that made the project, and can't be changed later.

**3. Connect them**

```
npm install
npm run setup
```

The setup asks for the bot token, the client ID and the client secret, opens Google and Cloudflare in your browser, and uploads the program. The secrets are stored in Cloudflare and not in this folder.

**4. Let the bot make its group**

The setup ends with a link to your bot. Open it, press **Start** and tap **Create my mail group**. Telegram offers to create a new group that already has topics turned on and makes the bot an admin with full access. The bot then names the group **Inbox 📬** and gives it a picture, unless it already has one. You can change both later.

The bot checks the group and tells you if anything is missing. Then the mail of the last three days arrives. Telegram allows only 20 messages a minute in a group, so a full inbox takes a while.

If you made the group yourself, the bot asks once for the rights it lacks. Only **Manage topics** is required. With full access, anyone who has the bot's token controls the group, so keep the token secret.

The link makes you the owner and works once. Don't share it.

## Look after it

| Command | What it does |
| --- | --- |
| `npm run setup` | Starts over with a new link, for example for another bot |
| `npm run login` | Connects Gmail again, for example after you change your Google password |
| `npm run deploy` | Uploads a changed version. The database stays |
| `npm run check` | Shows whether Telegram can reach the program, if the bot doesn't answer |
| `npm run logs` | Shows what the program is doing |
| `npm test` | Runs the tests, without touching real accounts |

## Let others use it

Your bot can also serve other people. Anyone who starts it can use it, and each one connects their own Gmail from Telegram. Everything is in one database, where every row belongs to one person and each person's work can only reach their own rows.

The Google project you made above works for your account only, so other people need a second one. A free `workers.dev` address is enough for it. Run:

```
npm run invites
```

It uploads the program and shows the redirect address to enter in Google. In a [new Google Cloud project](https://console.cloud.google.com/projectcreate):

1. Turn on the **Gmail API** and the **People API**.
2. In the Google Auth Platform, set the audience to **External** and press **Publish app**. In testing mode, logins end after a week.
3. Create an OAuth client of the type **Web application** with that redirect address, and paste its ID and secret into the terminal.

Then anyone who opens your bot and presses Start can connect their Gmail. In your private chat with it, `/users` lists everyone, `/report` shows the connected email addresses, `/channel @name` sets up a channel that the bot is an admin of (title, description, picture) and posts info and each new version there and `/remove` takes someone off (they can start it again). You yourself change nothing: your login, group and topics stay.

What to know before sharing it:

- The home page and `/privacy` of your copy still name TopicMail's author. Put your own contact address in `CONTACT` and remove `VERIFICATION` in `src/cloudflare/pages.js`, and change the bot, channel and privacy links in `src/core/posts.js` and `src/core/panel.js`. Please keep the credit to HandyLabs.
- Google has not reviewed the app, so it warns at the login and allows 100 people at most. Going further needs [Google's verification](https://support.google.com/cloud/answer/13463073) and a yearly security assessment.
- Mail of other people is looked for every five minutes by default. By estimate, Cloudflare's free plan is enough for about 50 people at that pace, and about 11 if they all choose every minute; beyond that it needs the paid plan.
- You run the server, so you could technically read the mail of the people who use it. The `/privacy` page at your Worker's address says what is kept.

Never change or delete the `TOKEN_KEY` secret that `npm run invites` makes, or everyone has to log in again.

## Versions

The bot tells you in the private chat what changed after each update. All changes are in [CHANGELOG.md](../CHANGELOG.md). For a release, add an entry to `src/core/changelog.js` and `CHANGELOG.md`, and raise `version` in `package.json`.

## How the code is arranged

`src/core` holds all the rules and uses no packages and nothing specific to Cloudflare. `src/cloudflare` connects it to storage, timers and Telegram there. `public/app` is the mini app, plain files without a build step; `src/core/panel.js` answers it, after `src/cloudflare/init-data.js` has checked Telegram's signature of who asks. Its font is [Rubik](https://github.com/googlefonts/rubik), under the Open Font License. A move to [Telegram's serverless hosting](https://core.telegram.org/bots/serverless) needs a second folder like it.
