# TopicMail: your Gmail as a Telegram group

[![TopicMail: your Gmail as a Telegram group, with a topic for every sender](docs/media/banner.png)](https://t.me/TopicMailBot)

TopicMail is a Telegram bot that shows your Gmail as a private group, with a topic for every sender. Write in a topic, and the sender gets a normal email reply from your address.

### [▶️ Try it: @TopicMailBot](https://t.me/TopicMailBot) · [📣 News: @TopicMailNews](https://t.me/TopicMailNews)

> [!NOTE]
> **🚧 TopicMail is live, and still under development.** Things can change or break. Google has not reviewed the app yet, so it shows a warning when you connect Gmail, and at most 100 people can join for now.

## See it work

![A new email arrives in the sender's topic, an answer is typed and sent, words are marked, and the mini app opens](docs/media/demo.gif)

[Watch it as a video](docs/media/demo.mp4). The mail is made up and the chat window is a drawing; the texts are what the bot really posts.

## What it does

- 🗂 **One topic per sender.** Automatic addresses of one company, such as `no-reply@` and `billing@`, share a topic. `/merge` and `/split` change who is where.
- ✍️ **Write to answer.** Your message goes out as an email after 30 seconds. Until then you can undo it, and several quick messages become one email.
- 👀 **React to mark as read.** Any reaction on an email marks it as read in Gmail.
- ✅ **Good and bad words.** Words you choose are marked in new mail and counted at the top.
- 🏷 **Folders as tags.** Your Gmail labels and tabs appear as hashtags, such as `#Work` or `#Promotions`. Tap one to find other mail with it.
- 📎 **Photos and files** both ways, up to 10 MB each.
- 🔕 **Quiet when it should be.** Mail you have already read, or sent from Gmail, arrives without a sound.

| Answer, with time to undo | Your words, marked |
| --- | --- |
| ![An answer waits 30 seconds, with the buttons Undo and Send now](docs/media/reply.png) | ![A job offer with the words remote, visa and unpaid marked](docs/media/words.png) |

The mini app inside Telegram shows your week of mail and changes your senders, words and settings:

![Four screens of the mini app: home, senders, words and settings](docs/media/mini-app.png)

## Start

1. Open [@TopicMailBot](https://t.me/TopicMailBot) and press **Start**.
2. Tap **Connect Gmail**. At Google's warning, choose **Advanced** to go on if you trust the bot.
3. Tap **Create my mail group**. Your mail of the last three days arrives there.

All commands are in the [guide](docs/guide.md). To run your own copy on Cloudflare's free plan, follow [Run your own TopicMail](docs/self-hosting.md).

## Privacy

- Your mail is copied to Telegram. Bot groups are not end-to-end encrypted.
- Everyone in the group can read everything in it. Only you can send.
- To find company logos, the sender's domain (not the address) is sent to Google's icon service. Addresses at providers such as Gmail are not looked up.
- The program reads and sends mail and reads your contacts. To mark mail as read it needs Google's permission to change mail, which would also allow moving mail to the trash. TopicMail only ever removes the unread mark. You can untick that permission, and the one for contacts (used only for photos), at the Google login. On the shared bot you can also leave out sending; TopicMail then only shows your mail. Contacts are not stored.
- Its database keeps addresses, sender names and ID numbers, which it needs to link mail to topics. Subjects, recipients and the text you write are kept only while an email is being written, or until you discard one that wasn't sent. The text of received mail is never stored. Your good and bad words are kept until you remove them or log out.
- `/logout` in the private chat with the bot ends its Google login and deletes what it stored. Messages already in Telegram stay until you delete the group. Cloudflare keeps its [recovery history](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#point-in-time-recovery-api) of the database for up to 30 days.
- Whoever runs a bot could technically read the mail of the people who use it. The [privacy page](https://topicmail.topicmail.workers.dev/privacy) says what @TopicMailBot keeps. If you would rather trust only yourself, run your own copy.

Found a security problem? Please report it privately, as [SECURITY.md](SECURITY.md) describes.

## Under the hood

Plain JavaScript on Cloudflare Workers with a SQLite-backed Durable Object, and no packages in the running program. `src/core` holds the rules, `src/cloudflare` connects them to Cloudflare, and `public/app` is the mini app. `npm test` runs the tests without touching real accounts.

## Licence

The source is available under the [PolyForm Noncommercial License 1.0.0](LICENSE). You may use, change and share TopicMail for any **non-commercial** purpose. When you pass on a copy or a changed version, **keep the notice that names the source**:

> Required Notice: Copyright 2026 Abtin Dahaei (https://github.com/AbtinDahaei/TopicMail)

If you run a public bot built on it, please link back here too. For commercial use, ask first. The [Rubik](https://github.com/googlefonts/rubik) font has [its own licence](public/app/fonts/LICENSE.txt).

Made by [HandyLabs](https://t.me/handylabs_official) and built by [Abtin Dahaei](https://github.com/AbtinDahaei). TopicMail is not affiliated with Google or Telegram.
