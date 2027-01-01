/**
 * What changed in each version, in words for the person who uses the bot. Newest first.
 * For a release, add an entry here and in CHANGELOG.md, and raise "version" in package.json.
 */
export const RELEASES = [
  {
    version: '1.7.0',
    changes: [
      'Meet HandyLabs, the team behind TopicMail. Find their channel in the Settings of the app: tap Open beside the message box in our private chat.',
    ],
  },
  {
    version: '1.6.0',
    changes: [
      'Mail now shows its Gmail folders (labels) and tabs as tags, such as #Work or #Promotions. Tap a tag to find other mail with it.',
    ],
  },
  {
    version: '1.5.2',
    changes: [
      'You can now connect Gmail without ticking every permission. Reading mail is enough to start, and /login adds the rest later.',
      'When connecting Gmail does not work, the page now says why and what to do next.',
      'Writing to the bot before Gmail is connected no longer stops an earlier Connect Gmail button from working.',
    ],
  },
  {
    version: '1.5.1',
    changes: [
      "An unusually large or oddly made email can no longer hold up everyone's mail.",
    ],
  },
  {
    version: '1.5.0',
    changes: [
      'Control TopicMail from an app inside Telegram: your week of mail, senders, words and settings. Tap Open beside the message box in our private chat.',
    ],
  },
  {
    version: '1.4.0',
    changes: [
      'Set your own good and bad words with /good and /bad. New mail shows them marked ✅ and ❌, with a count of both at the top.',
    ],
  },
  {
    version: '1.3.0',
    changes: [
      'News about TopicMail and its new versions can now be posted to a Telegram channel.',
      'The /invite command is gone, since anyone can start the bot.',
    ],
  },
  {
    version: '1.2.0',
    changes: [
      'The owner of the bot can write /report to see how many Gmail accounts are connected, and their addresses.',
    ],
  },
  {
    version: '1.1.0',
    changes: [
      'Anyone can now start the bot and connect their Gmail. No invite is needed.',
    ],
  },
  {
    version: '1.0.1',
    changes: [
      'The Connect Gmail button after an invite now works for a day instead of ten minutes.',
    ],
  },
  {
    version: '1.0.0',
    changes: [
      'TopicMail 1.0: the first full release.',
    ],
  },
  {
    version: '0.9.2',
    changes: [
      "TopicMail's web page has a new design.",
    ],
  },
  {
    version: '0.9.1',
    changes: [
      '/settings can look for mail every 1, 5, 15 or 30 minutes.',
    ],
  },
  {
    version: '0.9.0',
    changes: [
      'Other people can use this bot too: run npm run invites once, then send /invite.',
    ],
  },
  {
    version: '0.8.0',
    changes: [
      'TopicMail can also run as one bot for several people, by invitation, and each connects their own Gmail from Telegram.',
    ],
  },
  {
    version: '0.7.0',
    changes: [
      '/settings is now a short menu, with a screen for each setting.',
    ],
  },
  {
    version: '0.6.0',
    changes: [
      'Mail you have already read in Gmail, and mail you sent elsewhere, arrives without a notification.',
      'React to an email to mark it as read in Gmail. /settings can turn this off.',
      'For marking as read, run npm run login once.',
    ],
  },
  {
    version: '0.5.0',
    changes: [
      'Topics get a picture on their pinned card: the contact’s photo from Google Contacts, or else the company’s logo.',
      'For photos, turn on the People API and run npm run login once.',
    ],
  },
  {
    version: '0.4.0',
    changes: [
      '/group is now called /connect.',
      '/settings changes the time to undo an email, how often I look for mail, and whether Promotions and Social mail is shown.',
      '/status shows the connected account, the last look for mail and the version.',
    ],
  },
  {
    version: '0.3.0',
    changes: ['Once an email is sent, your message gets a 👍 and my confirmation is removed. If sending fails, I still tell you.'],
  },
  {
    version: '0.2.0',
    changes: [
      'Every email starts with the name of who wrote it: 👤 for mail you got, 📤 for mail you sent.',
      'An answer appears as a Telegram reply to the email it answers, without the older text below it.',
      'Less is stored: no subjects and no lists of recipients of handled mail.',
      '/logout ends the Google login and deletes what is stored.',
      'After each update I tell you what changed.',
    ],
  },
  { version: '0.1.0', changes: ['The first version: your Gmail as a Telegram group, with a topic for every sender.'] },
];

export const VERSION = RELEASES[0].version;

export function newer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const differs = x.findIndex((part, i) => part !== y[i]);
  return differs >= 0 && x[differs] > y[differs];
}
