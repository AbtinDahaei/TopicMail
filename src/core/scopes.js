/** Read mail and send mail. Without these nothing works. */
export const MAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'];
/**
 * These can be left out. Changing mail is only used to mark it as read, and reading contacts only for their photos.
 * Google has no narrower permission for marking: it would also allow moving mail to the trash, which TopicMail never does.
 */
export const SCOPES = [...MAIL_SCOPES, 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/contacts.readonly'];
