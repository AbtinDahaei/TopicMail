/** Read mail and send mail. A shared bot also works for somebody who only allows reading. */
export const MAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'];
/**
 * These can be left out. Changing mail is only used to mark it as read, and reading contacts only for their photos.
 * Google has no narrower permission for marking: it would also allow moving mail to the trash, which TopicMail never does.
 */
const MODIFY = 'https://www.googleapis.com/auth/gmail.modify';
const CONTACTS = 'https://www.googleapis.com/auth/contacts.readonly';
export const SCOPES = [...MAIL_SCOPES, MODIFY, CONTACTS];

/** What a login allows, from Google's list of its permissions. The one for changing mail covers reading and sending. */
export function allows(scope) {
  const has = (name) => (scope ?? '').split(' ').includes(name);
  const [read, send] = MAIL_SCOPES;
  return { read: has(read) || has(MODIFY), send: has(send) || has(MODIFY), mark: has(MODIFY), contacts: has(CONTACTS) };
}
