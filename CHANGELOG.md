# Changelog

Versions follow [semantic versioning](https://semver.org).

## 1.7.0

- Meet HandyLabs, the team behind TopicMail. Find their channel in the Settings of the app: tap Open beside the message box in our private chat.

## 1.6.0

- Mail now shows its Gmail folders (labels) and tabs as tags, such as #Work or #Promotions. Tap a tag to find other mail with it.

## 1.5.2

- You can now connect Gmail without ticking every permission. Reading mail is enough to start, and /login adds the rest later.
- When connecting Gmail does not work, the page now says why and what to do next.
- Writing to the bot before Gmail is connected no longer stops an earlier Connect Gmail button from working.

## 1.5.1

- An unusually large or oddly made email can no longer hold up everyone's mail.

## 1.5.0

- Control TopicMail from an app inside Telegram: your week of mail, senders, words and settings. Tap Open beside the message box in our private chat.

## 1.4.0

- Set your own good and bad words with /good and /bad. New mail shows them marked ✅ and ❌, with a count of both at the top.

## 1.3.0

- News about TopicMail and its new versions can now be posted to a Telegram channel.
- The /invite command is gone, since anyone can start the bot.

## 1.2.0

- The owner of the bot can write /report to see how many Gmail accounts are connected, and their addresses.

## 1.1.0

- Anyone can now start the bot and connect their Gmail. No invite is needed.

## 1.0.1

- The Connect Gmail button after an invite now works for a day instead of ten minutes.

## 1.0.0

- TopicMail 1.0: the first full release.

## 0.9.2

- TopicMail's web page has a new design.

## 0.9.1

- /settings can look for mail every 1, 5, 15 or 30 minutes.

## 0.9.0

- Other people can use this bot too: run npm run invites once, then send /invite.

## 0.8.0

- TopicMail can also run as one bot for several people, by invitation, and each connects their own Gmail from Telegram.

## 0.7.0

- /settings is now a short menu, with a screen for each setting.

## 0.6.0

- Mail you have already read in Gmail, and mail you sent elsewhere, arrives without a notification.
- React to an email to mark it as read in Gmail. /settings can turn this off.
- For marking as read, run npm run login once.

## 0.5.0

- Topics get a picture on their pinned card: the contact’s photo from Google Contacts, or else the company’s logo.
- For photos, turn on the People API and run npm run login once.

## 0.4.0

- /group is now called /connect.
- /settings changes the time to undo an email, how often I look for mail, and whether Promotions and Social mail is shown.
- /status shows the connected account, the last look for mail and the version.

## 0.3.0

- Once an email is sent, your message gets a 👍 and my confirmation is removed. If sending fails, I still tell you.

## 0.2.0

- Every email starts with the name of who wrote it: 👤 for mail you got, 📤 for mail you sent.
- An answer appears as a Telegram reply to the email it answers, without the older text below it.
- Less is stored: no subjects and no lists of recipients of handled mail.
- /logout ends the Google login and deletes what is stored.
- After each update I tell you what changed.

## 0.1.0

- The first version: your Gmail as a Telegram group, with a topic for every sender.
